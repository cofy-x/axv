import '../codex.css';
import { DEFAULT_TERMINAL_SIZE } from '../../../shared/terminal/terminal-size';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { AppWindowProps } from '@cofy-x/axv-nextstep';
import type { Terminal } from '@xterm/xterm';
import { useSharedDesktopAttention } from '../../../shared/desktop/DesktopAttentionContext';
import {
  openCodexSession,
  openGitHubReviewTarget,
  openWorkflows,
} from '../../../shared/desktop/app-launchers';
import { useVMFolderWindow } from '../../../shared/desktop/vm-project-navigation';
import { useWindowCommands } from '../../../shared/desktop/WindowCommandsContext';
import { useTerminalPaste } from '../../../shared/terminal/use-terminal-paste';
import {
  applyCtrlModifier,
  MobileTerminalKeybar,
} from '../../../shared/terminal/MobileTerminalKeybar';
import {
  sessionCanEnd,
  sessionIsLive,
  sessionKey,
  sessionWindowTitle,
} from '../../../shared/domains/codex/api';
import type { CodexConnection, CodexConnectionState } from '../session';
import { useCodexAvailability } from '../../../shared/domains/codex/CodexContext';
import { useDraftNamespace } from '../../../shared/drafts/context';
import { useCodexTerminalCommands } from './useCodexTerminalCommands';
import { useCodexTerminalEmulator } from './useCodexTerminalEmulator';
import { useCodexRunPolling } from './useCodexRunPolling';
import { CodexTerminalFooter } from './CodexTerminalFooter';
import { CodexTerminalToolbar } from './CodexTerminalToolbar';
import { CodexQuickInputBar } from './CodexQuickInputBar';
import { isWaitingActivityState } from './quick-input';
import { useCodexSessionSwitcher } from './useCodexSessionSwitcher';
import { useCodexTerminalActions } from './useCodexTerminalActions';

export function CodexTerminal({
  window,
  desktop,
  interactive = true,
  visible = true,
}: AppWindowProps) {
  const desktopRef = useRef(desktop);
  desktopRef.current = desktop;
  const mayFocus = useCallback(() => !desktopRef.current.isOverlayOpen?.(), []);
  const id = window.params.sessionId;
  const runId = window.params.runId;
  const vmHostId = window.params.hostId || '';
  const vmMachineId = window.params.machineId || '';
  const vmMachineName = window.params.machineName || vmMachineId;
  const isVM = window.params.target === 'vm' && !!vmHostId && !!vmMachineId;
  const currentSessionKey = isVM ? `vm:${vmHostId}:${vmMachineId}:${id}` : id;
  const { info, loading, error: environmentError } = useCodexAvailability();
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
  const namespace = useDraftNamespace();
  const scrolling = useRef(false);
  const commands = useWindowCommands();
  const [state, setState] = useState<CodexConnectionState>({
    phase: 'connecting',
  });
  const [size, setSize] = useState(DEFAULT_TERMINAL_SIZE);
  const [hasSelection, setHasSelection] = useState(false);
  const [scrollingState, setScrollingState] = useState(false);
  const [composerOpen, setComposerOpen] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [metadataError, setMetadataError] = useState('');
  const [ctrlActive, setCtrlActive] = useState(false);
  const ctrlActiveRef = useRef(false);
  ctrlActiveRef.current = ctrlActive;
  const lastComposer = useRef<HTMLTextAreaElement | null>(null);
  const reviewFocus = useRef<HTMLButtonElement | null>(null);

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

  const live =
    state.phase !== 'ended' && !!state.session && sessionCanEnd(state.session);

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

  useEffect(() => {
    const newlyActive = active && !activeRef.current;
    activeRef.current = active;
    if (
      active &&
      interactiveRef.current &&
      mayFocus() &&
      (newlyActive || document.activeElement === document.body)
    ) {
      const composer = lastComposer.current;
      if (composer?.isConnected && composer.getClientRects().length)
        composer.focus({ preventScroll: true });
      else terminal.current?.focus();
    } else if (!active) terminal.current?.blur();
  }, [active, interactive, mayFocus]);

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
    databaseId: namespace.databaseId,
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
          else if (item.kind === 'workflow')
            openWorkflows(desktop, { runId: item.workflow.runId });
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

  const activityState = state.session?.activity?.state;
  useEffect(() => {
    if (
      state.phase === 'connected' &&
      isWaitingActivityState(activityState) &&
      scrolling.current
    ) {
      connection.current?.scroll(0);
      scrolling.current = false;
      setScrollingState(false);
    }
  }, [state.phase, activityState]);

  const projectPath = state.session?.projectPath;
  const { volumeId, bootId } = window.params;
  const vmFolder = useMemo(
    () =>
      isVM && projectPath
        ? {
            hostId: vmHostId,
            machineId: vmMachineId,
            machineName: vmMachineName,
            projectPath,
            volumeId,
            bootId,
          }
        : undefined,
    [isVM, vmHostId, vmMachineId, vmMachineName, projectPath, volumeId, bootId],
  );
  useVMFolderWindow(
    desktop,
    window.id,
    state.phase === 'connected' &&
      state.session &&
      sessionIsLive(state.session) &&
      !state.session.archivedAt
      ? vmFolder
      : undefined,
  );
  const actions = useCodexTerminalActions({
    vmFolder,
    desktop,
    isVM,
    vmHostId,
    vmMachineId,
    vmMachineName,
    databaseId: namespace.databaseId,
    state,
    infoReady: info?.ready === true,
    loadingEnvironment: loading,
    environmentError,
    terminal,
    connection,
    mounted,
    scrolling,
    interactiveRef,
    ctrlActiveRef,
    reviewFocus,
    mayFocus,
    setScrolling: setScrollingState,
    setFeedback,
    setCtrlActive,
  });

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
  }, [
    state.session?.activity,
    actions.reviewing,
    active,
    interactive,
    visible,
    mayFocus,
  ]);

  useCodexTerminalCommands({
    commands,
    windowId: window.id,
    phase: state.phase,
    session: state.session,
    hasSelection,
    canReconnect: actions.canReconnect,
    canContinue: actions.canContinue,
    activeRun: actions.activeRun,
    changingMetadata: actions.changingMetadata,
    live,
    ending: actions.ending,
    copy: actions.copy,
    paste,
    pasteText,
    clear: actions.clear,
    interrupt: actions.interrupt,
    reconnect: actions.reconnect,
    continueSession: actions.continueSession,
    openRunning: actions.openRunning,
    details: actions.details,
    projectFiles: actions.projectFiles,
    rename: actions.rename,
    archive: actions.archive,
    projectTerminal: actions.projectTerminal,
    end: actions.end,
  });

  return (
    <div
      className="terminal-app codex-terminal"
      data-testid="codex-session"
      data-session-id={id}
      data-run-id={runId}
      onFocusCapture={(event) => {
        if (screen.current?.contains(event.target)) lastComposer.current = null;
        else if (event.target instanceof HTMLTextAreaElement)
          lastComposer.current = event.target;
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
        canReconnect={actions.canReconnect}
        canContinue={actions.canContinue}
        continuing={actions.continuing}
        resumePending={actions.resumePending}
        activeRun={actions.activeRun}
        metadataError={metadataError}
        feedback={feedback}
        onDismissFeedback={() => setFeedback('')}
        reviewing={actions.reviewing}
        switcher={switcher}
        onInterrupt={() => void actions.interrupt()}
        onReconnect={() => void actions.reconnect()}
        onContinue={() => void actions.continueSession()}
        onOpenRunning={() => void actions.openRunning()}
        onReview={(button) => void actions.review(button)}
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
        onJumpLive={() => actions.scroll(0)}
        onSendSequence={actions.sendSequence}
        onSendPrompt={actions.sendPrompt}
        onReturnFocus={actions.returnTerminalFocus}
      />
      <MobileTerminalKeybar
        disabled={state.phase !== 'connected'}
        ctrlActive={ctrlActive}
        onToggleCtrl={() => setCtrlActive((isCtrl) => !isCtrl)}
        onPaste={() => void paste()}
        onSend={(sequence) => {
          const payload = ctrlActiveRef.current
            ? (applyCtrlModifier(sequence) ?? sequence)
            : sequence;
          if (ctrlActiveRef.current) {
            ctrlActiveRef.current = false;
            setCtrlActive(false);
          }
          actions.sendSequence(payload);
          actions.returnTerminalFocus();
        }}
      />
      <CodexTerminalFooter
        phase={state.phase}
        rows={size.rows}
        composerOpen={composerOpen}
        onToggleComposer={() => setComposerOpen((open) => !open)}
        onScroll={actions.scroll}
      />
    </div>
  );
}
