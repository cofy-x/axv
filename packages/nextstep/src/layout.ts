import { initialIconPosition, windowIdentity } from './geometry';
import type {
  AppDefinition,
  Bounds,
  DesktopLayout,
  DesktopIcon,
  DesktopWindow,
  Point,
  Workspace,
} from './types';

/** Membership does not control mounting: hidden windows keep their component identity. */
export function inWorkspace(win: DesktopWindow, workspaceId: string): boolean {
  return win.sticky || win.workspaceId === workspaceId;
}

export function minimizedWindows(
  windows: DesktopWindow[],
  workspaceId: string,
) {
  return windows.filter(
    (win) => win.minimized && inWorkspace(win, workspaceId),
  );
}

export const DEFAULT_WORKSPACE_COUNT = 4;

export function defaultWorkspaces(): Workspace[] {
  return Array.from({ length: DEFAULT_WORKSPACE_COUNT }, (_, index) => ({
    id: `workspace-${index + 1}`,
    name: '',
    order: [],
    activeWindowId: null,
    clip: [],
  }));
}

export function workspaceLabel(workspace: Workspace, index: number): string {
  const label = `Workspace ${index + 1}`;
  return workspace.name ? `${label} · ${workspace.name}` : label;
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function strings(value: unknown): Record<string, string> {
  return Object.fromEntries(
    Object.entries(record(value)).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string',
    ),
  );
}

/** Persisted application references are opaque identifiers, not paths or URLs. */
export function validAppId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 128 &&
    /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(value)
  );
}

export function isApplicationLauncher(
  icon: DesktopIcon,
): icon is DesktopIcon & { appId: string } {
  return icon.applicationLauncher === true && validAppId(icon.appId);
}

/** A stored choice takes precedence over host launchers and late application defaults. */
export function isApplicationOnDesktop(
  layout: Pick<DesktopLayout, 'desktopApplications'>,
  apps: AppDefinition[],
  icons: DesktopIcon[],
  appId: string,
): boolean {
  if (!validAppId(appId)) return false;
  const choice = layout.desktopApplications?.[appId];
  if (typeof choice === 'boolean') return choice;
  return (
    icons.some((icon) => isApplicationLauncher(icon) && icon.appId === appId) ||
    apps.some((app) => app.id === appId && app.defaultDesktop === true)
  );
}

/** Only presentation changes: keep window state and both sets of icon positions intact. */
export function showDesktopApplication(
  layout: DesktopLayout,
  appId: string,
  shown: boolean,
): DesktopLayout {
  if (!validAppId(appId) || typeof shown !== 'boolean') return layout;
  if (layout.desktopApplications?.[appId] === shown) return layout;
  return {
    ...layout,
    desktopApplications: { ...layout.desktopApplications, [appId]: shown },
  };
}

/** Combine resource icons with one host-owned or generated launcher for each shown application. */
export function desktopApplicationIcons(
  layout: Pick<DesktopLayout, 'desktopApplications'>,
  apps: AppDefinition[],
  icons: DesktopIcon[],
  launchApp: (appId: string) => void,
): DesktopIcon[] {
  const hostApplications = new Set(
    icons.filter(isApplicationLauncher).map((icon) => icon.appId),
  );
  const result = icons.flatMap((icon) => {
    if (!isApplicationLauncher(icon)) return [icon];
    if (!isApplicationOnDesktop(layout, apps, icons, icon.appId)) return [];
    const app = apps.find((candidate) => candidate.id === icon.appId);
    return [
      {
        ...icon,
        onOpen: icon.onOpen ?? (() => launchApp(icon.appId)),
        ...(!app || app.unavailable !== undefined || app.launchable === false
          ? { status: { label: 'Unavailable', tone: 'warning' as const } }
          : {}),
      },
    ];
  });
  const candidates = new Set([
    ...apps.filter((app) => app.defaultDesktop === true).map((app) => app.id),
    ...Object.keys(layout.desktopApplications ?? {}),
  ]);
  for (const appId of candidates) {
    if (
      hostApplications.has(appId) ||
      !isApplicationOnDesktop(layout, apps, icons, appId)
    )
      continue;
    const app = apps.find((candidate) => candidate.id === appId);
    result.push({
      id: `application:${appId}`,
      appId,
      applicationLauncher: true,
      label: app?.title ?? appId,
      icon: app?.icon ?? 'document',
      onOpen: () => launchApp(appId),
      ...(!app || app.unavailable !== undefined || app.launchable === false
        ? { status: { label: 'Unavailable', tone: 'warning' as const } }
        : {}),
    });
  }
  return result;
}

/** Arranging visible icons must not erase positions belonging to hidden launchers. */
export function arrangeDesktopIconPositions(
  positions: Record<string, Point>,
  icons: DesktopIcon[],
  area: Bounds,
): Record<string, Point> {
  return {
    ...positions,
    ...Object.fromEntries(
      icons.map((icon, index) => [icon.id, initialIconPosition(index, area)]),
    ),
  };
}

function savedWindowId(value: unknown, appId: string): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 1024 &&
    value.startsWith(`${appId}:`) &&
    value.length > appId.length + 1 &&
    Array.from(value).every((character) => {
      const code = character.charCodeAt(0);
      return code >= 32 && code !== 127;
    })
  );
}

function point(value: unknown): Point | undefined {
  const candidate = record(value);
  return Number.isFinite(candidate.x) && Number.isFinite(candidate.y)
    ? { x: Number(candidate.x), y: Number(candidate.y) }
    : undefined;
}

function bounds(value: unknown): Bounds | undefined {
  const candidate = record(value);
  const position = point(value);
  return position &&
    Number.isFinite(candidate.width) &&
    Number.isFinite(candidate.height) &&
    Number(candidate.width) > 0 &&
    Number(candidate.height) > 0
    ? {
        ...position,
        width: Math.min(10000, Number(candidate.width)),
        height: Math.min(10000, Number(candidate.height)),
      }
    : undefined;
}

export function unsupportedLayout(value: unknown): boolean {
  const layout = record(value);
  return layout.version !== undefined && layout.version !== 2;
}

/** Unknown versions stay read-only at the controller boundary. */
export function sanitizeLayout(
  value: unknown,
  apps: AppDefinition[],
): DesktopLayout {
  const raw = record(value);
  const valid = raw.version === 2 && Array.isArray(raw.windows);
  const rawWorkspaces =
    raw.version === 2 && Array.isArray(raw.workspaces) ? raw.workspaces : [];
  const workspaces: Workspace[] = [];
  for (const item of rawWorkspaces.slice(0, 16)) {
    const workspace = record(item);
    if (
      typeof workspace.id !== 'string' ||
      !workspace.id ||
      workspaces.some((w) => w.id === workspace.id)
    )
      continue;
    const clip: Workspace['clip'] = [];
    for (const item of Array.isArray(workspace.clip)
      ? workspace.clip.slice(0, 32)
      : []) {
      const shortcut = record(item);
      if (
        typeof shortcut.id !== 'string' ||
        clip.some((s) => s.id === shortcut.id) ||
        !validAppId(shortcut.appId)
      )
        continue;
      clip.push({
        id: shortcut.id,
        appId: shortcut.appId,
        title: String(shortcut.title ?? shortcut.appId).slice(0, 128),
        params: strings(shortcut.params),
      });
    }
    workspaces.push({
      id: workspace.id,
      name:
        typeof workspace.name === 'string' ? workspace.name.slice(0, 40) : '',
      order: Array.isArray(workspace.order)
        ? workspace.order.filter((id): id is string => typeof id === 'string')
        : [],
      activeWindowId:
        typeof workspace.activeWindowId === 'string'
          ? workspace.activeWindowId
          : null,
      clip,
    });
  }
  if (!workspaces.length) workspaces.push(...defaultWorkspaces());
  const defaultWorkspaceId = workspaces[0]?.id ?? '1';
  const currentWorkspaceId = workspaces.some(
    (w) => w.id === raw.currentWorkspaceId,
  )
    ? String(raw.currentWorkspaceId)
    : defaultWorkspaceId;
  const windows: DesktopWindow[] = [];
  for (const item of valid ? (raw.windows as unknown[]).slice(0, 100) : []) {
    const candidate = record(item);
    const geometry = bounds(candidate);
    if (!validAppId(candidate.appId) || !geometry) continue;
    const app = apps.find((a) => a.id === candidate.appId);
    const params = strings(candidate.params);
    // A temporarily missing definition cannot recompute a resource's window key.
    // Preserve valid saved identities when that definition becomes available again.
    const id = savedWindowId(candidate.id, candidate.appId)
      ? candidate.id
      : app
        ? windowIdentity(app, params)
        : undefined;
    if (!id) continue;
    if (windows.some((win) => win.id === id)) continue;
    windows.push({
      ...geometry,
      id,
      appId: candidate.appId,
      title: String(candidate.title || app?.title || candidate.appId).slice(
        0,
        256,
      ),
      params,
      viewState: record(candidate.viewState),
      workspaceId: workspaces.some((w) => w.id === candidate.workspaceId)
        ? String(candidate.workspaceId)
        : defaultWorkspaceId,
      sticky: candidate.sticky === true,
      minimized: candidate.minimized === true,
      shaded: candidate.shaded === true,
      zoomed: candidate.zoomed === true && !!bounds(candidate.restoreBounds),
      restoreBounds: bounds(candidate.restoreBounds),
    });
  }
  for (const workspace of workspaces) {
    const members = windows.filter((win) => inWorkspace(win, workspace.id));
    workspace.order = [
      ...new Set([
        ...workspace.order.filter((id) => members.some((win) => win.id === id)),
        ...members.map((win) => win.id),
      ]),
    ];
    const requested =
      workspace.id === currentWorkspaceId
        ? raw.activeWindowId
        : workspace.activeWindowId;
    workspace.activeWindowId =
      requested === null
        ? null
        : members.some((win) => win.id === requested && !win.minimized)
          ? String(requested)
          : ([...workspace.order]
              .reverse()
              .find((id) =>
                members.some((win) => win.id === id && !win.minimized),
              ) ?? null);
  }
  const dock: DesktopLayout['dock'] = [];
  for (const item of raw.version === 2 && Array.isArray(raw.dock)
    ? raw.dock
    : apps
        .filter(
          (app) => app.launchable !== false && app.defaultPinned !== false,
        )
        .map((app) => ({ appId: app.id, pinned: true }))) {
    const entry = record(item);
    if (validAppId(entry.appId) && !dock.some((d) => d.appId === entry.appId))
      dock.push({ appId: entry.appId, pinned: entry.pinned === true });
  }
  for (const win of windows) {
    if (!dock.some((entry) => entry.appId === win.appId))
      dock.push({ appId: win.appId, pinned: false });
  }
  const iconPositions = (value: unknown): Record<string, Point> =>
    Object.fromEntries(
      Object.entries(record(value)).flatMap(([id, value]) => {
        const position = point(value);
        return position ? [[id, position]] : [];
      }),
    );
  const desktopApplications = Object.fromEntries(
    Object.entries(record(raw.desktopApplications)).filter(
      ([appId, shown]) => validAppId(appId) && typeof shown === 'boolean',
    ),
  ) as Record<string, boolean>;
  return {
    version: 2,
    windows,
    icons: iconPositions(raw.icons),
    compactIcons: iconPositions(raw.compactIcons),
    ...(raw.desktopApplications === undefined ? {} : { desktopApplications }),
    workspaces,
    currentWorkspaceId,
    dock,
    activeWindowId: workspaces.find((w) => w.id === currentWorkspaceId)!
      .activeWindowId,
  };
}

/** Restore workspace-local focus and order without moving or recreating windows. */
export function switchWorkspaceLayout(
  layout: DesktopLayout,
  id: string,
): DesktopLayout {
  const workspace = layout.workspaces.find((w) => w.id === id);
  if (!workspace || id === layout.currentWorkspaceId) return layout;
  const activeWindowId =
    workspace.activeWindowId &&
    layout.windows.some(
      (win) =>
        win.id === workspace.activeWindowId &&
        !win.minimized &&
        inWorkspace(win, id),
    )
      ? workspace.activeWindowId
      : ([...workspace.order]
          .reverse()
          .find((key) =>
            layout.windows.some(
              (win) => win.id === key && !win.minimized && inWorkspace(win, id),
            ),
          ) ?? null);
  return { ...layout, currentWorkspaceId: id, activeWindowId };
}

export function activateLayoutWindow(
  layout: DesktopLayout,
  id: string,
  reveal = false,
): DesktopLayout {
  const target = layout.windows.find((win) => win.id === id);
  if (!target) return layout;
  const workspaceId = target.sticky
    ? layout.currentWorkspaceId
    : target.workspaceId;
  return {
    ...layout,
    currentWorkspaceId: workspaceId,
    activeWindowId: id,
    windows: layout.windows.map((win) =>
      win.id === id
        ? { ...win, minimized: false, shaded: reveal ? false : win.shaded }
        : win,
    ),
    workspaces: layout.workspaces.map((workspace) =>
      workspace.id === workspaceId
        ? {
            ...workspace,
            activeWindowId: id,
            order: [...workspace.order.filter((key) => key !== id), id],
          }
        : workspace,
    ),
  };
}

export function reconcileWorkspaceWindows(
  layout: DesktopLayout,
): DesktopLayout {
  const workspaces = layout.workspaces.map((workspace) => {
    const members = layout.windows.filter((win) =>
      inWorkspace(win, workspace.id),
    );
    const order = [
      ...new Set([
        ...workspace.order.filter((id) => members.some((win) => win.id === id)),
        ...members.map((win) => win.id),
      ]),
    ];
    const activeWindowId = members.some(
      (win) => win.id === workspace.activeWindowId && !win.minimized,
    )
      ? workspace.activeWindowId
      : ([...order]
          .reverse()
          .find((id) =>
            members.some((win) => win.id === id && !win.minimized),
          ) ?? null);
    return { ...workspace, order, activeWindowId };
  });
  return {
    ...layout,
    workspaces,
    activeWindowId:
      workspaces.find((workspace) => workspace.id === layout.currentWorkspaceId)
        ?.activeWindowId ?? null,
  };
}
