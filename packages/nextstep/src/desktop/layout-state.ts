import {
  activateLayoutWindow,
  inWorkspace,
  reconcileWorkspaceWindows,
  sanitizeLayout,
  unsupportedLayout,
  windowIdentity,
} from '../model';
import type { MenuRequest } from './overlays';
import type {
  AppDefinition,
  DesktopLayout,
  DesktopProps,
  DesktopWindow,
  WindowParams,
} from '../types';

export interface OverlayOpener {
  element: HTMLElement;
  activeWindowId: string | null;
}

export function sameParams(first: WindowParams, second: WindowParams): boolean {
  return (
    Object.keys(first).length === Object.keys(second).length &&
    Object.entries(first).every(([key, value]) => second[key] === value)
  );
}

export function menuOwnerAvailable(menu: MenuRequest, layout: DesktopLayout) {
  const id = menu.options?.ownerWindowId;
  if (!id) return true;
  const owner = layout.windows.find((win) => win.id === id);
  return (
    !!owner &&
    !owner.minimized &&
    inWorkspace(owner, layout.currentWorkspaceId) &&
    (menu.options?.ownerArea === 'titlebar' ||
      (layout.activeWindowId === id && !owner.shaded)) &&
    (!menu.opener ||
      (menu.opener.isConnected &&
        !!menu.opener.getClientRects().length &&
        getComputedStyle(menu.opener).visibility !== 'hidden' &&
        !menu.opener.matches(':disabled')))
  );
}

export function createDesktopWindow(options: {
  id: string;
  app: AppDefinition;
  params: WindowParams;
  workspaceId: string;
  title?: string;
  x: number;
  y: number;
}): DesktopWindow {
  return {
    id: options.id,
    appId: options.app.id,
    title: options.title ?? options.app.title,
    params: options.params,
    x: options.x,
    y: options.y,
    width: options.app.defaultSize?.width ?? 640,
    height: options.app.defaultSize?.height ?? 440,
    workspaceId: options.workspaceId,
    sticky: false,
    minimized: false,
    viewState: {},
    shaded: false,
    zoomed: false,
  };
}

export function initialDesktopLayout(props: DesktopProps): DesktopLayout {
  let state = sanitizeLayout(props.initialLayout, props.apps);
  if (props.initialLayout && !unsupportedLayout(props.initialLayout))
    return state;
  state.desktopApplications = { ...props.initialDesktopApplications };
  const dockOrder = [...new Set(props.initialDockOrder ?? [])];
  state.dock = [
    ...dockOrder.flatMap((appId) =>
      state.dock.filter((entry) => entry.appId === appId),
    ),
    ...state.dock.filter((entry) => !dockOrder.includes(entry.appId)),
  ];
  for (const initial of props.initialWindows ?? []) {
    const app = props.apps.find((candidate) => candidate.id === initial.appId);
    if (!app) continue;
    const params = initial.params ?? {};
    const id = windowIdentity(app, params);
    if (state.windows.some((window) => window.id === id)) continue;
    const index = state.windows.length;
    state.windows.push(
      createDesktopWindow({
        id,
        app,
        params,
        title: initial.title,
        workspaceId: state.currentWorkspaceId,
        x: 190 + index * 32,
        y: 52 + index * 32,
      }),
    );
    if (!state.dock.some((entry) => entry.appId === app.id))
      state.dock.push({ appId: app.id, pinned: false });
    state = activateLayoutWindow(reconcileWorkspaceWindows(state), id);
  }
  return state;
}
