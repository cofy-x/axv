import type { AppDefinition } from '@cofy-x/axv-nextstep';
import {
  bindWindowCommandMenu,
  type WindowCommands,
} from '../../shared/desktop/window-commands';
import { openTerminalWindow } from '../../shared/desktop/app-launchers';
import { terminalViewMenu } from '../../shared/terminal/use-shell-terminal-commands';
import { terminalSessionMenu } from './menus';
import { TerminalWindow } from './TerminalWindow';

export function createTerminalApp(commands: WindowCommands): AppDefinition {
  return {
    id: 'terminal',
    title: 'Terminal',
    icon: 'terminal',
    component: TerminalWindow,
    launch: (desktop) => {
      openTerminalWindow(desktop);
    },
    windowKey: (params) => params.sessionId || 'main',
    defaultSize: { width: 700, height: 460 },
    minSize: { width: 360, height: 280 },
    menu: (window, desktop) => {
      const command = bindWindowCommandMenu(commands, window.id);
      return [
        {
          id: 'file',
          label: 'File',
          items: [
            {
              label: 'New Terminal Window',
              action: () => {
                openTerminalWindow(desktop);
              },
            },
            {
              label: 'Close Window',
              shortcut: '⌘W',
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
          ],
        },
        {
          id: 'view',
          label: 'View',
          items: terminalViewMenu(commands, window.id),
        },
        {
          id: 'session',
          label: 'Session',
          items: terminalSessionMenu(commands, window.id),
        },
      ];
    },
  };
}
