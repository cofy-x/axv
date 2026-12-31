import type { MenuItem } from '@cofy-x/axv-nextstep';
import {
  bindWindowCommandMenu,
  type WindowCommands,
} from '../../shared/desktop/window-commands';

export function terminalSessionMenu(
  commands: WindowCommands,
  windowId: string,
  { compact = false, includeInterrupt = false } = {},
): MenuItem[] {
  const command = bindWindowCommandMenu(commands, windowId);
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
  else if (includeInterrupt)
    items.push({ separator: true }, command('Interrupt', 'terminal:interrupt'));
  return items;
}
