import { useEffect } from 'react';
import type { DesktopAPI } from '@cofy-x/axv-nextstep';
import { useWindowCommands } from '../../shared/desktop/WindowCommandsContext';
import type { Machine } from '../../shared/domains/machines/api';
import type { VMAction } from '../../shared/domains/machines/lifecycle';
import { machineMenuCommand } from './menus';

interface UseMachineWindowCommandsOptions {
  windowId: string;
  updateWindowState: DesktopAPI['updateWindowState'];
  canCreate: boolean;
  busy: boolean;
  configured: boolean;
  selected?: Machine;
  terminalReason?: string;
  actionReason: (action: VMAction) => string | undefined;
  newVM: () => void;
  refreshData: () => void;
  lifecycle: (action: VMAction) => Promise<void>;
  inspect: () => void;
  terminal: () => Promise<void>;
}

export function useMachineWindowCommands({
  windowId,
  updateWindowState,
  canCreate,
  busy,
  configured,
  selected,
  terminalReason,
  actionReason,
  newVM,
  refreshData,
  lifecycle,
  inspect,
  terminal,
}: UseMachineWindowCommandsOptions) {
  const commands = useWindowCommands();

  useEffect(() => {
    const unregister = [
      commands.register(
        windowId,
        'machines:new',
        async () => {
          newVM();
          return true;
        },
        canCreate && !busy,
      ),
      commands.register(windowId, 'machines:refresh', async () => {
        refreshData();
        return true;
      }),
    ];
    for (const view of [
      'machines',
      'volumes',
      'images',
      'operations',
    ] as const) {
      unregister.push(
        commands.register(
          windowId,
          `machines:view:${view}`,
          async () => {
            updateWindowState(windowId, { vmTab: view, vmEnvironment: false });
            return true;
          },
          configured,
        ),
      );
    }
    if (selected) {
      for (const action of [
        'start',
        'stop',
        'restart',
        'force-stop',
        'delete',
      ] as const) {
        unregister.push(
          commands.register(
            windowId,
            machineMenuCommand(action, selected.hostId, selected.id),
            async () => {
              await lifecycle(action);
              return true;
            },
            !actionReason(action),
          ),
        );
      }
      unregister.push(
        commands.register(
          windowId,
          machineMenuCommand('inspect', selected.hostId, selected.id),
          async () => {
            inspect();
            return true;
          },
        ),
        commands.register(
          windowId,
          machineMenuCommand('terminal', selected.hostId, selected.id),
          async () => {
            await terminal();
            return true;
          },
          !terminalReason,
        ),
      );
    }
    return () => {
      for (const cleanup of unregister) cleanup();
    };
  }, [
    commands,
    windowId,
    canCreate,
    newVM,
    busy,
    refreshData,
    selected,
    lifecycle,
    actionReason,
    inspect,
    terminal,
    terminalReason,
    configured,
    updateWindowState,
  ]);
}
