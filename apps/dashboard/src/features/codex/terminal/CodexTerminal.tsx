import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import type { AppWindowProps } from '@cofy-x/axv-nextstep';
import type { Terminal } from '@xterm/xterm';
import { useWindowCommands } from '../../../shared/desktop/WindowCommandsContext';
import { desktopDatabase } from '../../../shared/api/desktop';
import { useTerminalPaste } from '../../../shared/terminal/use-terminal-paste';
import {
  applyCtrlModifier,
  MobileTerminalKeybar,
} from '../../../shared/terminal/MobileTerminalKeybar';
import {
  codexAPI,
  sessionKey,
  sessionWindowTitle,
  sessionCanEnd,
  sessionCanContinue,
  otherActiveRun,
} from '../../../shared/domains/codex/api';
import { vmCodexAPI } from '../../../shared/domains/codex/vm-api';
import type { CodexConnection, CodexConnectionState } from '../session';
import {
  confirmEndSession,
  renameSession,
  setSessionArchived,
} from '../actions';
import { showSessionDetails } from '../details';
import { openCodexSession } from '../../../shared/desktop/app-launchers';
import { publishSessionMetadata } from '../metadata';
import { openTerminalWindow } from '../../../shared/desktop/app-launchers';
import { openGuestTerminal } from '../../../shared/domains/machines/open-terminal';
import { machinesApi } from '../../../shared/domains/machines/api';
import { CodexResumeRequests, continueConversation } from '../continuation';
import { useCodexAvailability } from '../../../shared/domains/codex/CodexContext';
import { useCodexTerminalCommands } from './useCodexTerminalCommands';
import { useCodexTerminalEmulator } from './useCodexTerminalEmulator';
import { useCodexRunPolling } from './useCodexRunPolling';
import {
  CodexTerminalFooter,
  terminalConnectionLabel,
} from './CodexTerminalFooter';
import { projectsAPI } from '../../../shared/domains/projects/api';
import { useDraftNamespace } from '../../../shared/drafts/context';
import { CodexTerminalToolbar } from './CodexTerminalToolbar';
import { CodexQuickInputBar } from './CodexQuickInputBar';
import { isWaitingActivityState } from './quick-input';
import { canReviewActivity, reviewSessionActivity } from '../activity';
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
  const endingRef = useRef(false);
  const changingMetadataRef = useRef(false);
  const continuingRef = useRef(false);
  const resumeRequests = useRef(
    new CodexResumeRequests(JSON.stringify(namespace), namespace.databaseId),
  );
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
  const [ending, setEnding] = useState(false);
  const [changingMetadata, setChangingMetadata] = useState(false);
  const [metadataError, setMetadataError] = useState('');
  const [reviewing, setReviewing] = useState(false);
  const reviewingRef = useRef(false);
  const reviewFocus = useRef<HTMLButtonElement | null>(null);
  const [continuing, setContinuing] = useState(false);
  const [resumePending, setResumePending] = useState<string>();
  const [resumeRecoveryError, setResumeRecoveryError] = useState('');
  const live =
    state.phase !== 'ended' && !!state.session && sessionCanEnd(state.session);

  useEffect(() => {
    if (!state.session) return;
    try {
      setResumePending(
        resumeRequests.current.restore(state.session)?.requestId,
      );
      setResumeRecoveryError('');
    } catch (error) {
      setResumeRecoveryError(
        error instanceof Error ? error.message : String(error),
      );
    }
  }, [state.session]);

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

  const review = async (button: HTMLButtonElement) => {
    const session = connection.current?.getSnapshot().session;
    if (
      !session ||
      reviewingRef.current ||
      !canReviewActivity(session.activity)
    )
      return;
    reviewingRef.current = true;
    reviewFocus.current = document.activeElement === button ? button : null;
    setReviewing(true);
    setFeedback('');
    try {
      await reviewSessionActivity(session);
    } catch (error) {
      if (mounted.current)
        setFeedback(
          error instanceof Error
            ? error.message
            : 'Could not dismiss this alert.',
        );
    } finally {
      reviewingRef.current = false;
      if (mounted.current) setReviewing(false);
    }
  };

  const copy = useCallback(async () => {
    const target = terminal.current;
    const text = target?.getSelection();
    if (!text) return false;
    try {
      await navigator.clipboard.writeText(text);
      if (terminal.current !== target) return false;
      setFeedback('');
      return true;
    } catch {
      if (terminal.current === target)
        setFeedback(
          'Clipboard access was denied. Use the browser’s Copy command for selected text.',
        );
      return false;
    }
  }, []);
  const clear = useCallback(async () => {
    terminal.current?.clear();
    return !!terminal.current;
  }, []);
  const reconnect = useCallback(async () => {
    if (!connection.current) return false;
    setFeedback('');
    connection.current.reconnect();
    return true;
  }, []);
  const interrupt = useCallback(async () => {
    const session = connection.current;
    if (session?.getSnapshot().phase !== 'connected') return false;
    if (scrolling.current) {
      session.scroll(0);
      scrolling.current = false;
    }
    const sent = session.sendText('\u0003');
    if (interactiveRef.current && mayFocus()) terminal.current?.focus();
    return sent;
  }, []);
  const end = useCallback(async () => {
    const session = connection.current?.getSnapshot().session;
    if (!session || endingRef.current) return false;
    endingRef.current = true;
    setEnding(true);
    setFeedback('');
    try {
      const result = await confirmEndSession(desktop, session);
      if (result) connection.current?.ended(result);
      return !!result;
    } catch (error) {
      if (mounted.current)
        setFeedback(
          error instanceof Error ? error.message : 'Could not end the session.',
        );
      return false;
    } finally {
      endingRef.current = false;
      if (mounted.current) setEnding(false);
    }
  }, [desktop]);
  const canReconnect =
    state.phase !== 'connected' &&
    state.phase !== 'connecting' &&
    state.phase !== 'ended' &&
    state.retryable !== false;
  const canContinue =
    !!state.session &&
    (!!resumePending ||
      (sessionCanContinue(state.session) &&
        (isVM || (info?.ready === true && !loading && !environmentError)))) &&
    !resumeRecoveryError &&
    !continuing;
  const activeRun = state.session ? otherActiveRun(state.session) : undefined;
  const continueSession = useCallback(async () => {
    const source = connection.current?.getSnapshot().session;
    if (!source || continuingRef.current) return false;
    continuingRef.current = true;
    setContinuing(true);
    setFeedback('');
    try {
      const result = await continueConversation(
        desktop,
        source,
        resumeRequests.current,
        resumePending || null,
      );
      if (!result || !mounted.current) return false;
      connection.current?.updateRunInfo({
        ...source,
        conversationId: result.conversationId,
        continuation: result.continuation,
      });
      publishSessionMetadata(result);
      openCodexSession(desktop, result);
      return true;
    } catch (error) {
      if (mounted.current) {
        const reason =
          error instanceof Error
            ? error.message
            : 'Could not continue the conversation.';
        setFeedback(
          resumeRequests.current.hasPending(sessionKey(source))
            ? `The continuation result is unknown. Choose Continue again to check the same request, or open the running session if it appears. ${reason}`
            : reason,
        );
      }
      return false;
    } finally {
      continuingRef.current = false;
      if (mounted.current) {
        setContinuing(false);
        setResumePending(
          resumeRequests.current.pendingRequestId(sessionKey(source)),
        );
      }
    }
  }, [desktop, resumePending]);
  const openRunning = useCallback(async () => {
    const source = connection.current?.getSnapshot().session;
    const active = source ? otherActiveRun(source) : undefined;
    if (!source || !active) return false;
    setFeedback('');
    try {
      const session = isVM
        ? await vmCodexAPI.getRun(
            {
              hostId: vmHostId,
              machineId: vmMachineId,
              machineName: vmMachineName,
            },
            source.id,
            active,
          )
        : await codexAPI.getRun(source.id, active);
      desktopDatabase.assertUnchanged();
      if (!mounted.current) return false;
      openCodexSession(desktop, session);
      return true;
    } catch (error) {
      if (mounted.current)
        setFeedback(
          error instanceof Error
            ? error.message
            : 'Could not open the running session.',
        );
      return false;
    }
  }, [desktop, isVM, vmHostId, vmMachineId, vmMachineName]);
  const details = useCallback(async () => {
    const snapshot = connection.current?.getSnapshot();
    const session = snapshot?.session;
    if (!session) return false;
    await showSessionDetails(desktop, session, {
      connection: terminalConnectionLabel(snapshot.phase),
      cols: terminal.current?.cols ?? 80,
      rows: terminal.current?.rows ?? 24,
    });
    return true;
  }, [desktop]);
  const changeMetadata = useCallback(
    async (action: 'rename' | 'archive') => {
      const session = connection.current?.getSnapshot().session;
      if (!session || changingMetadataRef.current) return false;
      changingMetadataRef.current = true;
      setChangingMetadata(true);
      setFeedback('');
      try {
        const result =
          action === 'rename'
            ? await renameSession(desktop, session)
            : await setSessionArchived(session);
        if (result && mounted.current && action === 'archive')
          setFeedback(
            result.archivedAt
              ? 'Archived. This does not stop runs or free capacity.'
              : 'Session unarchived.',
          );
        return !!result;
      } catch (error) {
        if (mounted.current)
          setFeedback(
            error instanceof Error
              ? error.message
              : 'Could not update the session.',
          );
        return false;
      } finally {
        changingMetadataRef.current = false;
        if (mounted.current) setChangingMetadata(false);
      }
    },
    [desktop],
  );
  const rename = useCallback(() => changeMetadata('rename'), [changeMetadata]);
  const archive = useCallback(
    () => changeMetadata('archive'),
    [changeMetadata],
  );
  const projectTerminal = useCallback(async () => {
    const session = connection.current?.getSnapshot().session;
    if (!session) return false;
    if (isVM) {
      const directory = session.projectPath.replace(/^\/projects\/?/, '');
      const created = await machinesApi.createTerminal(
        vmMachineId,
        crypto.randomUUID(),
        vmHostId,
        directory || undefined,
      );
      openGuestTerminal(
        desktop,
        {
          id: vmMachineId,
          hostId: vmHostId,
          spec: { name: vmMachineName },
        },
        created,
      );
      return true;
    }
    openTerminalWindow(desktop, session.projectPath);
    return true;
  }, [desktop, isVM, vmHostId, vmMachineId, vmMachineName]);
  const projectFiles = useCallback(async () => {
    const session = connection.current?.getSnapshot().session;
    if (!session) return false;
    if (isVM) {
      desktop.openApp('project-files', { projectLocation: 'vm' });
      return true;
    }
    const { project } = await projectsAPI.register(session.projectPath);
    desktopDatabase.assertUnchanged();
    desktop.openApp(
      'project-files',
      { projectId: project.id },
      { title: project.name },
    );
    return true;
  }, [desktop, isVM]);
  useCodexTerminalCommands({
    commands,
    windowId: window.id,
    phase: state.phase,
    session: state.session,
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
  });
  const scroll = useCallback((lines: number) => {
    const nextScrolling = connection.current?.scroll(lines) ?? false;
    scrolling.current = lines !== 0 && nextScrolling;
    setScrollingState(scrolling.current);
  }, []);

  const returnTerminalFocus = useCallback(() => {
    if (interactiveRef.current && mayFocus()) terminal.current?.focus();
  }, []);

  const sendSequence = useCallback((sequence: string) => {
    const current = connection.current;
    if (current?.getSnapshot().phase !== 'connected') return false;
    if (scrolling.current) {
      current.scroll(0);
      scrolling.current = false;
      setScrollingState(false);
    }
    if (!current.sendText(sequence)) {
      setFeedback('Could not send input to the terminal.');
      return false;
    }
    return true;
  }, []);

  const sendPrompt = useCallback((text: string, submit: boolean) => {
    const current = connection.current;
    if (current?.getSnapshot().phase !== 'connected') return false;
    if (scrolling.current) {
      current.scroll(0);
      scrolling.current = false;
      setScrollingState(false);
    }
    if (ctrlActiveRef.current) {
      ctrlActiveRef.current = false;
      setCtrlActive(false);
    }
    if (text.includes('\n') && terminal.current) {
      const term = terminal.current;
      const prevDisabled = term.options.disableStdin;
      term.options.disableStdin = false;
      try {
        term.paste(text);
      } catch {
        setFeedback('Could not send input to the terminal.');
        return false;
      } finally {
        term.options.disableStdin =
          current.getSnapshot().phase === 'connected' ? prevDisabled : true;
      }
    } else if (text && !current.sendText(text)) {
      setFeedback('Could not send input to the terminal.');
      return false;
    }
    if (submit && !current.sendText('\r')) {
      setFeedback('Could not send input to the terminal.');
      return false;
    }
    setFeedback('');
    return true;
  }, []);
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
