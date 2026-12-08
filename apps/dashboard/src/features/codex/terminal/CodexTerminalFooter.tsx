import { Button, IconButton, StatusBar } from '@cofy-x/axv-nextstep';
import type { CodexConnectionState } from '../session';

export function terminalConnectionLabel(phase: CodexConnectionState['phase']) {
  return phase === 'connected'
    ? 'Terminal connected'
    : phase === 'connecting'
      ? 'Connecting…'
      : phase === 'reconnecting'
        ? 'Reconnecting…'
        : phase === 'ended'
          ? 'Session ended'
          : phase === 'stopping'
            ? 'Stopping session'
            : 'Disconnected';
}

interface CodexTerminalFooterProps {
  phase: CodexConnectionState['phase'];
  rows: number;
  composerOpen: boolean;
  onToggleComposer: () => void;
  onScroll: (lines: number) => void;
}

export function CodexTerminalFooter({
  phase,
  rows,
  composerOpen,
  onToggleComposer,
  onScroll,
}: CodexTerminalFooterProps) {
  const disconnected = phase !== 'connected';
  return (
    <div className="app-toolbar bottom-toolbar codex-terminal-footer">
      <div
        className="codex-scroll-controls"
        role="group"
        aria-label="Codex scrollback"
      >
        <IconButton
          icon="page-up"
          label="Page Up"
          disabled={disconnected}
          onClick={() => onScroll(rows - 1)}
        />
        <IconButton
          icon="page-down"
          label="Page Down"
          disabled={disconnected}
          onClick={() => onScroll(1 - rows)}
        />
        <Button disabled={disconnected} onClick={() => onScroll(0)}>
          Live
        </Button>
        <Button
          disabled={disconnected}
          aria-pressed={composerOpen}
          data-testid="codex-compose-toggle"
          onClick={onToggleComposer}
        >
          Compose
        </Button>
      </div>
      <StatusBar className="codex-connection-status">
        <span data-testid="codex-status" data-state={phase}>
          {terminalConnectionLabel(phase)}
        </span>
      </StatusBar>
    </div>
  );
}
