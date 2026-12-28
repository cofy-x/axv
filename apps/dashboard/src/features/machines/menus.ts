import type {
  DesktopAPI,
  DesktopWindow,
  MenuGroup,
  MenuItem,
} from '@cofy-x/axv-nextstep';
import {
  bindWindowCommandMenu,
  type WindowCommand,
  type WindowCommands,
} from '../../shared/desktop/window-commands';
import type { VMAction } from '../../shared/domains/machines/lifecycle';

export type MachineMenuAction = VMAction | 'terminal' | 'inspect';

/** A stale menu cannot dispatch its selected-machine command to a new target. */
export function machineMenuCommand(
  action: MachineMenuAction,
  hostId: string,
  machineId: string,
): WindowCommand {
  return `machines:${action}:${JSON.stringify([hostId, machineId])}`;
}

export function createMachinesMenu(
  commands: WindowCommands,
  window: DesktopWindow,
  desktop: DesktopAPI,
): MenuGroup[] {
  const hostId = String(window.viewState.machineHostId || '');
  const machineId = String(window.viewState.machineId || '');
  const command = bindWindowCommandMenu(commands, window.id, {
    includeId: true,
  });
  const environment =
    !commands.canExecute(window.id, 'machines:view:machines') ||
    window.viewState.vmEnvironment === true;
  const hostReady = commands.canExecute(window.id, 'machines:view:machines');
  const describe = (item: MenuItem, reason: string): MenuItem =>
    item.disabled ? { ...item, title: reason } : item;
  const selectedReason = !hostReady
    ? 'Set up VM Host first'
    : !machineId
      ? 'Select a VM first'
      : undefined;
  const selected = (label: string, action: MachineMenuAction) => {
    const item = command(label, machineMenuCommand(action, hostId, machineId));
    return selectedReason ? describe(item, selectedReason) : item;
  };
  return [
    {
      id: 'machines',
      label: 'Machines',
      items: [
        describe(command('New VM', 'machines:new'), 'Set up VM Host first'),
        command('Refresh', 'machines:refresh'),
      ],
    },
    {
      id: 'machine',
      label: 'Selected VM',
      items: [
        selected('Inspect', 'inspect'),
        selected('Open Terminal', 'terminal'),
        { separator: true },
        selected('Start', 'start'),
        selected('Stop', 'stop'),
        selected('Restart', 'restart'),
        selected('Force Stop', 'force-stop'),
        { separator: true },
        selected('Delete', 'delete'),
      ],
    },
    {
      id: 'view',
      label: 'View',
      items: [
        ...(
          [
            ['VMs', 'machines'],
            ['Volumes', 'volumes'],
            ['Images', 'images'],
            ['Activity', 'operations'],
          ] as const
        ).map(([label, tab]) => ({
          ...describe(
            command(label, `machines:view:${tab}`),
            'Set up VM Host first',
          ),
          checked:
            !environment && (window.viewState.vmTab || 'machines') === tab,
        })),
        { separator: true },
        {
          label: 'VM Host',
          checked: environment,
          action: () =>
            desktop.updateWindowState(window.id, {
              vmEnvironment: true,
            }),
        },
      ],
    },
  ];
}

export function guestTerminalSessionMenu(
  commands: WindowCommands,
  windowId: string,
  { compact = false }: { compact?: boolean } = {},
): MenuItem[] {
  const command = bindWindowCommandMenu(commands, windowId);
  return [
    command('Clear', 'terminal:clear'),
    command('Details', 'terminal:details'),
    command('Paste text', 'terminal:paste-text'),
    ...(compact ? [] : [command('Reconnect', 'guest-terminal:reconnect')]),
    { separator: true },
    command('End Session', 'guest-terminal:end'),
  ];
}
