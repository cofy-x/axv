import { useCallback, useEffect } from 'react';
import type { AppWindowProps } from '@cofy-x/axv-nextstep';
import { useWindowCommands } from '../../shared/desktop/WindowCommandsContext';
import { confirmDialog } from '../../shared/desktop/dialogs';
import { ShellTerminalView } from '../../shared/terminal/ShellTerminalView';
import {
  shellTerminalContextMenu,
  useShellTerminalCommands,
} from '../../shared/terminal/use-shell-terminal-commands';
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
    terminal,
    session,
    state,
    size,
    fontSize,
    zoomIn,
    zoomOut,
    resetZoom,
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

  useShellTerminalCommands({
    commands,
    windowId: window.id,
    phase: state.phase,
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
  });

  useEffect(
    () =>
      commands.register(window.id, 'terminal:new-session', newSession, !live),
    [commands, window.id, newSession, live],
  );

  const statusLabel =
    state.phase === 'connecting'
      ? 'Starting host shell…'
      : state.phase === 'connected'
        ? 'Connected'
        : state.phase === 'ended'
          ? 'Session ended'
          : state.phase === 'unsupported'
            ? 'Unavailable'
            : 'Disconnected';

  const shellName = state.shell?.split(/[\\/]/).filter(Boolean).at(-1);
  const projectName = projectPath?.split(/[\\/]/).filter(Boolean).at(-1);
  const statusContext = projectName
    ? `Host · ${projectName}`
    : shellName
      ? `Host · ${shellName}`
      : 'Host';
  const statusContextTitle = projectPath
    ? `Initial directory · ${projectPath}`
    : state.shell || 'Host filesystem';

  return (
    <ShellTerminalView
      windowId={window.id}
      desktop={desktop}
      interactive={interactive}
      projectPath={projectPath}
      screenRef={screen}
      terminalRef={terminal}
      state={state}
      size={size}
      fontSize={fontSize}
      hasSelection={hasSelection}
      feedback={feedback}
      ctrlActive={ctrlActive}
      live={live}
      minimalChrome
      statusContext={statusContext}
      statusContextTitle={statusContextTitle}
      toolbarLeading={null}
      caption="Host shell"
      captionTitle={
        projectPath ? `Initial directory · ${projectPath}` : undefined
      }
      restartLabel="New Session"
      moreLabel="More terminal actions"
      statusLabel={statusLabel}
      onDismissFeedback={() => setFeedback('')}
      onCopy={() => void copySelection()}
      onPaste={() => void pasteClipboard()}
      onInterrupt={() => void interrupt()}
      onRestart={() => void newSession()}
      onToggleCtrl={() => setCtrlActive((current) => !current)}
      onSendKeybar={sendKeybarSequence}
      buildMoreMenu={() =>
        terminalSessionMenu(commands, window.id, {
          compact: true,
          includeInterrupt: true,
        })
      }
      buildContextMenu={() =>
        shellTerminalContextMenu(commands, window.id, {
          live,
          restartLabel: 'New Session',
          restartCommand: 'terminal:new-session',
        })
      }
    />
  );
}
