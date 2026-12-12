import type { MenuItem } from '@cofy-x/axv-nextstep';
import {
  bindWindowCommandMenu,
  type WindowCommands,
} from '../../shared/desktop/window-commands';

export function codexEditMenu(
  commands: WindowCommands,
  windowId: string,
): MenuItem[] {
  const command = bindWindowCommandMenu(commands, windowId, {
    includeId: true,
  });
  return [
    command('Copy', 'codex:copy'),
    command('Paste', 'codex:paste'),
    command('Paste text', 'codex:paste-text'),
    command('Clear', 'codex:clear'),
  ];
}

export function codexSessionMenu(
  commands: WindowCommands,
  windowId: string,
): MenuItem[] {
  const archived = commands.canExecute(windowId, 'codex:unarchive');
  const command = bindWindowCommandMenu(commands, windowId, {
    includeId: true,
  });
  return [
    ...(commands.canExecute(windowId, 'codex:open-running')
      ? [command('Open Running Session', 'codex:open-running')]
      : [command('Continue', 'codex:continue')]),
    { separator: true },
    command('Rename', 'codex:rename'),
    command(
      archived ? 'Unarchive' : 'Archive',
      archived ? 'codex:unarchive' : 'codex:archive',
    ),
    command('Host Terminal', 'codex:terminal'),
    { separator: true },
    command('Details', 'codex:details'),
    command('Clear', 'codex:clear'),
    command('Interrupt', 'codex:interrupt'),
    command('Reconnect', 'codex:reconnect'),
    { separator: true },
    command('End Session', 'codex:end'),
  ];
}

export function codexMoreMenu(
  commands: WindowCommands,
  windowId: string,
  actions: {
    projectFiles: () => void;
    projectFilesAvailable: boolean;
  },
): MenuItem[] {
  const sessionItems = codexSessionMenu(commands, windowId);
  const management = sessionItems.filter((item) =>
    [
      'codex:rename',
      'codex:archive',
      'codex:unarchive',
      'codex:terminal',
      'codex:details',
    ].includes(item.id || ''),
  );
  return [
    ...codexEditMenu(commands, windowId),
    { separator: true },
    {
      label: 'Project Files',
      disabled: !actions.projectFilesAvailable,
      action: actions.projectFiles,
    },
    { separator: true },
    ...management,
    { separator: true },
    ...sessionItems.filter((item) => item.id === 'codex:end'),
  ];
}
