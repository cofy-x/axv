import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { WindowCommands } from '../../../shared/desktop/window-commands';

export function useCodexManagerCommands({
  commands,
  windowId,
  visible,
  interactive,
  activeWindowId,
  canCreateSession,
  canChooseFolder,
  onCreate,
  onToggleFolder,
  onRefresh,
}: {
  commands: WindowCommands;
  windowId: string;
  visible: boolean;
  interactive: boolean;
  activeWindowId: string | null;
  canCreateSession: boolean;
  canChooseFolder: boolean;
  onCreate: () => Promise<void>;
  onToggleFolder: () => void;
  onRefresh: () => Promise<void>;
}) {
  const [menuAction, setMenuAction] = useState<'create' | 'folder' | null>(
    null,
  );
  const menuActions = useRef({
    create: onCreate,
    folder: onToggleFolder,
    refresh: onRefresh,
  });
  useLayoutEffect(() => {
    menuActions.current = {
      create: onCreate,
      folder: onToggleFolder,
      refresh: onRefresh,
    };
  });
  useEffect(() => {
    if (!menuAction || (visible && activeWindowId === windowId && !interactive))
      return;
    setMenuAction(null);
    // Run after the menu closes so its focus suspension cannot cancel this intent.
    if (menuAction === 'create') void menuActions.current.create();
    else menuActions.current.folder();
  }, [menuAction, visible, interactive, activeWindowId, windowId]);
  useEffect(() => {
    const unregister = [
      commands.register(
        windowId,
        'codex:new-session',
        async () => {
          setMenuAction('create');
          return true;
        },
        canCreateSession,
      ),
      commands.register(
        windowId,
        'codex:new-in-folder',
        async () => {
          setMenuAction('folder');
          return true;
        },
        canChooseFolder,
      ),
      commands.register(windowId, 'codex:refresh', async () => {
        await menuActions.current.refresh();
        return true;
      }),
    ];
    return () => {
      for (const cleanup of unregister) cleanup();
    };
  }, [commands, windowId, canCreateSession, canChooseFolder]);
}
