import { useEffect } from 'react';
import type { WindowCommands } from '../../../shared/desktop/window-commands';
import type { CodexSessionRecord } from '../../../shared/domains/codex/api';

interface CodexTerminalCommandBindings {
  commands: WindowCommands;
  windowId: string;
  phase: string;
  session?: CodexSessionRecord;
  hasSelection: boolean;
  canReconnect: boolean;
  canContinue: boolean;
  activeRun?: string | null;
  changingMetadata: boolean;
  live: boolean;
  ending: boolean;
  copy: () => Promise<boolean>;
  paste: () => Promise<boolean>;
  pasteText: () => Promise<boolean>;
  clear: () => Promise<boolean>;
  interrupt: () => Promise<boolean>;
  reconnect: () => Promise<boolean>;
  continueSession: () => Promise<boolean>;
  openRunning: () => Promise<boolean>;
  details: () => Promise<boolean>;
  projectFiles: () => Promise<boolean>;
  rename: () => Promise<boolean>;
  archive: () => Promise<boolean>;
  projectTerminal: () => Promise<boolean>;
  end: () => Promise<boolean>;
}

export function useCodexTerminalCommands({
  commands,
  windowId,
  phase,
  session,
  hasSelection,
  canReconnect,
  canContinue,
  activeRun,
  changingMetadata,
  live,
  ending,
  copy,
  paste,
  pasteText,
  clear,
  interrupt,
  reconnect,
  continueSession,
  openRunning,
  details,
  projectFiles,
  rename,
  archive,
  projectTerminal,
  end,
}: CodexTerminalCommandBindings) {
  useEffect(() => {
    const connected = phase === 'connected';
    const unregister = [
      commands.register(windowId, 'codex:copy', copy, hasSelection),
      commands.register(windowId, 'codex:paste', paste, connected),
      commands.register(windowId, 'codex:paste-text', pasteText, connected),
      commands.register(windowId, 'codex:clear', clear),
      commands.register(windowId, 'codex:interrupt', interrupt, connected),
      commands.register(windowId, 'codex:reconnect', reconnect, canReconnect),
      commands.register(
        windowId,
        'codex:continue',
        continueSession,
        canContinue,
      ),
      commands.register(
        windowId,
        'codex:open-running',
        openRunning,
        !!activeRun,
      ),
      commands.register(windowId, 'codex:details', details, !!session),
      commands.register(
        windowId,
        'codex:project-files',
        projectFiles,
        !!session,
      ),
      commands.register(
        windowId,
        'codex:rename',
        rename,
        !!session && !changingMetadata,
      ),
      commands.register(
        windowId,
        'codex:archive',
        archive,
        !!session && !session.archivedAt && !changingMetadata,
      ),
      commands.register(
        windowId,
        'codex:unarchive',
        archive,
        !!session?.archivedAt && !changingMetadata,
      ),
      commands.register(windowId, 'codex:terminal', projectTerminal, !!session),
      commands.register(windowId, 'codex:end', end, live && !ending),
    ];
    return () => {
      for (const cleanup of unregister) cleanup();
    };
  }, [
    commands,
    windowId,
    copy,
    paste,
    pasteText,
    clear,
    interrupt,
    reconnect,
    continueSession,
    openRunning,
    canContinue,
    activeRun,
    details,
    rename,
    archive,
    projectTerminal,
    projectFiles,
    changingMetadata,
    end,
    hasSelection,
    phase,
    session,
    canReconnect,
    live,
    ending,
  ]);
}
