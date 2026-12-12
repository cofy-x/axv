import { desktopDatabase } from '../../api/desktop';
import { APIError } from '../../api/http';
import { isVMSession, sessionKey } from './api';
import type { CodexSessionRecord } from './api';
import { codexTargetAPI } from './session-api';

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
  readonly requestId: string;
  readonly expectedRunId: string;
}

/** Each view keeps the original request until the host confirms or definitively refuses it. */
export class CodexResumeRequests {
  private readonly states = new Map<
    string,
    {
      request: ResumeRequest;
      sending?: Promise<CodexSessionRecord>;
    }
  >();

  constructor(private readonly databaseId?: string) {}

  pending(key: string) {
    return this.states.get(key)?.request;
  }

  resume(session: CodexSessionRecord) {
    const key = sessionKey(session);
    const state = this.states.get(key);
    if (state?.sending) return state.sending;
    const request = state?.request ?? {
      requestId: crypto.randomUUID(),
      expectedRunId: session.runId,
    };
    // Publish the promise before transport setup, which can synchronously re-enter resume.
    let complete!: (
      result: CodexSessionRecord | PromiseLike<CodexSessionRecord>,
    ) => void;
    const promise = new Promise<CodexSessionRecord>((resolve) => {
      complete = resolve;
    });
    this.states.set(key, { request, sending: promise });
    complete(this.send(session, key, request));
    return promise;
  }

  private async send(
    session: CodexSessionRecord,
    key: string,
    request: ResumeRequest,
  ) {
    const api = codexTargetAPI(session);
    try {
      const result = await (!isVMSession(session) && this.databaseId
        ? api.resume(
            session.id,
            request.requestId,
            request.expectedRunId,
            this.databaseId,
          )
        : api.resume(session.id, request.requestId, request.expectedRunId));
      desktopDatabase.assertUnchanged();
      if (
        result.id !== session.id ||
        !result.runId ||
        result.runId === request.expectedRunId
      )
        throw new Error(
          'The host did not confirm a new run for this conversation. Retry the same continuation request.',
        );
      this.states.delete(key);
      return result;
    } catch (error) {
      if (launchRejectedBeforeStart(error)) this.states.delete(key);
      else this.states.set(key, { request });
      throw error;
    }
  }
}
