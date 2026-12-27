import { useCallback, useEffect } from 'react';
import { Button, IconButton, PixelIcon, StatusBar } from '@cofy-x/axv-nextstep';
import type { AppWindowProps } from '@cofy-x/axv-nextstep';
import { useWindowCommands } from '../../shared/desktop/WindowCommandsContext';
import { confirmDialog } from '../../shared/desktop/dialogs';
import { MobileTerminalKeybar } from '../../shared/terminal/MobileTerminalKeybar';
import { useShellTerminalSession } from '../../shared/terminal/use-shell-terminal-session';
import type { CreateShellSessionContext } from '../../shared/terminal/use-shell-terminal-session';
import { TerminalSession } from './terminal-session';
import type { TerminalInfo } from './terminal-session';
import { terminalSessionMenu } from './menus';

export function TerminalApp({
  window,
  desktop,
  interactive = true,
  getInfo,
}: AppWindowProps & {
  getInfo: (signal: AbortSignal) => Promise<TerminalInfo>;
}) {
  const projectPath = window.params.projectPath;
  const commands = useWindowCommands();
  const createSession = useCallback(
    ({ term, onState, onInputRejected }: CreateShellSessionContext) =>
      new TerminalSession({
        baseURL: globalThis.location.href,
        projectPath,
        getInfo,
        createSocket: (url) => new WebSocket(url),
        write: (data, done) => term.write(data, done),
        onState,
        onInputRejected,
      }),
    [projectPath, getInfo],
  );
  const {
    screen,
    session,
    state,
    size,
    hasSelection,
    feedback,
    setFeedback,
    ctrlActive,
    setCtrlActive,
    live,
    pasteClipboard,
    pasteText,
    copySelection,
    restartSession: newSession,
    clear,
    interrupt,
    sendKeybarSequence,
  } = useShellTerminalSession({
    window,
    desktop,
    interactive,
    inputLabel: 'Host terminal input',
    createSession,
  });

  useEffect(
    () =>
      desktop.beforeClose(window.id, async () => {
        const phase = session.current?.getSnapshot().phase;
        if (phase !== 'connecting' && phase !== 'connected') return true;
        return confirmDialog(desktop, {
          title: 'End host shell?',
          message:
            'Closing this window ends its shell and running foreground jobs.',
          confirmLabel: 'End Session',
          defaultButton: 'cancel',
        });
      }),
    [desktop, window.id, session],
  );

  useEffect(() => {
    const prevent = (event: BeforeUnloadEvent) => {
      const phase = session.current?.getSnapshot().phase;
      if (phase === 'connecting' || phase === 'connected') {
        event.preventDefault();
        event.returnValue = '';
      }
    };
    globalThis.addEventListener('beforeunload', prevent);
    return () => globalThis.removeEventListener('beforeunload', prevent);
  }, [session]);

  const details = useCallback(async () => {
    await desktop.dialog({
      title: 'Host Terminal Details',
      message: (
        <div className="terminal-details">
          <dl className="info-list">
            <dt>Execution target</dt>
            <dd>Host filesystem</dd>
            <dt>Initial directory</dt>
            <dd>
              {projectPath === undefined ? (
                "Service user's home directory"
              ) : (
                <code data-testid="terminal-project-path">
                  {projectPath || 'No project directory selected.'}
                </code>
              )}
            </dd>
            <dt>Shell</dt>
            <dd>
              <code>{state.shell || 'Unavailable'}</code>
            </dd>
          </dl>
          <p>
            Closing this window ends its shell and foreground jobs. New Session
            starts in the initial directory, not a later shell directory.
          </p>
        </div>
      ),
      buttons: [
        { label: 'Close', value: 'close', default: true, cancel: true },
      ],
    });
    return true;
  }, [desktop, projectPath, state.shell]);

  useEffect(() => {
    const unregister = [
      commands.register(window.id, 'terminal:new-session', newSession, !live),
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
    ];
    return () => {
      for (const cleanup of unregister) cleanup();
    };
  }, [
    commands,
    window.id,
    newSession,
    copySelection,
    pasteClipboard,
    pasteText,
    clear,
    details,
    interrupt,
    live,
    hasSelection,
    state.phase,
  ]);

  return (
    <div
      className="terminal-app"
      data-state={state.phase}
      data-session-id={window.id}
      data-project-path={projectPath}
    >
      <div className="app-toolbar terminal-toolbar shell-toolbar">
        <PixelIcon name="terminal" size={16} />
        <span className="toolbar-caption">Host shell</span>
        {!live && (
          <Button onClick={() => void newSession()}>New Session</Button>
        )}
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
          label="More terminal actions"
          aria-haspopup="menu"
          onClick={(event) => {
            event.currentTarget.focus({ preventScroll: true });
            const rect = event.currentTarget.getBoundingClientRect();
            desktop.contextMenu(
              terminalSessionMenu(commands, window.id, { compact: true }),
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
            ? 'Starting host shell…'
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
