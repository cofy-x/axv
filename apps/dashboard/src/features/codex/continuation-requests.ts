import { createElement as h } from 'react';
import type { DesktopAPI } from '@cofy-x/axv-nextstep';
import { desktopDatabase } from '../../shared/api/desktop';
import { APIError } from '../../shared/api/http';
import {
  isVMSession,
  sessionCanContinue,
  sessionCanEnd,
  sessionKey,
  sessionTitle,
} from './api';
import type { CodexSessionRecord } from './api';
import { codexTargetAPI } from './vm-api';

// These refusals follow request replay lookup and precede run reservation.
// Shutdown, transport and reconciliation failures can describe an existing run.
const preLaunchRefusals = new Map<string, readonly number[]>([
  ['codex_limit', [503]],
  ['codex_unavailable', [503]],
  ['conversation_active', [409]],
  ['run_changed', [409]],
  ['project_changed', [409]],
  ['workspace_changed', [409]],
  ['history_unavailable', [409, 503]],
]);

export function launchRejectedBeforeStart(error: unknown) {
  return (
    error instanceof APIError &&
    preLaunchRefusals.get(error.code)?.includes(error.status) === true
  );
}

interface ResumeRequest {
  requestId: string;
  expectedRunId: string;
}

interface SendingResume {
  phase: 'sending';
  attempt: ResumeRequest;
  pending: ResumeRequest;
  promise: Promise<CodexSessionRecord>;
}

type ResumeState =
  SendingResume | { phase: 'uncertain'; pending: ResumeRequest };

/** Unknown outcomes retain their request identity until a definite response. */
export class CodexResumeRequests {
  private readonly states = new Map<string, ResumeState>();

  constructor(
    _scope?: string,
    private readonly databaseId?: string,
  ) {}

  restore(session: CodexSessionRecord) {
    return this.states.get(sessionKey(session))?.pending;
  }

  hasPending(sessionId: string) {
    return this.states.has(sessionId);
  }

  pendingRequestId(sessionId: string) {
    return this.states.get(sessionId)?.pending.requestId;
  }

  private settle(key: string, sending: SendingResume, confirmed = false) {
    if (this.states.get(key) === sending) {
      if (confirmed && sending.pending.requestId === sending.attempt.requestId)
        this.states.delete(key);
      else
        this.states.set(key, {
          phase: 'uncertain',
          pending: sending.pending,
        });
    }
  }

  resume(session: CodexSessionRecord) {
    const key = sessionKey(session);
    const state = this.states.get(key);
    if (state?.phase === 'sending') return state.promise;
    const pending = this.restore(session);
    const attempt: ResumeRequest = pending
      ? structuredClone(pending)
      : {
          requestId: crypto.randomUUID(),
          expectedRunId: session.runId,
        };
    let complete!: (
      result: CodexSessionRecord | PromiseLike<CodexSessionRecord>,
    ) => void;
    const promise = new Promise<CodexSessionRecord>((resolve) => {
      complete = resolve;
    });
    const sending: SendingResume = {
      phase: 'sending',
      attempt,
      pending: attempt,
      promise,
    };
    this.states.set(key, sending);
    complete(this.send(session, key, sending));
    return promise;
  }

  private async send(
    session: CodexSessionRecord,
    key: string,
    sending: SendingResume,
  ) {
    const { attempt } = sending;
    const api = codexTargetAPI(session);
    try {
      const result = await (!isVMSession(session) && this.databaseId
        ? api.resume(
            session.id,
            attempt.requestId,
            attempt.expectedRunId,
            this.databaseId,
          )
        : api.resume(session.id, attempt.requestId, attempt.expectedRunId));
      desktopDatabase.assertUnchanged();
      if (
        result.id !== session.id ||
        !result.runId ||
        result.runId === attempt.expectedRunId
      )
        throw new Error(
          'The host did not confirm a new run for this conversation. Retry the same continuation request.',
        );
      this.settle(key, sending, true);
      return result;
    } catch (error) {
      if (this.states.get(key) === sending)
        this.settle(key, sending, launchRejectedBeforeStart(error));
      throw error;
    }
  }
}

function continueConfirmationMessage(
  latest: CodexSessionRecord,
  retrying: boolean,
  pending?: ResumeRequest,
) {
  return h(
    'div',
    { className: 'codex-session-details' },
    h(
      'p',
      null,
      retrying
        ? 'Retry the previous continuation request. AXV will resolve that request before starting another run.'
        : 'Start a new Codex process with the same saved history. The previous run is not restarted.',
    ),
    h(
      'dl',
      { className: 'info-list' },
      h('dt', null, 'Name'),
      h('dd', null, sessionTitle(latest)),
      h('dt', null, 'Project'),
      h('dd', null, h('code', null, latest.projectPath)),
      h('dt', null, 'Previous run'),
      h('dd', null, h('code', null, pending?.expectedRunId || latest.runId)),
      h('dt', null, retrying ? 'Latest run started' : 'Previous run started'),
      h('dd', null, new Date(latest.createdAt).toLocaleString()),
      h('dt', null, 'Conversation'),
      h('dd', null, h('code', null, latest.conversationId || 'Not identified')),
    ),
    latest.archivedAt
      ? h('p', null, 'This conversation will remain in Archived.')
      : null,
  );
}

export async function continueConversation(
  desktop: Pick<DesktopAPI, 'dialog'>,
  source: CodexSessionRecord,
  requests: CodexResumeRequests,
  expectedRequestId: string | null = requests.pendingRequestId(
    sessionKey(source),
  ) ?? null,
) {
  // This explicit action checks the latest run; the old window stays bound to
  // its own run for reading, reconnecting, input and termination.
  const key = sessionKey(source);
  const latest = await codexTargetAPI(source).get(source.id);
  const pending = requests.restore(latest);
  const reviewedRequestId = pending?.requestId || null;
  const changedRequest = () =>
    new Error(
      'The Codex continuation request changed in another window. Review the current session and request before continuing or resolving it.',
    );
  if (reviewedRequestId !== expectedRequestId) throw changedRequest();
  if (sessionCanEnd(latest) && !requests.hasPending(key)) return latest;
  if (!sessionCanContinue(latest) && !requests.hasPending(key))
    throw new Error(
      latest.continuation.reason || 'This conversation cannot be continued.',
    );
  const retrying = requests.hasPending(key);
  const answer = await desktop.dialog({
    title: 'Continue Conversation?',
    message: continueConfirmationMessage(latest, retrying, pending),
    buttons: [
      { label: 'Cancel', value: 'cancel', cancel: true },
      { label: 'Continue', value: 'continue', default: true },
    ],
  });
  if (answer?.button !== 'continue') return null;
  if ((requests.restore(latest)?.requestId || null) !== reviewedRequestId)
    throw changedRequest();
  const result = await requests.resume(latest);
  if (!retrying && !sessionCanEnd(result))
    throw new Error(
      result.reason ||
        'The new run could not start. The previous run is unchanged; choose Continue to try again.',
    );
  return result;
}
