import { Button } from '@cofy-x/axv-nextstep';
import type { RecoveryRecord } from './vm-task-requests';

const shellLabel = (argv: string[]) =>
  argv[0] === '/bin/sh' && argv[1] === '-lc' && argv[2] !== undefined
    ? argv[2]
    : argv.join(' ');

interface VMTaskNoticesProps {
  interactive: boolean;
  busy: boolean;
  action: string;
  hasPending: boolean;
  error: string;
  pollError: string;
  connectionError: string;
  recoveryError: string;
  stale: boolean;
  recovery: RecoveryRecord;
  onReconnect: () => void;
  onReadRecovery: () => void;
  onDismissRecovery: (raw: string, corrupt: boolean) => void;
  onRecoverPending: (
    pendingRecovery: Extract<RecoveryRecord, { kind: 'pending' }>,
  ) => void;
}

export function VMTaskNotices({
  interactive,
  busy,
  action,
  hasPending,
  error,
  pollError,
  connectionError,
  recoveryError,
  stale,
  recovery,
  onReconnect,
  onReadRecovery,
  onDismissRecovery,
  onRecoverPending,
}: VMTaskNoticesProps) {
  return (
    <div className="vm-task-notices">
      {(error || pollError || connectionError || recoveryError) && (
        <p className="project-error" role="alert">
          {[error, pollError, connectionError, recoveryError]
            .filter(Boolean)
            .join(' ')}
        </p>
      )}
      {stale && (
        <p role="status">
          Last known task data. The current state could not be checked.
        </p>
      )}
      {connectionError && (
        <Button
          disabled={!interactive || busy || hasPending || !!recoveryError}
          onClick={onReconnect}
        >
          Reconnect VM
        </Button>
      )}
      {recovery.kind === 'unavailable' && (
        <Button disabled={!interactive || busy} onClick={onReadRecovery}>
          Check Recovery
        </Button>
      )}
      {recovery.kind === 'invalid' && (
        <Button
          disabled={!interactive || busy}
          onClick={() => onDismissRecovery(recovery.raw, true)}
        >
          Discard Recovery
        </Button>
      )}
      {recovery.kind === 'pending' && action !== 'submit' && (
        <section aria-label="Unconfirmed task submission">
          <p>Recover the original submission and its VM binding.</p>
          <div className="app-actions">
            <Button
              disabled={!interactive || busy}
              onClick={() => {
                if (interactive) onRecoverPending(recovery);
              }}
            >
              {action === 'recover' ? 'Recovering…' : 'Recover Submission'}
            </Button>
            <Button
              disabled={!interactive || busy}
              onClick={() => onDismissRecovery(recovery.raw, false)}
            >
              Dismiss Recovery
            </Button>
          </div>
          <details>
            <summary>Submission details</summary>
            <dl className="info-list">
              <dt>VM</dt>
              <dd>
                <code>{recovery.submission.binding.machineId}</code>
              </dd>
              <dt>Request ID</dt>
              <dd>
                <code>{recovery.submission.requestId}</code>
              </dd>
              {recovery.submission.taskId ? (
                <>
                  <dt>Task</dt>
                  <dd>
                    <code>{recovery.submission.taskId}</code>
                  </dd>
                </>
              ) : (
                <>
                  <dt>Command</dt>
                  <dd>
                    <code>
                      {shellLabel(recovery.submission.spec?.argv ?? [])}
                    </code>
                  </dd>
                </>
              )}
            </dl>
          </details>
        </section>
      )}
    </div>
  );
}
