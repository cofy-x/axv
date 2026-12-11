import type {
  AppDefinition,
  Bounds,
  DesktopWindow,
  Point,
  Size,
  Viewport,
  WindowParams,
} from './types';

export const MENU_HEIGHT = 26;
export const APPLICATION_MENU_TOP = MENU_HEIGHT + 4;
export const APPLICATION_MENU_HEIGHT = 32;
export const STRIP_HEIGHT = 76;
export const DOCK_SIZE = 52;
export const DOCK_WIDTH = DOCK_SIZE + 12;
export const DOCK_HEIGHT = DOCK_SIZE + 8;
export const ICON_SIZE = { width: 80, height: 76 };

/** The visual viewport, including an on-screen keyboard, determines shell presentation. */
export function desktopLayoutMode(viewport: Size) {
  const mobile = viewport.width < 600;
  const short = viewport.height <= 480;
  return {
    mobile,
    short,
    sideDock:
      !mobile ||
      (short && viewport.width >= 480 && viewport.width > viewport.height),
  };
}

export function windowIdentity(
  app: AppDefinition,
  params: WindowParams = {},
): string {
  return `${app.id}:${app.windowKey?.(params) ?? 'main'}`;
}

/** Fit the window between the desktop controls, Dock and visible miniwindows. */
export function windowWorkArea(
  viewport: Viewport,
  hasMiniwindows: boolean,
  reserveTopRow = true,
): Bounds {
  const { mobile, sideDock } = desktopLayoutMode(viewport);
  const x = 4;
  const y =
    mobile && !reserveTopRow
      ? APPLICATION_MENU_TOP
      : APPLICATION_MENU_TOP + APPLICATION_MENU_HEIGHT + 2;
  const right = sideDock ? DOCK_WIDTH : 4;
  const bottom =
    (sideDock ? 8 : DOCK_HEIGHT) + (hasMiniwindows ? STRIP_HEIGHT : 0);
  return {
    x,
    y,
    width: Math.max(1, viewport.width - x - right),
    height: Math.max(1, viewport.height - y - bottom),
  };
}

/** Icons share the shell's reserved edges, with a small inset for their labels. */
export function iconWorkArea(
  viewport: Viewport,
  hasMiniwindows: boolean,
): Bounds {
  const area = windowWorkArea(viewport, hasMiniwindows);
  const y = Math.max(40, area.y + 4);
  return {
    x: area.x + 4,
    y,
    width: Math.max(1, area.width - 8),
    height: Math.max(1, area.y + area.height - y - 4),
  };
}

/** Prefer either free side of a source, then clamp on the side with more space. */
export function adjacentWindowBounds(
  bounds: Bounds,
  source: Bounds,
  workArea: Bounds,
  minSize?: Size,
): Bounds {
  const fitted = visibleBounds(bounds, workArea, minSize);
  const gap = 12;
  const right = source.x + source.width + gap;
  const left = source.x - fitted.width - gap;
  const rightSpace = workArea.x + workArea.width - right;
  const leftSpace = source.x - gap - workArea.x;
  const x =
    rightSpace >= fitted.width
      ? right
      : leftSpace >= fitted.width
        ? left
        : rightSpace >= leftSpace
          ? right
          : left;
  const placed = visibleBounds(
    { ...bounds, x, y: source.y },
    workArea,
    minSize,
  );
  // A short display may fit presentation, but must not shrink normal saved size.
  return { ...bounds, x: placed.x, y: placed.y };
}

/** Fit presentation without changing saved normal or restorable geometry. */
export function visibleBounds(
  bounds: Bounds,
  workArea: Bounds,
  minSize: Size = { width: 240, height: 160 },
): Bounds {
  const width = Math.min(workArea.width, Math.max(minSize.width, bounds.width));
  const height = Math.min(
    workArea.height,
    Math.max(minSize.height, bounds.height),
  );
  return {
    x: Math.round(
      Math.min(
        Math.max(workArea.x, bounds.x),
        workArea.x + workArea.width - width,
      ),
    ),
    y: Math.round(
      Math.min(
        Math.max(workArea.y, bounds.y),
        workArea.y + workArea.height - height,
      ),
    ),
    width: Math.round(width),
    height: Math.round(height),
  };
}

export function resizeBounds(
  bounds: Bounds,
  delta: Point,
  edge: string,
  minSize: Size,
  workArea: Bounds,
): Bounds {
  const start = visibleBounds(bounds, workArea, minSize);
  const minimumWidth = Math.min(minSize.width, workArea.width);
  const minimumHeight = Math.min(minSize.height, workArea.height);
  let left = start.x;
  let top = start.y;
  let right = left + start.width;
  let bottom = top + start.height;
  // Constrain the moving edge rather than moving the whole window at a boundary.
  if (edge.includes('e'))
    right = Math.min(
      workArea.x + workArea.width,
      Math.max(left + minimumWidth, right + delta.x),
    );
  if (edge.includes('s'))
    bottom = Math.min(
      workArea.y + workArea.height,
      Math.max(top + minimumHeight, bottom + delta.y),
    );
  if (edge.includes('w'))
    left = Math.max(workArea.x, Math.min(right - minimumWidth, left + delta.x));
  if (edge.includes('n'))
    top = Math.max(workArea.y, Math.min(bottom - minimumHeight, top + delta.y));
  return {
    x: Math.round(left),
    y: Math.round(top),
    width: Math.round(right - left),
    height: Math.round(bottom - top),
  };
}

/** Maximization changes presentation; the normal rectangle survives work-area changes. */
export function toggleWindowZoom(win: DesktopWindow): DesktopWindow {
  return win.zoomed
    ? {
        ...win,
        ...(win.restoreBounds ?? win),
        zoomed: false,
        restoreBounds: undefined,
      }
    : {
        ...win,
        restoreBounds: {
          x: win.x,
          y: win.y,
          width: win.width,
          height: win.height,
        },
        shaded: false,
        zoomed: true,
      };
}

/** Tile a window onto the left or right half of the desktop work area. */
export function snapWindowToSide(
  win: DesktopWindow,
  side: 'left' | 'right',
  workArea: Bounds,
  minSize: Size = { width: 280, height: 180 },
): DesktopWindow {
  const half = Math.floor(workArea.width / 2);
  const width = Math.max(Math.min(minSize.width, workArea.width), half);
  const x =
    side === 'left'
      ? workArea.x
      : Math.max(workArea.x, workArea.x + workArea.width - width);
  return {
    ...win,
    x,
    y: workArea.y,
    width,
    height: workArea.height,
    shaded: false,
    zoomed: false,
    minimized: false,
    restoreBounds: undefined,
  };
}

export function selectionAfterClick(
  current: string[],
  id: string,
  additive: boolean,
): string[] {
  if (!additive) return [id];
  return current.includes(id)
    ? current.filter((item) => item !== id)
    : [...current, id];
}

export function intersects(a: Bounds, b: Bounds): boolean {
  return (
    a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y
  );
}

export function marqueeBounds(start: Point, end: Point): Bounds {
  return {
    x: Math.min(start.x, end.x),
    y: Math.min(start.y, end.y),
    width: Math.abs(end.x - start.x),
    height: Math.abs(end.y - start.y),
  };
}

/** Clamp one shared movement vector so selected icons retain their spacing. */
export function moveIconGroup(
  positions: Record<string, Point>,
  ids: string[],
  delta: Point,
  area: Bounds,
  snap = false,
): Record<string, Point> {
  const entries = ids.flatMap((id) => {
    const point = positions[id];
    return point ? [[id, point] as const] : [];
  });
  const anchorEntry = entries[0];
  if (!anchorEntry) return {};
  const anchor = anchorEntry[1];
  const points = entries.map(([, point]) => point);
  const dx = snap
    ? Math.round((anchor.x + delta.x) / 8) * 8 - anchor.x
    : delta.x;
  const dy = snap
    ? Math.round((anchor.y + delta.y) / 8) * 8 - anchor.y
    : delta.y;
  const x = Math.min(
    Math.max(dx, area.x - Math.min(...points.map((point) => point.x))),
    area.x +
      area.width -
      ICON_SIZE.width -
      Math.max(...points.map((point) => point.x)),
  );
  const y = Math.min(
    Math.max(dy, area.y - Math.min(...points.map((point) => point.y))),
    area.y +
      area.height -
      ICON_SIZE.height -
      Math.max(...points.map((point) => point.y)),
  );
  return Object.fromEntries(
    entries.map(([id, point]) => [id, { x: point.x + x, y: point.y + y }]),
  );
}

export function initialIconPosition(index: number, area: Bounds): Point {
  const rows = Math.max(1, Math.floor(area.height / ICON_SIZE.height));
  const columnWidth = ICON_SIZE.width + 6;
  const columns = Math.max(1, Math.floor((area.width + 6) / columnWidth));
  const column = Math.floor(index / rows) % columns;
  const page = Math.floor(index / (rows * columns));
  return {
    x:
      area.x + Math.max(0, area.width - ICON_SIZE.width) - column * columnWidth,
    y: area.y + ((index % rows) + page * rows) * ICON_SIZE.height,
  };
}

/** Fit saved positions for display only; displaced icons use free cells, never a shared edge. */
export function fitDesktopIcons(
  ids: string[],
  saved: Record<string, Point>,
  area: Bounds,
): { positions: Record<string, Point>; height: number } {
  const positions: Record<string, Point> = {};
  const occupied: Bounds[] = [];
  let height = Math.max(area.height, ICON_SIZE.height);
  for (let index = 0; index < ids.length; index++)
    height = Math.max(
      height,
      initialIconPosition(index, area).y + ICON_SIZE.height - area.y,
    );
  for (const id of ids) {
    const point = saved[id];
    if (
      point &&
      point.x >= area.x &&
      point.x + ICON_SIZE.width <= area.x + area.width &&
      point.y >= area.y &&
      point.y + ICON_SIZE.height <= area.y + height
    ) {
      positions[id] = point;
      occupied.push({ ...point, ...ICON_SIZE });
    }
  }
  let slot = 0;
  for (const [index, id] of ids.entries()) {
    if (positions[id]) continue;
    let point = initialIconPosition(index, area);
    while (
      occupied.some((rect) => intersects(rect, { ...point, ...ICON_SIZE }))
    ) {
      point = initialIconPosition(slot++, area);
    }
    positions[id] = point;
    occupied.push({ ...point, ...ICON_SIZE });
    height = Math.max(height, point.y + ICON_SIZE.height - area.y);
  }
  return { positions, height };
}

export function overviewTransform(
  bounds: Bounds,
  index: number,
  count: number,
  workArea: Bounds,
): string {
  const columns = Math.min(
    count,
    Math.ceil(Math.sqrt((count * workArea.width) / workArea.height)),
  );
  const rows = Math.ceil(count / columns);
  const cellWidth = workArea.width / columns;
  const cellHeight = workArea.height / rows;
  const gap = Math.min(20, cellWidth / 4, cellHeight / 4);
  const scale = Math.min(
    (cellWidth - gap) / bounds.width,
    (cellHeight - gap) / bounds.height,
    1,
  );
  const x =
    workArea.x +
    (index % columns) * cellWidth +
    (cellWidth - bounds.width * scale) / 2;
  const y =
    workArea.y +
    Math.floor(index / columns) * cellHeight +
    (cellHeight - bounds.height * scale) / 2;
  return `translate(${x - bounds.x}px, ${y - bounds.y}px) scale(${scale})`;
}
