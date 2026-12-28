import { useEffect, useRef, useState } from 'react';
import type {
  Dispatch,
  SetStateAction,
  PointerEvent as ReactPointerEvent,
} from 'react';
import {
  ICON_SIZE,
  fitDesktopIcons,
  inWorkspace,
  intersects,
  marqueeBounds,
  moveIconGroup,
  resizeBounds,
  selectionAfterClick,
  visibleBounds,
} from '../model';
import type {
  Bounds,
  DesktopAPI,
  DesktopIcon,
  DesktopLayout,
  DesktopProps,
  DesktopWindow,
  MenuItem,
  Point,
} from '../types';
import { usePointerGesture } from './usePointerGesture';
import { openDesktopIcon, resolveApplication } from './applications';

interface GestureOptions {
  props: Pick<DesktopProps, 'apps' | 'icons' | 'iconSnap'>;
  layout: DesktopLayout;
  setLayout: Dispatch<SetStateAction<DesktopLayout>>;
  workArea: Bounds;
  iconArea: Bounds;
  mobile: boolean;
  overview: boolean;
  dismissOverview: () => void;
  overlayActive: boolean;
  api: DesktopAPI;
  activateWindow: (id: string) => void;
  focusDesktop: () => void;
  desktopItems: (ids: string[]) => MenuItem[];
}

const editable = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  !!target.closest('input, textarea, select, [contenteditable="true"]');

/** Preview pointer movement locally, then commit once a gesture completes. */
export function useDesktopGestures({
  props,
  layout,
  setLayout,
  workArea,
  iconArea,
  mobile,
  overview,
  dismissOverview,
  overlayActive,
  api,
  activateWindow,
  focusDesktop,
  desktopItems,
}: GestureOptions) {
  const { contextMenu } = api;
  const beginGesture = usePointerGesture();
  const [selection, setSelection] = useState<string[]>([]);
  const selectionRef = useRef(selection);
  selectionRef.current = selection;
  const [windowPreview, setWindowPreview] = useState<Record<string, Bounds>>(
    {},
  );
  const [iconPreview, setIconPreview] = useState<Record<string, Point>>({});
  const [marquee, setMarquee] = useState<Bounds | null>(null);
  const desktopRef = useRef<HTMLDivElement>(null);
  const lastTouch = useRef<{ id: string; time: number } | null>(null);
  const pendingTouchActivation = useRef<{ id: string; time: number } | null>(
    null,
  );
  const lastTouchActivation = useRef<{ id: string; time: number } | null>(null);
  const iconKey = mobile ? 'compactIcons' : 'icons';
  const fittedIcons = fitDesktopIcons(
    props.icons.map((icon) => icon.id),
    layout[iconKey],
    iconArea,
  );
  const iconPosition = (icon: DesktopIcon): Point =>
    iconPreview[icon.id] ?? fittedIcons.positions[icon.id] ?? { x: 0, y: 0 };
  const contentPoint = (point: Point): Point => ({
    x: point.x + (desktopRef.current?.scrollLeft ?? 0),
    y: point.y + (desktopRef.current?.scrollTop ?? 0),
  });
  useEffect(() => {
    desktopRef.current?.scrollTo(0, 0);
  }, [mobile]);
  useEffect(() => {
    setSelection((current) => {
      const next = current.filter((id) =>
        props.icons.some((icon) => icon.id === id),
      );
      return next.length === current.length ? current : next;
    });
  }, [props.icons]);
  const keyboardRef = useRef({
    overlayActive,
    overview,
    dismissOverview,
    api,
    currentWorkspaceId: layout.currentWorkspaceId,
    icons: props.icons,
    selection,
  });
  keyboardRef.current = {
    overlayActive,
    overview,
    dismissOverview,
    api,
    currentWorkspaceId: layout.currentWorkspaceId,
    icons: props.icons,
    selection,
  };
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      const current = keyboardRef.current;
      if (current.overlayActive) return;
      if (event.key === 'Escape') {
        if (current.overview) current.dismissOverview();
        setSelection([]);
      }
      if (
        (event.metaKey || event.ctrlKey) &&
        event.key.toLowerCase() === 'w' &&
        current.api.activeWindowId
      ) {
        event.preventDefault();
        void current.api.closeWindow(current.api.activeWindowId);
      }
      if (event.ctrlKey && event.key === 'F6') {
        event.preventDefault();
        const windows = current.api.windows
          .filter(
            (win) =>
              inWorkspace(win, current.currentWorkspaceId) && !win.minimized,
          )
          .map((win) => win.id);
        const index = windows.indexOf(current.api.activeWindowId ?? '');
        const next =
          windows[
            (index + (event.shiftKey ? -1 : 1) + windows.length) %
              windows.length
          ];
        if (next) current.api.focusWindow(next);
        return;
      }
      if (event.altKey && /^[1-9]$/.test(event.key)) {
        const workspace = current.api.workspaces[Number(event.key) - 1];
        if (workspace) {
          event.preventDefault();
          current.api.switchWorkspace(workspace.id);
        }
        return;
      }
      if (
        event.altKey &&
        event.shiftKey &&
        !editable(event.target) &&
        current.api.activeWindowId &&
        (event.key === 'ArrowLeft' || event.key === 'ArrowRight')
      ) {
        event.preventDefault();
        current.api.snapWindow(
          current.api.activeWindowId,
          event.key === 'ArrowLeft' ? 'left' : 'right',
        );
        return;
      }
      if (event.key === 'F10') {
        event.preventDefault();
        const button = document.querySelector<HTMLButtonElement>(
          '[aria-label="Workspace menu"]',
        );
        button?.focus();
        button?.click();
        return;
      }
      if (editable(event.target)) return;
      if (!desktopRef.current?.contains(event.target as Node)) return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'a') {
        event.preventDefault();
        setSelection(current.icons.map((icon) => icon.id));
      }
      if (
        event.key === 'Enter' ||
        ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'o')
      ) {
        event.preventDefault();
        current.icons
          .filter((icon) => current.selection.includes(icon.id))
          .forEach((icon) => openDesktopIcon(icon, current.api));
      }
    };
    document.addEventListener('keydown', keydown);
    return () => document.removeEventListener('keydown', keydown);
  }, [desktopRef]);
  const beginWindowGesture = (
    event: ReactPointerEvent,
    win: DesktopWindow,
    edge?: string,
  ) => {
    pendingTouchActivation.current = null;
    if (event.button !== 0 || mobile || overview || win.zoomed) return;
    event.preventDefault();
    event.stopPropagation();
    activateWindow(win.id);
    const app = resolveApplication(props.apps, win.appId);
    const bounds = visibleBounds(win, workArea, app.minSize);
    const origin = { x: event.clientX, y: event.clientY };
    let next = bounds;
    let moved = false;
    beginGesture(
      event,
      (point) => {
        const delta = { x: point.x - origin.x, y: point.y - origin.y };
        if (Math.abs(delta.x) + Math.abs(delta.y) < 2 && !moved) return;
        moved = true;
        next = edge
          ? resizeBounds(
              bounds,
              delta,
              edge,
              app.minSize ?? { width: 240, height: 160 },
              workArea,
            )
          : visibleBounds(
              { ...bounds, x: bounds.x + delta.x, y: bounds.y + delta.y },
              workArea,
              app.minSize,
            );
        setWindowPreview({ [win.id]: next });
      },
      (_, cancelled) => {
        setWindowPreview({});
        if (!cancelled && moved)
          setLayout((current) => ({
            ...current,
            windows: current.windows.map((candidate) =>
              candidate.id === win.id
                ? {
                    ...candidate,
                    ...next,
                    zoomed: false,
                    restoreBounds: undefined,
                  }
                : candidate,
            ),
          }));
      },
    );
  };
  const beginIconGesture = (
    event: ReactPointerEvent<HTMLButtonElement>,
    icon: DesktopIcon,
  ) => {
    pendingTouchActivation.current = null;
    if (event.button !== 0) return;
    event.stopPropagation();
    focusDesktop();
    event.currentTarget.focus({ preventScroll: true });
    const additive = event.shiftKey || event.metaKey || event.ctrlKey;
    const touchScroll =
      event.pointerType === 'touch' && fittedIcons.height > iconArea.height;
    const prior = selectionRef.current;
    const ids = additive
      ? selectionAfterClick(prior, icon.id, true)
      : prior.includes(icon.id)
        ? prior
        : [icon.id];
    setSelection(ids);
    const origin = contentPoint({ x: event.clientX, y: event.clientY });
    const dragArea = { ...iconArea, ...contentPoint(iconArea) };
    const starting = Object.fromEntries(
      props.icons.map((item) => [item.id, iconPosition(item)]),
    );
    let next: Record<string, Point> = {};
    let delta = { x: 0, y: 0 };
    let dragged = false;
    let longPressed = false;
    const timer =
      event.pointerType === 'touch'
        ? globalThis.setTimeout(() => {
            longPressed = true;
            contextMenu(desktopItems(ids), {
              x: event.clientX,
              y: event.clientY,
            });
          }, 550)
        : undefined;
    beginGesture(
      event,
      (clientPoint) => {
        const point = contentPoint(clientPoint);
        const dx = point.x - origin.x,
          dy = point.y - origin.y;
        if (Math.abs(dx) + Math.abs(dy) > 6) {
          globalThis.clearTimeout(timer);
          dragged = true;
        }
        if (!dragged || longPressed || touchScroll) return;
        delta = { x: dx, y: dy };
        next = moveIconGroup(starting, ids, delta, dragArea);
        setIconPreview(next);
      },
      (_, cancelled) => {
        globalThis.clearTimeout(timer);
        setIconPreview({});
        if (cancelled) {
          pendingTouchActivation.current = null;
          setSelection(prior);
          return;
        }
        if (longPressed || (dragged && touchScroll)) return;
        if (dragged) {
          if (props.iconSnap)
            next = moveIconGroup(starting, ids, delta, dragArea, true);
          setLayout((current) => ({
            ...current,
            [iconKey]: { ...current[iconKey], ...next },
          }));
        } else {
          if (!additive) setSelection([icon.id]);
          if (event.pointerType === 'touch') {
            if (
              lastTouch.current?.id === icon.id &&
              Date.now() - lastTouch.current.time < 450
            ) {
              pendingTouchActivation.current = {
                id: icon.id,
                time: Date.now(),
              };
              lastTouch.current = null;
            } else lastTouch.current = { id: icon.id, time: Date.now() };
          }
        }
      },
    );
  };
  const beginMarquee = (event: ReactPointerEvent<HTMLDivElement>) => {
    pendingTouchActivation.current = null;
    if (event.target !== event.currentTarget || event.button !== 0) return;
    focusDesktop();
    event.currentTarget.focus();
    const origin = { x: event.clientX, y: event.clientY };
    const additive = event.metaKey || event.ctrlKey || event.shiftKey;
    const touchScroll =
      event.pointerType === 'touch' && fittedIcons.height > iconArea.height;
    const previous = selection;
    const initial = additive ? previous : [];
    setSelection(initial);
    let moved = false;
    let longPressed = false;
    const timer =
      event.pointerType === 'touch'
        ? globalThis.setTimeout(() => {
            longPressed = true;
            setMarquee(null);
            contextMenu(desktopItems(initial), origin);
          }, 550)
        : undefined;
    beginGesture(
      event,
      (point) => {
        if (Math.abs(point.x - origin.x) + Math.abs(point.y - origin.y) > 6) {
          moved = true;
          globalThis.clearTimeout(timer);
        }
        if (!moved || longPressed || touchScroll) return;
        const rectangle = marqueeBounds(origin, point);
        setMarquee(rectangle);
        const contentRectangle = { ...rectangle, ...contentPoint(rectangle) };
        const selected = props.icons
          .filter((icon) =>
            intersects(contentRectangle, {
              ...iconPosition(icon),
              ...ICON_SIZE,
            }),
          )
          .map((icon) => icon.id);
        setSelection([...new Set([...initial, ...selected])]);
      },
      (_, cancelled) => {
        globalThis.clearTimeout(timer);
        setMarquee(null);
        if (cancelled) setSelection(previous);
      },
    );
  };
  const clickIcon = (icon: DesktopIcon, withoutPointer: boolean) => {
    const pending = pendingTouchActivation.current;
    pendingTouchActivation.current = null;
    if (withoutPointer) {
      openDesktopIcon(icon, api);
      return;
    }
    if (pending?.id !== icon.id || Date.now() - pending.time >= 700) return;
    // Open after the touch-generated click has its target, so it cannot hit
    // an action in the newly opened window at the same screen position.
    lastTouchActivation.current = { id: icon.id, time: Date.now() };
    openDesktopIcon(icon, api);
  };
  const doubleClickIcon = (icon: DesktopIcon) => {
    if (
      lastTouchActivation.current?.id === icon.id &&
      Date.now() - lastTouchActivation.current.time < 700
    )
      return;
    openDesktopIcon(icon, api);
  };
  return {
    selection,
    setSelection,
    windowPreview,
    marquee,
    desktopRef,
    iconArea,
    iconContentHeight: fittedIcons.height,
    iconPosition,
    beginWindowGesture,
    beginIconGesture,
    beginMarquee,
    clickIcon,
    doubleClickIcon,
    focusDesktop,
    desktopItems,
    contextMenu,
  };
}

export type DesktopGestures = ReturnType<typeof useDesktopGestures>;
