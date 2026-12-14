import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  activateLayoutWindow,
  adjacentWindowBounds,
  arrangeDesktopIconPositions,
  desktopApplicationIcons,
  desktopLayoutMode,
  iconWorkArea,
  inWorkspace,
  isApplicationOnDesktop as applicationOnDesktop,
  minimizedWindows,
  reconcileWorkspaceWindows,
  showDesktopApplication as updateDesktopApplication,
  snapWindowToSide,
  switchWorkspaceLayout,
  toggleWindowZoom,
  unsupportedLayout,
  validAppId,
  visibleBounds,
  windowIdentity,
  windowWorkArea,
} from '../model';
import type {
  ClipShortcut,
  DesktopAPI,
  DesktopLayout,
  DesktopProps,
  DesktopWindow,
  WindowParams,
  WindowStateUpdate,
} from '../types';
import { viewportSize } from './useViewport';
import { updateWindowViewState } from './window-state';
import { launchApplication, resolveApplication } from './applications';
import {
  createDesktopWindow,
  initialDesktopLayout,
  sameParams,
} from './layout-state';
import { useDesktopOverlays } from './useDesktopOverlays';

export { initialDesktopLayout } from './layout-state';

/** The single owner of persisted desktop state and stable application commands. */
export function useDesktopController(props: DesktopProps) {
  const [layout, setLayout] = useState<DesktopLayout>(() =>
    initialDesktopLayout(props),
  );
  const [persistenceBlocked, setPersistenceBlocked] = useState(
    () => !!props.initialLayoutError || unsupportedLayout(props.initialLayout),
  );
  const propsRef = useRef(props);
  propsRef.current = props;
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const apiRef = useRef<DesktopAPI | null>(null);
  const [overview, setOverview] = useState(false);
  const {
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
  } = useDesktopOverlays(layout, props.apps, apiRef);
  const closeHandlers = useRef(
    new Map<string, () => boolean | Promise<boolean>>(),
  );
  const closing = useRef(new Set<string>());
  useEffect(() => {
    if (!persistenceBlocked) propsRef.current.onLayoutChange?.(layout);
  }, [layout, persistenceBlocked]);

  const activateWindow = useCallback(
    (id: string, reveal = false) => {
      if (dialogsRef.current.length) return;
      setOverview(false);
      setLayout((current) => activateLayoutWindow(current, id, reveal));
    },
    [dialogsRef],
  );
  const focusWindow = useCallback(
    (id: string) => activateWindow(id, true),
    [activateWindow],
  );
  const focusDesktop = useCallback(() => {
    if (dialogsRef.current.length) return;
    setLayout((current) => ({
      ...current,
      activeWindowId: null,
      workspaces: current.workspaces.map((workspace) =>
        workspace.id === current.currentWorkspaceId
          ? { ...workspace, activeWindowId: null }
          : workspace,
      ),
    }));
  }, [dialogsRef]);
  const openApp = useCallback(
    (
      appId: string,
      params: WindowParams = {},
      options?: { title?: string },
    ) => {
      if (!validAppId(appId)) return '';
      const app = resolveApplication(propsRef.current.apps, appId);
      const restored = apiRef.current?.windows.find(
        (win) => win.appId === appId && sameParams(win.params, params),
      );
      if (!restored && app.unavailable !== undefined) {
        void apiRef.current?.dialog({
          title: 'Application unavailable',
          message: app.unavailable,
          buttons: [{ label: 'OK', value: 'ok', default: true }],
        });
        return '';
      }
      const id = restored?.id ?? windowIdentity(app, params);
      setOverview(false);
      setLayout((current) => {
        const existing = current.windows.find((item) => item.id === id);
        if (!existing && app.unavailable !== undefined) return current;
        const index = current.windows.length % 6;
        const next: DesktopWindow = existing
          ? { ...existing, title: options?.title ?? existing.title }
          : createDesktopWindow({
              id,
              app,
              params,
              title: options?.title,
              workspaceId: current.currentWorkspaceId,
              x: 190 + index * 26,
              y: 48 + index * 28,
            });
        if (!existing && app.initialPlacement === 'beside-active') {
          const viewport = viewportSize();
          const source = current.windows.find(
            (win) =>
              win.id === current.activeWindowId &&
              !win.minimized &&
              inWorkspace(win, current.currentWorkspaceId),
          );
          if (source && !desktopLayoutMode(viewport).mobile) {
            const area = windowWorkArea(
              viewport,
              minimizedWindows(current.windows, current.currentWorkspaceId)
                .length > 0,
            );
            const sourceApp = resolveApplication(
              propsRef.current.apps,
              source.appId,
            );
            const sourceBounds = source.zoomed
              ? area
              : visibleBounds(source, area, sourceApp.minSize);
            Object.assign(
              next,
              adjacentWindowBounds(next, sourceBounds, area, app.minSize),
            );
          }
        }
        return activateLayoutWindow(
          reconcileWorkspaceWindows({
            ...current,
            windows: [
              ...current.windows.filter((item) => item.id !== id),
              next,
            ],
            dock: current.dock.some((entry) => entry.appId === appId)
              ? current.dock
              : [...current.dock, { appId, pinned: false }],
          }),
          id,
          true,
        );
      });
      return id;
    },
    [],
  );
  const launchApp = useCallback(
    (appId: string) => {
      if (!validAppId(appId) || !apiRef.current || dialogsRef.current.length)
        return;
      launchApplication(propsRef.current.apps, apiRef.current, appId);
    },
    [dialogsRef],
  );
  const closeWindow = useCallback(
    async (id: string): Promise<boolean> => {
      if (closing.current.has(id)) return false;
      closing.current.add(id);
      try {
        if ((await closeHandlers.current.get(id)?.()) === false) return false;
        setLayout((current) =>
          reconcileWorkspaceWindows({
            ...current,
            windows: current.windows.filter((win) => win.id !== id),
          }),
        );
        clearOwnerMenu(id);
        return true;
      } finally {
        closing.current.delete(id);
      }
    },
    [clearOwnerMenu],
  );
  const setTitle = useCallback(
    (id: string, title: string) =>
      setLayout((current) =>
        current.windows.find((win) => win.id === id)?.title === title
          ? current
          : {
              ...current,
              windows: current.windows.map((win) =>
                win.id === id ? { ...win, title } : win,
              ),
            },
      ),
    [],
  );
  const updateWindowState = useCallback(
    (id: string, update: WindowStateUpdate) =>
      setLayout((current) => updateWindowViewState(current, id, update)),
    [],
  );
  const switchWorkspace = useCallback(
    (id: string) => {
      if (dialogsRef.current.length) return;
      closeMenu();
      setOverview(false);
      setLayout((current) => switchWorkspaceLayout(current, id));
    },
    [closeMenu, dialogsRef],
  );
  const renameWorkspace = useCallback((id: string, name: string) => {
    const clean = name.trim().slice(0, 40);
    setLayout((current) => ({
      ...current,
      workspaces: current.workspaces.map((workspace) =>
        workspace.id === id ? { ...workspace, name: clean } : workspace,
      ),
    }));
  }, []);
  const moveWindow = useCallback(
    (id: string, workspaceId: string) =>
      setLayout((current) =>
        !current.workspaces.some((workspace) => workspace.id === workspaceId)
          ? current
          : reconcileWorkspaceWindows({
              ...current,
              windows: current.windows.map((win) =>
                win.id === id ? { ...win, workspaceId, sticky: false } : win,
              ),
            }),
      ),
    [],
  );
  const setWindowSticky = useCallback(
    (id: string, sticky: boolean) =>
      setLayout((current) =>
        reconcileWorkspaceWindows({
          ...current,
          windows: current.windows.map((win) =>
            win.id === id ? { ...win, sticky } : win,
          ),
        }),
      ),
    [],
  );
  const minimizeWindow = useCallback(
    (id: string) =>
      setLayout((current) =>
        reconcileWorkspaceWindows({
          ...current,
          windows: current.windows.map((win) =>
            win.id === id ? { ...win, minimized: true } : win,
          ),
        }),
      ),
    [],
  );
  const toggleShade = useCallback(
    (id: string) =>
      setLayout((current) => ({
        ...current,
        windows: current.windows.map((win) =>
          win.id === id ? { ...win, shaded: !win.shaded } : win,
        ),
      })),
    [],
  );
  const toggleZoom = useCallback(
    (id: string) =>
      setLayout((current) => ({
        ...current,
        windows: current.windows.map((win) =>
          win.id === id ? toggleWindowZoom(win) : win,
        ),
      })),
    [],
  );
  const snapWindow = useCallback(
    (id: string, side: 'left' | 'right') =>
      setLayout((current) => {
        const viewport = viewportSize();
        const area = windowWorkArea(
          viewport,
          minimizedWindows(current.windows, current.currentWorkspaceId).length >
            0,
        );
        return {
          ...current,
          windows: current.windows.map((win) => {
            if (win.id !== id) return win;
            const app = resolveApplication(propsRef.current.apps, win.appId);
            return snapWindowToSide(win, side, area, app.minSize);
          }),
        };
      }),
    [],
  );
  const addClipShortcut = useCallback((shortcut: Omit<ClipShortcut, 'id'>) => {
    if (!validAppId(shortcut.appId)) return;
    setLayout((current) => ({
      ...current,
      workspaces: current.workspaces.map((workspace) =>
        workspace.id !== current.currentWorkspaceId ||
        workspace.clip.some(
          (item) =>
            item.appId === shortcut.appId &&
            sameParams(item.params, shortcut.params),
        )
          ? workspace
          : {
              ...workspace,
              clip: [
                ...workspace.clip,
                { ...shortcut, id: crypto.randomUUID() },
              ].slice(-32),
            },
      ),
    }));
  }, []);
  const removeClipShortcut = useCallback(
    (id: string) =>
      setLayout((current) => ({
        ...current,
        workspaces: current.workspaces.map((workspace) => ({
          ...workspace,
          clip: workspace.clip.filter((item) => item.id !== id),
        })),
      })),
    [],
  );
  const arrangeIcons = useCallback(
    () =>
      setLayout((current) => {
        const viewport = viewportSize();
        const area = iconWorkArea(
          viewport,
          minimizedWindows(current.windows, current.currentWorkspaceId).length >
            0,
        );
        const key = desktopLayoutMode(viewport).mobile
          ? 'compactIcons'
          : 'icons';
        return {
          ...current,
          [key]: arrangeDesktopIconPositions(
            current[key],
            desktopApplicationIcons(
              current,
              propsRef.current.apps,
              propsRef.current.icons,
            ),
            area,
          ),
        };
      }),
    [],
  );
  const isApplicationOnDesktop = useCallback(
    (appId: string) =>
      applicationOnDesktop(
        { desktopApplications: layoutRef.current.desktopApplications },
        propsRef.current.apps,
        propsRef.current.icons,
        appId,
      ),
    [],
  );
  const showDesktopApplication = useCallback(
    (appId: string, shown: boolean) => {
      setLayout((current) => updateDesktopApplication(current, appId, shown));
    },
    [],
  );
  const icons = useMemo(
    () =>
      desktopApplicationIcons(
        { desktopApplications: layout.desktopApplications },
        props.apps,
        props.icons,
      ),
    [layout.desktopApplications, props.apps, props.icons],
  );
  const beforeClose = useCallback(
    (id: string, handler: () => boolean | Promise<boolean>) => {
      closeHandlers.current.set(id, handler);
      return () => {
        if (closeHandlers.current.get(id) === handler)
          closeHandlers.current.delete(id);
      };
    },
    [],
  );
  const isOverlayOpen = useCallback(
    (kind: 'any' | 'dialog' | 'menu' = 'any') => {
      if (kind === 'dialog') return dialogsRef.current.length > 0;
      if (kind === 'menu') return menuRef.current !== null;
      return dialogsRef.current.length > 0 || menuRef.current !== null;
    },
    [dialogsRef, menuRef],
  );
  const showAllWindows = useCallback(
    () => setOverview((current) => !current),
    [],
  );
  const commands = useMemo(
    () => ({
      launchApp,
      isApplicationOnDesktop,
      showDesktopApplication,
      openApp,
      closeWindow,
      focusWindow,
      setTitle,
      updateWindowState,
      switchWorkspace,
      renameWorkspace,
      moveWindow,
      setWindowSticky,
      minimizeWindow,
      toggleShade,
      toggleZoom,
      snapWindow,
      addClipShortcut,
      removeClipShortcut,
      arrangeIcons,
      contextMenu,
      dialog,
      isOverlayOpen,
      beforeClose,
      showAllWindows,
    }),
    [
      launchApp,
      isApplicationOnDesktop,
      showDesktopApplication,
      openApp,
      closeWindow,
      focusWindow,
      setTitle,
      updateWindowState,
      switchWorkspace,
      renameWorkspace,
      moveWindow,
      setWindowSticky,
      minimizeWindow,
      toggleShade,
      toggleZoom,
      snapWindow,
      addClipShortcut,
      removeClipShortcut,
      arrangeIcons,
      contextMenu,
      dialog,
      isOverlayOpen,
      beforeClose,
      showAllWindows,
    ],
  );
  const readyApi = useMemo<DesktopAPI>(
    () => ({
      get windows() {
        return layoutRef.current.windows;
      },
      get activeWindowId() {
        return layoutRef.current.activeWindowId;
      },
      get workspaces() {
        return layoutRef.current.workspaces;
      },
      get currentWorkspaceId() {
        return layoutRef.current.currentWorkspaceId;
      },
      ...commands,
    }),
    [commands],
  );
  const api = useMemo<DesktopAPI>(
    () => ({
      windows: layout.windows,
      activeWindowId: layout.activeWindowId,
      workspaces: layout.workspaces,
      currentWorkspaceId: layout.currentWorkspaceId,
      ...commands,
    }),
    [
      layout.windows,
      layout.activeWindowId,
      layout.workspaces,
      layout.currentWorkspaceId,
      commands,
    ],
  );
  apiRef.current = api;
  useEffect(() => {
    propsRef.current.onReady?.(readyApi);
  }, [readyApi]);
  const resetLayout = async () => {
    const result = await dialog({
      title: 'Reset desktop layout?',
      message:
        'The saved layout is unavailable. Reset windows, Dock, desktop icons and workspaces, including shortcuts? Your files and preferences will be kept.',
      buttons: [
        { label: 'Cancel', value: 'cancel', cancel: true },
        { label: 'Reset Layout', value: 'reset', default: true },
      ],
    });
    if (result?.button === 'reset') {
      setLayout(
        initialDesktopLayout({ ...propsRef.current, initialLayout: undefined }),
      );
      setPersistenceBlocked(false);
    }
  };
  return {
    layout,
    icons,
    setLayout,
    overview,
    setOverview,
    menu,
    dismissMenu,
    dialogRequest,
    resolveDialog,
    api,
    activateWindow,
    focusDesktop,
    persistenceBlocked,
    resetLayout,
  };
}
