import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { AppWindowProps } from '@cofy-x/axv-nextstep';
import type { Terminal } from '@xterm/xterm';
import { useSharedDesktopAttention } from '../../../app/DesktopAttentionContext';
import { useWindowCommands } from '../../../shared/desktop/WindowCommandsContext';
import { useTerminalPaste } from '../../../shared/terminal/use-terminal-paste';
import {
  applyCtrlModifier,
  MobileTerminalKeybar,
} from '../../../shared/terminal/MobileTerminalKeybar';
import { sessionCanEnd, sessionKey, sessionWindowTitle } from '../api';
import type { CodexConnection, CodexConnectionState } from '../session';
import { openCodexSession } from '../definition';
import { openGitHubReviewTarget } from '../../github-review/definition';
import { useCodexTerminalEmulator } from './useCodexTerminalEmulator';
import { useCodexRunPolling } from './useCodexRunPolling';
import { useCodexTerminalActions } from './useCodexTerminalActions';
import { CodexTerminalFooter } from './CodexTerminalFooter';
import { CodexTerminalToolbar } from './CodexTerminalToolbar';
import { CodexQuickInputBar } from './CodexQuickInputBar';
import { useCodexSessionSwitcher } from './useCodexSessionSwitcher';

function mayFocus() {
  return !document.querySelector('.ns-dialog-layer, .ns-menu-layer');
}

export function CodexTerminal({
  window,
  desktop,
  interactive = true,
  visible = true,
}: AppWindowProps) {
  const id = window.params.sessionId;
  const runId = window.params.runId;
  const vmHostId = window.params.hostId || '';
  const vmMachineId = window.params.machineId || '';
  const vmMachineName = window.params.machineName || vmMachineId;
  const isVM = window.params.target === 'vm' && !!vmHostId && !!vmMachineId;
  const currentSessionKey = isVM ? `vm:${vmHostId}:${vmMachineId}:${id}` : id;
  const setTitle = desktop.setTitle;
  const screen = useRef<HTMLDivElement>(null);
  const terminal = useRef<Terminal | null>(null);
  const connection = useRef<CodexConnection | null>(null);
  const active =
    desktop.activeWindowId === window.id &&
    !window.shaded &&
    !window.minimized &&
    (window.sticky || desktop.currentWorkspaceId === window.workspaceId);
  const activeRef = useRef(active);
  const interactiveRef = useRef(interactive && active);
  const mounted = useRef(false);
  const scrolling = useRef(false);
  const commands = useWindowCommands();
  const [state, setState] = useState<CodexConnectionState>({
    phase: 'connecting',
  });
  const [size, setSize] = useState({ cols: 80, rows: 24 });
  const [hasSelection, setHasSelection] = useState(false);
  const [scrollingState, setScrollingState] = useState(false);
  const [composerOpen, setComposerOpen] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [ctrlActive, setCtrlActive] = useState(false);
  const ctrlActiveRef = useRef(false);
  ctrlActiveRef.current = ctrlActive;
  const {
    pasteClipboard: paste,
    pasteText,
    invalidatePaste,
    recordPasteInput,
  } = useTerminalPaste({
    desktop,
    title: `${window.title} · Run ${runId.slice(0, 8)}`,
    terminal,
    connection,
    interactive: interactiveRef,
    mayFocus,
    setFeedback,
  });
  const [metadataError, setMetadataError] = useState('');
  const reviewFocus = useRef<HTMLButtonElement | null>(null);
  const live =
    state.phase !== 'ended' && !!state.session && sessionCanEnd(state.session);

  const {
    databaseId,
    reviewing,
    continuing,
    resumePending,
    resumeRecoveryError,
    canReconnect,
    canContinue,
    activeRun,
    review,
    reconnect,
    interrupt,
    continueSession,
    openRunning,
    projectFiles,
    scroll,
    returnTerminalFocus,
    sendSequence,
    sendPrompt,
  } = useCodexTerminalActions({
    windowId: window.id,
    desktop,
    commands,
    isVM,
    vmHostId,
    vmMachineId,
    vmMachineName,
    terminal,
    connection,
    mounted,
    scrolling,
    interactiveRef,
    ctrlActiveRef,
    reviewFocus,
    mayFocus,
    state,
    hasSelection,
    live,
    paste,
    pasteText,
    setScrollingState,
    setFeedback,
    setCtrlActive,
  });

  useLayoutEffect(() => {
    interactiveRef.current = interactive && active;
    if (!interactive || !active || !visible) reviewFocus.current = null;
    if (terminal.current) {
      terminal.current.options.disableStdin =
        !interactiveRef.current ||
        connection.current?.getSnapshot().phase !== 'connected';
      if (!interactiveRef.current) terminal.current.blur();
    }
  }, [interactive, active, visible]);

  useLayoutEffect(() => {
    const button = reviewFocus.current;
    if (!button || button.isConnected) return;
    reviewFocus.current = null;
    if (
      visible &&
      active &&
      interactiveRef.current &&
      mayFocus() &&
      document.hasFocus() &&
      document.activeElement === document.body
    )
      terminal.current?.focus();
  }, [state.session?.activity, reviewing, active, interactive, visible]);

  useEffect(() => {
    const newlyActive = active && !activeRef.current;
    activeRef.current = active;
    if (
      active &&
      interactiveRef.current &&
      mayFocus() &&
      (newlyActive || document.activeElement === document.body)
    )
      terminal.current?.focus();
    else if (!active) terminal.current?.blur();
  }, [active, interactive]);

  useEffect(() => {
    if (state.session) setTitle(window.id, sessionWindowTitle(state.session));
  }, [state.session, setTitle, window.id]);

  useCodexTerminalEmulator({
    id,
    runId,
    isVM,
    vmHostId,
    vmMachineId,
    vmMachineName,
    databaseId,
    screen,
    terminal,
    connection,
    mounted,
    scrolling,
    activeRef,
    interactiveRef,
    ctrlActiveRef,
    reviewFocus,
    mayFocus,
    invalidatePaste,
    recordPasteInput,
    setState,
    setSize,
    setHasSelection,
    setScrolling: setScrollingState,
    setFeedback,
    setCtrlActive,
  });

  useCodexRunPolling({
    id,
    runId,
    currentSessionKey,
    visible,
    isVM,
    vmHostId,
    vmMachineId,
    vmMachineName,
    connection,
    setMetadataError,
  });

  const switcher = useCodexSessionSwitcher({
    currentSessionKey,
    currentRunId: runId,
    visible,
  });
  const sharedAttention = useSharedDesktopAttention();
  const nextAttention = useMemo(() => {
    const targets: { id: string; open: () => void }[] = [];
    const seen = new Set<string>();
    for (const session of switcher.attention) {
      const targetId = `codex:${sessionKey(session)}:${session.runId}`;
      if (seen.has(targetId)) continue;
      seen.add(targetId);
      targets.push({
        id: targetId,
        open: () => openCodexSession(desktop, session),
      });
    }
    for (const item of sharedAttention.items) {
      if (
        item.kind === 'codex' &&
        sessionKey(item.session) === currentSessionKey &&
        item.session.runId === runId
      )
        continue;
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      targets.push({
        id: item.id,
        open: () => {
          if (item.kind === 'codex') openCodexSession(desktop, item.session);
          else openGitHubReviewTarget(desktop, item.job);
        },
      });
    }
    return {
      count: targets.length,
      openNext: targets[0]?.open,
    };
  }, [
    switcher.attention,
    sharedAttention.items,
    currentSessionKey,
    runId,
    desktop,
  ]);

  return (
    <div
      className="terminal-app codex-terminal"
      data-testid="codex-session"
      data-session-id={id}
      data-run-id={runId}
      onFocusCapture={(event) => {
        if (reviewFocus.current && !reviewFocus.current.contains(event.target))
          reviewFocus.current = null;
      }}
      onPointerDownCapture={(event) => {
        if (
          reviewFocus.current &&
          !reviewFocus.current.contains(event.target as Node)
        )
          reviewFocus.current = null;
      }}
    >
      <CodexTerminalToolbar
        desktop={desktop}
        commands={commands}
        windowId={window.id}
        isVM={isVM}
        vmMachineName={vmMachineName}
        state={state}
        canReconnect={canReconnect}
        canContinue={canContinue}
        continuing={continuing}
        resumePending={resumePending}
        activeRun={activeRun}
        metadataError={metadataError}
        feedback={feedback}
        resumeRecoveryError={resumeRecoveryError}
        reviewing={reviewing}
        switcher={switcher}
        onInterrupt={() => void interrupt()}
        onReconnect={() => void reconnect()}
        onContinue={() => void continueSession()}
        onOpenRunning={() => void openRunning()}
        onReview={(button) => void review(button)}
        onProjectFiles={projectFiles}
      />
      <div
        className="terminal-screen codex-terminal-screen"
        data-testid="codex-screen"
      >
        <div className="terminal-emulator" ref={screen} />
      </div>
      <CodexQuickInputBar
        phase={state.phase}
        activity={state.session?.activity}
        composerOpen={composerOpen}
        scrolling={scrollingState}
        nextAttentionCount={nextAttention.count}
        onOpenNextAttention={nextAttention.openNext}
        onSetComposerOpen={setComposerOpen}
        onJumpLive={() => scroll(0)}
        onSendSequence={sendSequence}
        onSendPrompt={sendPrompt}
        onReturnFocus={returnTerminalFocus}
      />
      <MobileTerminalKeybar
        disabled={state.phase !== 'connected'}
        ctrlActive={ctrlActive}
        onToggleCtrl={() => setCtrlActive((active) => !active)}
        onSend={(sequence) => {
          const payload = ctrlActiveRef.current
            ? (applyCtrlModifier(sequence) ?? sequence)
            : sequence;
          if (ctrlActiveRef.current) {
            ctrlActiveRef.current = false;
            setCtrlActive(false);
          }
          sendSequence(payload);
          returnTerminalFocus();
        }}
      />
      <CodexTerminalFooter
        phase={state.phase}
        rows={size.rows}
        composerOpen={composerOpen}
        onToggleComposer={() => setComposerOpen((open) => !open)}
        onScroll={scroll}
      />
    </div>
  );
}
