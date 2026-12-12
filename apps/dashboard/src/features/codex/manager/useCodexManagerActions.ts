import { hostCodexSessions } from '../../../shared/domains/codex/session-api';
import { useEffect, useRef, useState } from 'react';
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import type { DesktopAPI } from '@cofy-x/axv-nextstep';
import { desktopDatabase } from '../../../shared/api/desktop';
import {
  canReviewActivity,
  mergeSessionSnapshot,
  publishSessionActivity,
  reviewSessionActivity,
} from '../activity';
import { sessionIsLive, sessionKey } from '../../../shared/domains/codex/api';
import type { CodexSessionRecord } from '../../../shared/domains/codex/api';
import {
  confirmEndSession,
  renameSession,
  setSessionArchived,
} from '../actions';
import { mergeSessionMetadata } from '../metadata';
import {
  CodexResumeRequests,
  continueConversation,
  launchRejectedBeforeStart,
} from '../continuation';
import type { SessionContinuationRecovery } from './CodexSessionRow';
import { openCodexSession } from '../../../shared/desktop/app-launchers';

interface UseCodexManagerActionsOptions {
  desktop: DesktopAPI;
  namespaceKey: string;
  databaseId: string;
  canStart: boolean;
  sessions: CodexSessionRecord[];
  setSessions: Dispatch<SetStateAction<CodexSessionRecord[]>>;
  mounted: MutableRefObject<boolean>;
  launchIntent: MutableRefObject<object | null>;
  mayFocus: () => boolean;
  refresh: () => Promise<void>;
  refreshProjects: () => Promise<void>;
  closePicker: () => void;
  onSessionLive: () => void;
}

export function useCodexManagerActions({
  desktop,
  namespaceKey,
  databaseId,
  canStart,
  sessions,
  setSessions,
  mounted,
  launchIntent,
  mayFocus,
  refresh,
  refreshProjects,
  closePicker,
  onSessionLive,
}: UseCodexManagerActionsOptions) {
  const [reviewing, setReviewing] = useState<string | null>(null);
  const reviewingRequest = useRef(false);
  const [changingMetadata, setChangingMetadata] = useState<string | null>(null);
  const [continuing, setContinuing] = useState<string | null>(null);
  const [continuationRecovery, setContinuationRecovery] = useState(
    new Map<string, SessionContinuationRecovery>(),
  );
  const [creating, setCreating] = useState<'default' | 'folder' | null>(null);
  const [ending, setEnding] = useState<string | null>(null);
  const [actionError, setActionError] = useState('');
  const [startNotice, setStartNotice] = useState('');
  const creatingRequest = useRef(false);
  const requestKey = useRef<{ path?: string; id: string } | null>(null);
  const resumeRequests = useRef(
    new CodexResumeRequests(namespaceKey, databaseId),
  );
  const continuingRequest = useRef(false);

  useEffect(() => {
    const recovery = new Map<string, SessionContinuationRecovery>();
    for (const session of sessions) {
      const key = sessionKey(session);
      try {
        recovery.set(key, {
          requestId: resumeRequests.current.restore(session)?.requestId,
        });
      } catch (error) {
        recovery.set(key, {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    setContinuationRecovery(recovery);
  }, [sessions, continuing]);

  const create = async (project?: string) => {
    if (creatingRequest.current || !canStart) return;
    creatingRequest.current = true;
    const intent = {};
    launchIntent.current = intent;
    setCreating(project ? 'folder' : 'default');
    setActionError('');
    setStartNotice('');
    try {
      desktopDatabase.assertUnchanged();
      if (!requestKey.current || requestKey.current.path !== project)
        requestKey.current = { path: project, id: crypto.randomUUID() };
      const session = await hostCodexSessions.create(
        requestKey.current.id,
        project,
      );
      desktopDatabase.assertUnchanged();
      requestKey.current = null;
      if (mounted.current) {
        if (sessionIsLive(session)) {
          closePicker();
          if (launchIntent.current === intent && mayFocus()) {
            onSessionLive();
            openCodexSession(desktop, session);
          } else setStartNotice('Session started. Open it from Sessions.');
        } else
          setActionError(
            session.reason ||
              `Codex could not start (${session.status}). Choose New Session to try again.`,
          );
        void refresh();
        void refreshProjects();
      }
    } catch (error) {
      if (launchRejectedBeforeStart(error)) requestKey.current = null;
      if (mounted.current)
        setActionError(
          error instanceof Error ? error.message : 'Could not start Codex.',
        );
    } finally {
      creatingRequest.current = false;
      if (launchIntent.current === intent) launchIntent.current = null;
      if (mounted.current) setCreating(null);
    }
  };

  const end = async (session: CodexSessionRecord) => {
    if (ending) return;
    const key = sessionKey(session);
    setEnding(key);
    setActionError('');
    try {
      const result = await confirmEndSession(desktop, session);
      if (result && mounted.current) {
        const snapshot = publishSessionActivity(result);
        setSessions((current) =>
          current.map((item) =>
            sessionKey(item) === sessionKey(result) &&
            item.runId === result.runId
              ? mergeSessionSnapshot(item, snapshot)
              : mergeSessionMetadata(item, result),
          ),
        );
        void refresh();
      }
    } catch (error) {
      if (mounted.current)
        setActionError(
          error instanceof Error
            ? error.message
            : 'Could not end this session.',
        );
    } finally {
      if (mounted.current) setEnding(null);
    }
  };

  const changeMetadata = async (
    session: CodexSessionRecord,
    action: 'rename' | 'archive',
  ) => {
    if (changingMetadata) return;
    setChangingMetadata(sessionKey(session));
    setActionError('');
    try {
      if (action === 'rename') await renameSession(desktop, session);
      else await setSessionArchived(session);
    } catch (error) {
      if (mounted.current)
        setActionError(
          error instanceof Error
            ? error.message
            : 'Could not update the session.',
        );
    } finally {
      if (mounted.current) setChangingMetadata(null);
    }
  };

  const continueSession = async (
    session: CodexSessionRecord,
    expectedRequestId: string | null,
  ) => {
    if (continuingRequest.current) return;
    continuingRequest.current = true;
    const intent = {};
    launchIntent.current = intent;
    const key = sessionKey(session);
    setContinuing(key);
    setActionError('');
    setStartNotice('');
    try {
      const result = await continueConversation(
        {
          dialog: async (options) => {
            if (
              !mounted.current ||
              launchIntent.current !== intent ||
              !mayFocus()
            )
              return null;
            const answer = await desktop.dialog(options);
            if (answer?.button === 'continue') launchIntent.current = intent;
            return answer;
          },
        },
        session,
        resumeRequests.current,
        expectedRequestId,
      );
      if (result && mounted.current) {
        if (launchIntent.current === intent && mayFocus())
          openCodexSession(desktop, result);
        else setStartNotice('Continuation ready. Open it from Sessions.');
      }
    } catch (error) {
      if (mounted.current) {
        const reason =
          error instanceof Error
            ? error.message
            : 'Could not continue the conversation.';
        setActionError(
          resumeRequests.current.hasPending(key)
            ? `The continuation result is unknown. Choose Continue again to check the same request, or open the running session if it appears. ${reason}`
            : reason,
        );
      }
    } finally {
      continuingRequest.current = false;
      if (launchIntent.current === intent) launchIntent.current = null;
      if (mounted.current) {
        setContinuing(null);
        void refresh();
        void refreshProjects();
      }
    }
  };

  const review = async (session: CodexSessionRecord) => {
    if (reviewingRequest.current || !canReviewActivity(session.activity))
      return;
    reviewingRequest.current = true;
    setReviewing(sessionKey(session));
    setActionError('');
    try {
      await reviewSessionActivity(session);
    } catch (error) {
      if (mounted.current) {
        setActionError(
          error instanceof Error
            ? error.message
            : 'Could not dismiss this alert.',
        );
        void refresh();
      }
    } finally {
      reviewingRequest.current = false;
      if (mounted.current) setReviewing(null);
    }
  };

  return {
    reviewing,
    changingMetadata,
    continuing,
    continuationRecovery,
    creating,
    ending,
    actionError,
    setActionError,
    startNotice,
    setStartNotice,
    create,
    end,
    changeMetadata,
    continueSession,
    review,
  };
}
