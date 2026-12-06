import { useCallback, useEffect, useRef, useState } from 'react';
import type { MutableRefObject } from 'react';
import type { DesktopAPI } from '@cofy-x/axv-nextstep';
import type { Terminal } from '@xterm/xterm';
import { desktopDatabase } from '../../../shared/api/desktop';
import {
  codexAPI,
  otherActiveRun,
  sessionCanContinue,
  sessionKey,
} from '../../../shared/domains/codex/api';
import { vmCodexAPI } from '../../../shared/domains/codex/vm-api';
import { machinesApi } from '../../../shared/domains/machines/api';
import { openGuestTerminal } from '../../../shared/domains/machines/open-terminal';
import { projectsAPI } from '../../../shared/domains/projects/api';
import {
  openCodexSession,
  openTerminalWindow,
} from '../../../shared/desktop/app-launchers';
import { canReviewActivity, reviewSessionActivity } from '../activity';
import {
  confirmEndSession,
  renameSession,
  setSessionArchived,
} from '../actions';
import { CodexResumeRequests, continueConversation } from '../continuation';
import { showSessionDetails } from '../details';
import { publishSessionMetadata } from '../metadata';
import type { CodexConnection, CodexConnectionState } from '../session';
import { terminalConnectionLabel } from './CodexTerminalFooter';

export interface UseCodexTerminalActionsOptions {
  desktop: DesktopAPI;
  isVM: boolean;
  vmHostId: string;
  vmMachineId: string;
  vmMachineName: string;
  namespaceKey: string;
  databaseId: string;
  state: CodexConnectionState;
  infoReady: boolean;
  loadingEnvironment: boolean;
  environmentError: string;
  terminal: MutableRefObject<Terminal | null>;
  connection: MutableRefObject<CodexConnection | null>;
  mounted: MutableRefObject<boolean>;
  scrolling: MutableRefObject<boolean>;
  interactiveRef: MutableRefObject<boolean>;
  ctrlActiveRef: MutableRefObject<boolean>;
  reviewFocus: MutableRefObject<HTMLButtonElement | null>;
  mayFocus: () => boolean;
  setScrolling: (scrolling: boolean) => void;
  setFeedback: (feedback: string) => void;
  setCtrlActive: (active: boolean) => void;
}

export function useCodexTerminalActions({
  desktop,
  isVM,
  vmHostId,
  vmMachineId,
  vmMachineName,
  namespaceKey,
  databaseId,
  state,
  infoReady,
  loadingEnvironment,
  environmentError,
  terminal,
  connection,
  mounted,
  scrolling,
  interactiveRef,
  ctrlActiveRef,
  reviewFocus,
  mayFocus,
  setScrolling,
  setFeedback,
  setCtrlActive,
}: UseCodexTerminalActionsOptions) {
  const endingRef = useRef(false);
  const changingMetadataRef = useRef(false);
  const continuingRef = useRef(false);
  const reviewingRef = useRef(false);
  const resumeRequests = useRef(
    new CodexResumeRequests(namespaceKey, databaseId),
  );
  const [ending, setEnding] = useState(false);
  const [changingMetadata, setChangingMetadata] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [continuing, setContinuing] = useState(false);
  const [resumePending, setResumePending] = useState<string>();
  const [resumeRecoveryError, setResumeRecoveryError] = useState('');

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
  }, [setFeedback, terminal]);

  const clear = useCallback(async () => {
    terminal.current?.clear();
    return !!terminal.current;
  }, [terminal]);

  const reconnect = useCallback(async () => {
    if (!connection.current) return false;
    setFeedback('');
    connection.current.reconnect();
    return true;
  }, [connection, setFeedback]);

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
  }, [connection, interactiveRef, mayFocus, scrolling, terminal]);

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
  }, [connection, desktop, mounted, setFeedback]);

  const canReconnect =
    state.phase !== 'connected' &&
    state.phase !== 'connecting' &&
    state.phase !== 'ended' &&
    state.retryable !== false;
  const canContinue =
    !!state.session &&
    (!!resumePending ||
      (sessionCanContinue(state.session) &&
        (isVM || (infoReady && !loadingEnvironment && !environmentError)))) &&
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
  }, [connection, desktop, mounted, resumePending, setFeedback]);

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
  }, [
    connection,
    desktop,
    isVM,
    mounted,
    setFeedback,
    vmHostId,
    vmMachineId,
    vmMachineName,
  ]);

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
  }, [connection, desktop, terminal]);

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
    [connection, desktop, mounted, setFeedback],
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
  }, [connection, desktop, isVM, vmHostId, vmMachineId, vmMachineName]);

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
  }, [connection, desktop, isVM]);

  const scroll = useCallback(
    (lines: number) => {
      const nextScrolling = connection.current?.scroll(lines) ?? false;
      scrolling.current = lines !== 0 && nextScrolling;
      setScrolling(scrolling.current);
    },
    [connection, scrolling, setScrolling],
  );

  const returnTerminalFocus = useCallback(() => {
    if (interactiveRef.current && mayFocus()) terminal.current?.focus();
  }, [interactiveRef, mayFocus, terminal]);

  const sendSequence = useCallback(
    (sequence: string) => {
      const current = connection.current;
      if (current?.getSnapshot().phase !== 'connected') return false;
      if (scrolling.current) {
        current.scroll(0);
        scrolling.current = false;
        setScrolling(false);
      }
      if (!current.sendText(sequence)) {
        setFeedback('Could not send input to the terminal.');
        return false;
      }
      return true;
    },
    [connection, scrolling, setFeedback, setScrolling],
  );

  const sendPrompt = useCallback(
    (text: string, submit: boolean) => {
      const current = connection.current;
      if (current?.getSnapshot().phase !== 'connected') return false;
      if (scrolling.current) {
        current.scroll(0);
        scrolling.current = false;
        setScrolling(false);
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
    },
    [
      connection,
      ctrlActiveRef,
      scrolling,
      setCtrlActive,
      setFeedback,
      setScrolling,
      terminal,
    ],
  );

  return {
    ending,
    changingMetadata,
    reviewing,
    continuing,
    resumePending,
    resumeRecoveryError,
    canReconnect,
    canContinue,
    activeRun,
    review,
    copy,
    clear,
    reconnect,
    interrupt,
    end,
    continueSession,
    openRunning,
    details,
    rename,
    archive,
    projectTerminal,
    projectFiles,
    scroll,
    returnTerminalFocus,
    sendSequence,
    sendPrompt,
  };
}
