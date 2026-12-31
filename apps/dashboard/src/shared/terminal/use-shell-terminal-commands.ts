import { useEffect } from 'react';
import type { MenuItem } from '@cofy-x/axv-nextstep';
import {
  bindWindowCommandMenu,
  type WindowCommand,
  type WindowCommands,
} from '../desktop/window-commands';
import {
  DEFAULT_TERMINAL_FONT_SIZE,
  MAX_TERMINAL_FONT_SIZE,
  MIN_TERMINAL_FONT_SIZE,
} from './terminal-font';
import type { TerminalPhase } from './terminal-state';

export function terminalViewMenu(
  commands: WindowCommands,
  windowId: string,
): MenuItem[] {
  const command = bindWindowCommandMenu(commands, windowId);
  return [
    { ...command('Zoom In', 'terminal:zoom-in'), shortcut: '⌘+' },
    { ...command('Zoom Out', 'terminal:zoom-out'), shortcut: '⌘-' },
    { ...command('Actual Size', 'terminal:zoom-reset'), shortcut: '⌘0' },
  ];
}

export function shellTerminalContextMenu(
  commands: WindowCommands,
  windowId: string,
  {
    live,
    restartLabel,
    restartCommand,
  }: {
    live: boolean;
    restartLabel: string;
    restartCommand: WindowCommand;
  },
): MenuItem[] {
  const command = bindWindowCommandMenu(commands, windowId);
  return [
    command('Copy', 'terminal:copy'),
    command('Paste', 'terminal:paste'),
    command('Paste text', 'terminal:paste-text'),
    { separator: true },
    command('Clear', 'terminal:clear'),
    live
      ? command('Interrupt', 'terminal:interrupt')
      : command(restartLabel, restartCommand),
    { separator: true },
    ...terminalViewMenu(commands, windowId),
    { separator: true },
    command('Details', 'terminal:details'),
  ];
}

export interface UseShellTerminalCommandsOptions {
  commands: WindowCommands;
  windowId: string;
  phase: TerminalPhase;
  hasSelection: boolean;
  fontSize: number;
  copySelection: () => Promise<boolean>;
  pasteClipboard: () => Promise<boolean>;
  pasteText: () => Promise<boolean>;
  clear: () => Promise<boolean>;
  details: () => Promise<boolean>;
  interrupt: () => Promise<boolean>;
  zoomIn: () => Promise<boolean>;
  zoomOut: () => Promise<boolean>;
  resetZoom: () => Promise<boolean>;
}

export function useShellTerminalCommands({
  commands,
  windowId,
  phase,
  hasSelection,
  fontSize,
  copySelection,
  pasteClipboard,
  pasteText,
  clear,
  details,
  interrupt,
  zoomIn,
  zoomOut,
  resetZoom,
}: UseShellTerminalCommandsOptions) {
  useEffect(() => {
    const connected = phase === 'connected';
    const unregister = [
      commands.register(windowId, 'terminal:copy', copySelection, hasSelection),
      commands.register(windowId, 'terminal:paste', pasteClipboard, connected),
      commands.register(windowId, 'terminal:paste-text', pasteText, connected),
      commands.register(windowId, 'terminal:clear', clear),
      commands.register(windowId, 'terminal:details', details),
      commands.register(windowId, 'terminal:interrupt', interrupt, connected),
      commands.register(
        windowId,
        'terminal:zoom-in',
        zoomIn,
        fontSize < MAX_TERMINAL_FONT_SIZE,
      ),
      commands.register(
        windowId,
        'terminal:zoom-out',
        zoomOut,
        fontSize > MIN_TERMINAL_FONT_SIZE,
      ),
      commands.register(
        windowId,
        'terminal:zoom-reset',
        resetZoom,
        fontSize !== DEFAULT_TERMINAL_FONT_SIZE,
      ),
    ];
    return () => {
      for (const cleanup of unregister) cleanup();
    };
  }, [
    commands,
    windowId,
    phase,
    hasSelection,
    fontSize,
    copySelection,
    pasteClipboard,
    pasteText,
    clear,
    details,
    interrupt,
    zoomIn,
    zoomOut,
    resetZoom,
  ]);
}
