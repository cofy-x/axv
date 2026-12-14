import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { MutableRefObject } from 'react';
import type { MenuRequest } from './overlays';
import type {
  AppDefinition,
  DesktopAPI,
  DesktopLayout,
  DialogOptions,
  DialogResult,
  MenuItem,
  MenuOptions,
  Point,
} from '../types';
import { menuOwnerAvailable } from './layout-state';
import type { OverlayOpener } from './layout-state';

export interface DialogRequestEntry {
  id: number;
  options: DialogOptions;
  resolve: (result: DialogResult) => void;
  opener: OverlayOpener | null;
}

/** Coordinates desktop context menus, modal dialog queuing, and opener focus return. */
export function useDesktopOverlays(
  layout: DesktopLayout,
  apps: AppDefinition[],
  apiRef: MutableRefObject<DesktopAPI | null>,
) {
  const [menu, setMenu] = useState<MenuRequest | null>(null);
  const menuRef = useRef(menu);
  menuRef.current = menu;
  useLayoutEffect(() => {
    if (menu && !menuOwnerAvailable(menu, layout)) setMenu(null);
  }, [menu, layout, apps]);
  const menuCounter = useRef(0);
  const menuActionOpener = useRef<OverlayOpener | null>(null);
  const pendingFocusReturn = useRef<OverlayOpener | null>(null);
  const [dialogs, setDialogs] = useState<DialogRequestEntry[]>([]);
  const dialogsRef = useRef(dialogs);
  dialogsRef.current = dialogs;
  const dialogCounter = useRef(0);

  useLayoutEffect(() => {
    if (menu || dialogs.length) return;
    // Window controls become interactive again only after the overlay unmounts.
    const opener = pendingFocusReturn.current;
    pendingFocusReturn.current = null;
    if (!opener || opener.activeWindowId !== layout.activeWindowId) return;
    const target = opener.element;
    const active = document.activeElement;
    if (
      !target.isConnected ||
      target.matches(':disabled') ||
      target.closest('[inert], [hidden]') ||
      !target.getClientRects().length ||
      getComputedStyle(target).visibility === 'hidden' ||
      (active instanceof HTMLElement &&
        active !== document.body &&
        active !== target)
    )
      return;
    target.focus({ preventScroll: true });
  }, [menu, dialogs, layout.activeWindowId]);

  const dialog = useCallback(
    (options: DialogOptions) =>
      new Promise<DialogResult>((resolve) => {
        const element =
          menuRef.current?.opener ??
          (document.activeElement instanceof HTMLElement
            ? document.activeElement
            : null);
        const opener =
          menuActionOpener.current ??
          dialogsRef.current.at(-1)?.opener ??
          (element?.closest('.ns-dialog-layer')
            ? pendingFocusReturn.current
            : element
              ? {
                  element,
                  activeWindowId: apiRef.current?.activeWindowId ?? null,
                }
              : null);
        menuRef.current = null;
        setMenu(null);
        const request: DialogRequestEntry = {
          id: ++dialogCounter.current,
          options,
          resolve,
          opener,
        };
        dialogsRef.current = [...dialogsRef.current, request];
        setDialogs(dialogsRef.current);
      }),
    [apiRef],
  );

  const contextMenu = useCallback(
    (items: MenuItem[], point: Point, options?: MenuOptions) => {
      if (items.length) {
        const next: MenuRequest = {
          id: ++menuCounter.current,
          items,
          point,
          options,
          opener:
            document.activeElement instanceof HTMLElement
              ? document.activeElement
              : null,
        };
        menuRef.current = next;
        setMenu(next);
      }
    },
    [],
  );

  const dialogRequest = dialogs[0];
  const dismissMenu = (action?: () => void) => {
    if (menu && !menuOwnerAvailable(menu, layout)) {
      menuRef.current = null;
      setMenu(null);
      return;
    }
    const opener = menu?.opener
      ? { element: menu.opener, activeWindowId: layout.activeWindowId }
      : null;
    pendingFocusReturn.current = opener;
    menuRef.current = null;
    setMenu(null);
    // A dialog opened by this action must inherit the original menu trigger.
    menuActionOpener.current = opener;
    try {
      action?.();
    } finally {
      menuActionOpener.current = null;
    }
  };

  const resolveDialog = (result: DialogResult) => {
    if (!dialogRequest) return;
    pendingFocusReturn.current = dialogRequest.opener;
    dialogsRef.current = dialogsRef.current.filter(
      (request) => request.id !== dialogRequest.id,
    );
    setDialogs(dialogsRef.current);
    dialogRequest.resolve(result);
  };

  const clearOwnerMenu = useCallback((ownerWindowId: string) => {
    setMenu((current) => {
      const next =
        current?.options?.ownerWindowId === ownerWindowId ? null : current;
      menuRef.current = next;
      return next;
    });
  }, []);

  const closeMenu = useCallback(() => {
    menuRef.current = null;
    setMenu(null);
  }, []);

  return {
    menu,
    menuRef,
    dialogRequest,
    dialogsRef,
    dialog,
    contextMenu,
    dismissMenu,
    resolveDialog,
    clearOwnerMenu,
    closeMenu,
  };
}
