import type { DesktopAPI } from '@cofy-x/axv-nextstep';
import { formatDateTime } from '../format/date';
import {
  sessionCanContinue,
  sessionCanEnd,
  sessionKey,
  sessionTitle,
} from '../domains/codex/api';
import type { CodexSessionRecord } from '../domains/codex/api';
import type { CodexResumeRequests } from '../domains/codex/continuation-requests';
import { codexTargetAPI } from '../domains/codex/session-api';

function ContinuationMessage({
  session,
  pendingRunId,
}: {
  session: CodexSessionRecord;
  pendingRunId?: string;
}) {
  return (
    <div className="codex-session-details">
      <p>
        {pendingRunId
          ? 'Retry the previous continuation request. AXV will resolve that request before starting another run.'
          : 'Start a new Codex process with the same saved history. The previous run is not restarted.'}
      </p>
      <dl className="info-list">
        <dt>Name</dt>
        <dd>{sessionTitle(session)}</dd>
        <dt>Project</dt>
        <dd>
          <code>{session.projectPath}</code>
        </dd>
        <dt>Previous run</dt>
        <dd>
          <code>{pendingRunId || session.runId}</code>
        </dd>
        <dt>{pendingRunId ? 'Latest run started' : 'Previous run started'}</dt>
        <dd>{formatDateTime(session.createdAt)}</dd>
        <dt>Conversation</dt>
        <dd>
          <code>{session.conversationId || 'Not identified'}</code>
        </dd>
      </dl>
      {session.archivedAt && <p>This conversation will remain in Archived.</p>}
    </div>
  );
}

export async function continueConversation(
  desktop: Pick<DesktopAPI, 'dialog'>,
  source: CodexSessionRecord,
  requests: CodexResumeRequests,
  expectedRequestId: string | null = requests.pending(sessionKey(source))
    ?.requestId ?? null,
) {
  // This explicit action checks the latest run; the old window stays bound to
  // its own run for reading, reconnecting, input and termination.
  const key = sessionKey(source);
  const latest = await codexTargetAPI(source).get(source.id);
  if (sessionKey(latest) !== key)
    throw new Error(
      'The host returned a different conversation. Refresh the session list before continuing.',
    );
  const pending = requests.pending(key);
  const reviewedRequestId = pending?.requestId || null;
  const changedRequest = () =>
    new Error(
      'The Codex continuation request changed in another window. Review the current session and request before continuing or resolving it.',
    );
  if (reviewedRequestId !== expectedRequestId) throw changedRequest();
  if (sessionCanEnd(latest) && !pending) return latest;
  if (!sessionCanContinue(latest) && !pending)
    throw new Error(
      latest.continuation.reason || 'This conversation cannot be continued.',
    );
  const answer = await desktop.dialog({
    title: 'Continue Conversation?',
    message: (
      <ContinuationMessage
        session={latest}
        pendingRunId={pending?.expectedRunId}
      />
    ),
    buttons: [
      { label: 'Cancel', value: 'cancel', cancel: true },
      { label: 'Continue', value: 'continue', default: true },
    ],
  });
  if (answer?.button !== 'continue') return null;
  if ((requests.pending(key)?.requestId || null) !== reviewedRequestId)
    throw changedRequest();
  const result = await requests.resume(latest);
  if (!pending && !sessionCanEnd(result))
    throw new Error(
      result.reason ||
        'The new run could not start. The previous run is unchanged; choose Continue to try again.',
    );
  return result;
}
