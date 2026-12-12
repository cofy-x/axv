import type { MenuItem } from '@cofy-x/axv-nextstep';
import type {
  WindowCommand,
  WindowCommands,
} from '../../shared/desktop/window-commands';

export function terminalSessionMenu(
  commands: WindowCommands,
  windowId: string,
  { compact = false } = {},
): MenuItem[] {
  const command = (label: string, id: WindowCommand): MenuItem => ({
    label,
    disabled: !commands.canExecute(windowId, id),
    action: () => {
      void commands.execute(windowId, id);
    },
  });
  const items = [
    command('Clear', 'terminal:clear'),
    command('Details', 'terminal:details'),
    command('Paste text', 'terminal:paste-text'),
  ];
  if (!compact)
    items.push(
      { separator: true },
      command('Interrupt', 'terminal:interrupt'),
      command('New Session', 'terminal:new-session'),
    );
  return items;
}
