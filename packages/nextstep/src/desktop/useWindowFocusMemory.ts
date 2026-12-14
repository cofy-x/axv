import { useEffect, useRef } from 'react';
import type { DesktopWindow } from '../types';

/**
 * Remembers the last focused element inside each desktop window and restores
 * focus when switching windows, workspaces, or dismissing overlays.
 */
export function useWindowFocusMemory({
  windows,
  activeWindowId,
  currentWorkspaceId,
  dialogOpen,
  overview,
  hasStatus,
  noticeFocusRevision,
}: {
  windows: DesktopWindow[];
  activeWindowId: string | null;
  currentWorkspaceId: string;
  dialogOpen: boolean;
  overview: boolean;
  hasStatus: boolean;
  noticeFocusRevision: number;
}) {
  const focusedElements = useRef(new Map<string, HTMLElement>());
  const focusedContext = useRef({
    windowId: activeWindowId,
    workspaceId: currentWorkspaceId,
  });

  useEffect(() => {
    const capture = (event: FocusEvent) => {
      const target = event.target;
      if (
        !(target instanceof HTMLElement) ||
        target.classList.contains('ns-overview-pick')
      )
        return;
      const frame = target.closest<HTMLElement>('[data-window-id]');
      if (frame?.dataset.windowId)
        focusedElements.current.set(frame.dataset.windowId, target);
    };
    document.addEventListener('focusin', capture);
    return () => document.removeEventListener('focusin', capture);
  }, []);

  useEffect(() => {
    for (const [id, element] of focusedElements.current)
      if (!element.isConnected) focusedElements.current.delete(id);
  }, [windows]);

  useEffect(() => {
    const contextChanged =
      focusedContext.current.windowId !== activeWindowId ||
      focusedContext.current.workspaceId !== currentWorkspaceId;
    focusedContext.current = {
      windowId: activeWindowId,
      workspaceId: currentWorkspaceId,
    };
    if (dialogOpen) return;
    const active = document.activeElement;
    // Dialog dismissal may already have restored its opener outside the window.
    // Explicit window/workspace activation still restores that window's focus.
    if (
      !contextChanged &&
      active instanceof HTMLElement &&
      active !== document.body &&
      active.isConnected &&
      !active.matches(':disabled') &&
      !active.closest('[inert], [hidden], .ns-dialog-layer') &&
      active.getClientRects().length > 0 &&
      getComputedStyle(active).visibility === 'visible'
    )
      return;
    const id = activeWindowId;
    if (!id) return;
    const frame = Array.from(
      document.querySelectorAll<HTMLElement>('[data-window-id]'),
    ).find((item) => item.dataset.windowId === id);
    if (!frame || frame.inert) return;
    if (frame.contains(document.activeElement)) return;
    const saved = focusedElements.current.get(id);
    if (
      saved?.isConnected &&
      saved.offsetParent !== null &&
      !saved.closest('[inert]')
    )
      saved.focus({ preventScroll: true });
    else frame.focus({ preventScroll: true });
  }, [
    activeWindowId,
    currentWorkspaceId,
    dialogOpen,
    overview,
    hasStatus,
    noticeFocusRevision,
  ]);
}
