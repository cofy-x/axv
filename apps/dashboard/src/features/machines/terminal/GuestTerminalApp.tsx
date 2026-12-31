import '../machines.css';
import { VMProjectSwitch } from '../../../shared/desktop/VMProjectSwitch';
import {
  openFolderFiles,
  openFolderCodex,
  useVMFolderWindow,
} from '../../../shared/desktop/vm-project-navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { PixelIcon } from '@cofy-x/axv-nextstep';
import type { AppWindowProps } from '@cofy-x/axv-nextstep';
import { useWindowCommands } from '../../../shared/desktop/WindowCommandsContext';
import { ShellTerminalView } from '../../../shared/terminal/ShellTerminalView';
import {
  shellTerminalContextMenu,
  useShellTerminalCommands,
} from '../../../shared/terminal/use-shell-terminal-commands';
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

  useEffect(() => {
    const unregister = [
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
  }, [commands, window.id, reconnect, endSession, live, hostId, state.phase]);

  const statusLabel =
    state.phase === 'connecting'
      ? 'Attaching to guest shell…'
      : state.phase === 'connected'
        ? 'Connected'
        : state.phase === 'ended'
          ? 'Session ended'
          : state.phase === 'unsupported'
            ? 'Unavailable'
            : 'Disconnected';

  return (
    <ShellTerminalView
      windowId={window.id}
      desktop={desktop}
      interactive={interactive}
      screenRef={screen}
      terminalRef={terminal}
      state={state}
      size={size}
      fontSize={fontSize}
      hasSelection={hasSelection}
      feedback={feedback}
      ctrlActive={ctrlActive}
      live={live}
      toolbarLeading={
        folder ? (
          <VMProjectSwitch
            current="terminal"
            files={opening ? undefined : () => void switchTo('files')}
            codex={opening || !live ? undefined : () => void switchTo('codex')}
          />
        ) : (
          <PixelIcon name="guest-terminal" size={16} />
        )
      }
      caption={projectPath ? <code>{projectPath}</code> : 'Guest shell'}
      captionTitle={
        projectPath ? 'Initial directory · ' + projectPath : undefined
      }
      restartLabel="Reconnect"
      moreLabel="More guest terminal actions"
      statusLabel={statusLabel}
      onDismissFeedback={() => setFeedback('')}
      onCopy={() => void copySelection()}
      onPaste={() => void pasteClipboard()}
      onInterrupt={() => void interrupt()}
      onRestart={() => void reconnect()}
      onToggleCtrl={() => setCtrlActive((current) => !current)}
      onSendKeybar={sendKeybarSequence}
      buildMoreMenu={() =>
        guestTerminalSessionMenu(commands, window.id, { compact: true })
      }
      buildContextMenu={() =>
        shellTerminalContextMenu(commands, window.id, {
          live,
          restartLabel: 'Reconnect',
          restartCommand: 'guest-terminal:reconnect',
        })
      }
    />
  );
}
