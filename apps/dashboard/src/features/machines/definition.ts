import type { AppDefinition, MenuItem } from '@cofy-x/axv-nextstep';
import type {
  WindowCommand,
  WindowCommands,
} from '../../shared/desktop/window-commands';
import { deferWindow } from '../../shared/desktop/defer-window';
import { createMachinesMenu } from './menus';

const Machines = deferWindow(() =>
  import('./Machines').then((module) => module.Machines),
);
const CreateMachine = deferWindow(() =>
  import('./creation/CreateMachine').then((module) => module.CreateMachine),
);
const MachineInspector = deferWindow(() =>
  import('./inspector/MachineInspector').then(
    (module) => module.MachineInspector,
  ),
);
const GuestTerminalApp = deferWindow(() =>
  import('./terminal/GuestTerminalApp').then(
    (module) => module.GuestTerminalApp,
  ),
);

export function createMachinesApp(commands: WindowCommands): AppDefinition {
  return {
    id: 'machines',
    title: 'Virtual Machines',
    icon: 'virtual-machines',
    component: Machines,
    windowKey: () => 'main',
    defaultSize: { width: 800, height: 620 },
    minSize: { width: 320, height: 300 },
    menu: (window, desktop) => createMachinesMenu(commands, window, desktop),
  };
}

export const createMachineApp: AppDefinition = {
  id: 'machine-create',
  title: 'New VM',
  icon: 'new-virtual-machine',
  component: CreateMachine,
  launchable: false,
  windowKey: () => 'main',
  defaultSize: { width: 470, height: 400 },
  minSize: { width: 320, height: 350 },
};

export const machineInspectorApp: AppDefinition = {
  id: 'machine-inspector',
  title: 'VM Inspector',
  icon: 'virtual-machine-inspector',
  component: MachineInspector,
  launchable: false,
  kind: 'panel',
  windowKey: (params) =>
    params.hostId
      ? JSON.stringify([params.hostId, params.machineId])
      : params.machineId || 'main',
  defaultSize: { width: 420, height: 620 },
  minSize: { width: 300, height: 300 },
};

export function guestTerminalSessionMenu(
  commands: WindowCommands,
  windowId: string,
  { compact = false }: { compact?: boolean } = {},
): MenuItem[] {
  const command = (label: string, id: WindowCommand): MenuItem => ({
    label,
    disabled: !commands.canExecute(windowId, id),
    action: () => {
      void commands.execute(windowId, id);
    },
  });
  return [
    command('Clear', 'terminal:clear'),
    command('Details', 'terminal:details'),
    command('Paste text', 'terminal:paste-text'),
    ...(compact ? [] : [command('Reconnect', 'guest-terminal:reconnect')]),
    { separator: true },
    command('End Session', 'guest-terminal:end'),
  ];
}

export function createGuestTerminalApp(
  commands: WindowCommands,
): AppDefinition {
  return {
    id: 'guest-terminal',
    title: 'Guest Terminal',
    icon: 'guest-terminal',
    component: GuestTerminalApp,
    launchable: false,
    windowKey: (params) =>
      params.hostId
        ? JSON.stringify([params.hostId, params.machineId, params.terminalId])
        : `${params.machineId}:${params.terminalId}`,
    defaultSize: { width: 740, height: 470 },
    minSize: { width: 320, height: 300 },
    menu: (window, desktop) => {
      const command = (label: string, id: WindowCommand): MenuItem => ({
        label,
        disabled: !commands.canExecute(window.id, id),
        action: () => {
          void commands.execute(window.id, id);
        },
      });
      return [
        {
          id: 'file',
          label: 'File',
          items: [
            {
              label: 'Close Window',
              action: () => {
                void desktop.closeWindow(window.id);
              },
            },
          ],
        },
        {
          id: 'edit',
          label: 'Edit',
          items: [
            command('Copy', 'terminal:copy'),
            command('Paste', 'terminal:paste'),
            command('Paste text', 'terminal:paste-text'),
            command('Clear', 'terminal:clear'),
            command('Interrupt', 'terminal:interrupt'),
          ],
        },
        {
          id: 'session',
          label: 'Session',
          items: guestTerminalSessionMenu(commands, window.id),
        },
      ];
    },
  };
}
