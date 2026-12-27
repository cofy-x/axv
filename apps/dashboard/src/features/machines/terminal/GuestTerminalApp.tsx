import '../machines.css';
import { VMProjectSwitch } from '../../../shared/desktop/VMProjectSwitch';
import {
  openFolderFiles,
  openFolderCodex,
  useVMFolderWindow,
} from '../../../shared/desktop/vm-project-navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, IconButton, PixelIcon, StatusBar } from '@cofy-x/axv-nextstep';
import type { AppWindowProps } from '@cofy-x/axv-nextstep';
import { useWindowCommands } from '../../../shared/desktop/WindowCommandsContext';
import { MobileTerminalKeybar } from '../../../shared/terminal/MobileTerminalKeybar';
import { useShellTerminalSession } from '../../../shared/terminal/use-shell-terminal-session';
import type { CreateShellSessionContext } from '../../../shared/terminal/use-shell-terminal-session';
import { GuestTerminalSession } from './guest-terminal-session';
import { machinesApi } from '../../../shared/domains/machines/api';
import { guestTerminalSessionMenu } from '../menus';
import { guestTerminalLabel } from '../../../shared/domains/machines/open-terminal';

export function GuestTerminalApp({
  window,
  desktop,
  interactive = true,
}: AppWindowProps) {
  const { setTitle } = desktop;
  const title = useRef(window.title);
  title.current = window.title;
  const machineId = window.params.machineId || '';
  const hostId = window.params.hostId || '';
  const terminalId = window.params.terminalId || '';
  const bootId = window.params.bootId || '';
  const commands = useWindowCommands();
  const createSession = useCallback(
    ({ term, onState, onInputRejected }: CreateShellSessionContext) =>
      new GuestTerminalSession({
        hostId,
        machineId,
        terminalId,
        bootId,
        reset: () =>
          new Promise<void>((resolve) =>
            term.write('', () => {
              term.reset();
              resolve();
            }),
          ),
        write: (data, done) => term.write(data, done),
        onIdentity: (info) => {
          const separator = title.current.lastIndexOf(' — Terminal');
          if (separator < 0) return;
          const next = `${title.current.slice(0, separator)} — ${guestTerminalLabel(info)}`;
          if (next !== title.current) setTitle(window.id, next);
        },
        onState,
        onInputRejected,
      }),
    [hostId, machineId, terminalId, bootId, setTitle, window.id],
  );
  const {
    screen,
    terminal,
    session,
    state,
    setState,
    size,
    hasSelection,
    feedback,
    setFeedback,
    ctrlActive,
    setCtrlActive,
    live,
    pasteClipboard,
    pasteText,
    invalidatePaste,
    copySelection,
    restartSession: reconnect,
    clear,
    interrupt,
    sendKeybarSequence,
  } = useShellTerminalSession({
    window,
    desktop,
    interactive,
    inputLabel: 'Guest terminal input',
    createSession,
  });

  const { projectPath, machineName, volumeId } = window.params;
  const folder =
    projectPath && hostId && machineId
      ? { hostId, machineId, machineName, projectPath, volumeId, bootId }
      : undefined;
  useVMFolderWindow(
    desktop,
    window.id,
    state.phase === 'connected' ? folder : undefined,
  );
  const [opening, setOpening] = useState(false);
  const switchTo = async (app: 'files' | 'codex') => {
    if (!folder || opening) return;
    setOpening(true);
    setFeedback('');
    try {
      if (app === 'files') await openFolderFiles(desktop, folder);
      else await openFolderCodex(desktop, folder);
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : String(error));
    } finally {
      setOpening(false);
    }
  };

  const details = useCallback(async () => {
    await desktop.dialog({
      title: 'Guest Terminal Details',
      message: (
        <div className="terminal-details">
          <dl className="info-list">
            <dt>Execution target</dt>
            <dd>{window.title}</dd>
            <dt>Initial directory</dt>
            <dd>{projectPath || 'VM project volume'}</dd>
            <dt>VM</dt>
            <dd>
              <code>{machineId || 'Unavailable'}</code>
            </dd>
            <dt>Host</dt>
            <dd>
              <code>{hostId || 'Unavailable'}</code>
            </dd>
            <dt>Guest boot</dt>
            <dd>
              <code>{bootId || 'Unavailable'}</code>
            </dd>
            <dt>Terminal</dt>
            <dd>
              <code>{terminalId || 'Unavailable'}</code>
            </dd>
            <dt>Shell</dt>
            <dd>
              <code>{state.shell || 'Unavailable'}</code>
            </dd>
          </dl>
          <p>
            Close to detach and reconnect later. End Session or stopping the VM
            stops the shell and its jobs.
          </p>
        </div>
      ),
      buttons: [
        { label: 'Close', value: 'close', default: true, cancel: true },
      ],
    });
    return true;
  }, [
    desktop,
    window.title,
    projectPath,
    machineId,
    hostId,
    bootId,
    terminalId,
    state.shell,
  ]);

  const endSession = useCallback(async () => {
    const answer = await desktop.dialog({
      title: 'End guest terminal?',
      message: `End “${window.title}” and its jobs? Closing the window only detaches it.`,
      buttons: [
        { label: 'Cancel', value: 'cancel', default: true, cancel: true },
        { label: 'End Session', value: 'end' },
      ],
    });
    if (answer?.button !== 'end') return false;
    try {
      await machinesApi.endTerminal(machineId, terminalId, hostId);
      invalidatePaste();
      session.current?.dispose();
      setState({ phase: 'ended', message: 'Guest terminal ended.' });
      if (terminal.current) terminal.current.options.disableStdin = true;
      return true;
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : String(error));
      return false;
    }
  }, [
    desktop,
    window.title,
    machineId,
    terminalId,
    hostId,
    invalidatePaste,
    session,
    setState,
    terminal,
    setFeedback,
  ]);

  useEffect(() => {
    const unregister = [
      commands.register(
        window.id,
        'terminal:copy',
        copySelection,
        hasSelection,
      ),
      commands.register(
        window.id,
        'terminal:paste',
        pasteClipboard,
        state.phase === 'connected',
      ),
      commands.register(
        window.id,
        'terminal:paste-text',
        pasteText,
        state.phase === 'connected',
      ),
      commands.register(window.id, 'terminal:clear', clear),
      commands.register(window.id, 'terminal:details', details),
      commands.register(
        window.id,
        'terminal:interrupt',
        interrupt,
        state.phase === 'connected',
      ),
      commands.register(
        window.id,
        'guest-terminal:reconnect',
        reconnect,
        !live,
      ),
      commands.register(
        window.id,
        'guest-terminal:end',
        endSession,
        !!hostId && state.phase !== 'ended',
      ),
    ];
    return () => {
      for (const cleanup of unregister) cleanup();
    };
  }, [
    commands,
    window.id,
    reconnect,
    copySelection,
    pasteClipboard,
    pasteText,
    clear,
    details,
    interrupt,
    endSession,
    live,
    hostId,
    hasSelection,
    state.phase,
  ]);

  return (
    <div
      className="terminal-app"
      data-state={state.phase}
      data-session-id={window.id}
    >
      <div className="app-toolbar terminal-toolbar shell-toolbar">
        {folder ? (
          <VMProjectSwitch
            current="terminal"
            files={opening ? undefined : () => void switchTo('files')}
            codex={opening || !live ? undefined : () => void switchTo('codex')}
          />
        ) : (
          <PixelIcon name="guest-terminal" size={16} />
        )}
        <span
          className="toolbar-caption"
          title={projectPath ? 'Initial directory · ' + projectPath : undefined}
        >
          {projectPath ? <code>{projectPath}</code> : 'Guest shell'}
        </span>
        {!live && <Button onClick={() => void reconnect()}>Reconnect</Button>}
        <IconButton
          icon="copy"
          label="Copy"
          disabled={!hasSelection}
          onClick={() => void copySelection()}
        />
        {live && (
          <>
            <IconButton
              icon="paste"
              label="Paste"
              disabled={state.phase !== 'connected'}
              onClick={() => void pasteClipboard()}
            />
            <Button
              disabled={state.phase !== 'connected'}
              onClick={() => void interrupt()}
            >
              Interrupt
            </Button>
          </>
        )}
        <IconButton
          icon="more"
          label="More guest terminal actions"
          aria-haspopup="menu"
          onClick={(event) => {
            event.currentTarget.focus({ preventScroll: true });
            const rect = event.currentTarget.getBoundingClientRect();
            desktop.contextMenu(
              guestTerminalSessionMenu(commands, window.id, { compact: true }),
              { x: rect.left, y: rect.bottom },
              { title: 'Session', ownerWindowId: window.id },
            );
          }}
        />
      </div>
      {(state.message || feedback) && (
        <div
          className="terminal-message"
          role={state.phase === 'ended' && !feedback ? 'status' : 'alert'}
        >
          <div className="terminal-message-body">
            {state.message && <div>{state.message}</div>}
            {feedback && feedback !== state.message && <div>{feedback}</div>}
          </div>
          {feedback && (
            <Button
              className="terminal-message-dismiss"
              aria-label="Dismiss notice"
              title="Dismiss notice"
              onClick={() => setFeedback('')}
            >
              ×
            </Button>
          )}
        </div>
      )}
      <div className="terminal-screen" data-testid="terminal-screen">
        <div className="terminal-emulator" ref={screen} />
      </div>
      <MobileTerminalKeybar
        disabled={state.phase !== 'connected'}
        ctrlActive={ctrlActive}
        onToggleCtrl={() => setCtrlActive((current) => !current)}
        onSend={sendKeybarSequence}
        onPaste={() => void pasteClipboard()}
      />
      <StatusBar>
        <span data-testid="terminal-status" data-state={state.phase}>
          {state.phase === 'connecting'
            ? 'Attaching to guest shell…'
            : state.phase === 'connected'
              ? 'Connected'
              : state.phase === 'ended'
                ? 'Session ended'
                : state.phase === 'unsupported'
                  ? 'Unavailable'
                  : 'Disconnected'}
        </span>
        <span>
          {size.cols} × {size.rows}
        </span>
      </StatusBar>
    </div>
  );
}
