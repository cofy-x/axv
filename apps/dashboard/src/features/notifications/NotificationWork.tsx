import './notifications.css';
import { codexSessions } from '../../shared/domains/codex/session-api';
import { useCallback } from 'react';
import { Button, StatusBar } from '@cofy-x/axv-nextstep';
import type { AppWindowProps } from '@cofy-x/axv-nextstep';
import {
  openCodexSession,
  openWorkflows,
} from '../../shared/desktop/app-launchers';
import {
  readVMTaskLog,
  vmTasksAPI,
} from '../../shared/domains/projects/vm-task-api';
import { notificationsAPI } from './api';
import { TargetIdentity } from './NotificationDetails';
import { kindLabel } from './presentation';
import { useNotificationResource } from './useNotificationResource';

export function NotificationWork({
  window,
  desktop,
  interactive = true,
}: AppWindowProps) {
  const storeId = window.params.storeId || '';
  const notificationId = window.params.notificationId || '';
  const read = useCallback(
    async (signal: AbortSignal) => {
      const detail = await notificationsAPI.detail(
        { storeId, notificationId },
        signal,
      );
      const target = detail.event.target;
      if (!detail.resolution.available) return { detail, unavailable: true };
      if (
        Object.keys({ ...target, ...detail.resolution.target }).some(
          (key) =>
            target[key as keyof typeof target] !==
            detail.resolution.target[key as keyof typeof target],
        )
      )
        throw new Error('Original work identity changed.');
      if (target.kind === 'codex' && target.sessionId && target.runId) {
        const vm =
          target.machineId && target.hostId
            ? {
                hostId: target.hostId,
                machineId: target.machineId,
                machineName: target.machineName || target.machineId,
              }
            : null;
        const session = await codexSessions(vm).getRun(
          target.sessionId,
          target.runId,
          signal,
        );
        if (session.id !== target.sessionId || session.runId !== target.runId)
          throw new Error('Original run identity changed.');
        return { detail, session };
      }
      if (
        target.kind === 'task' &&
        target.projectId &&
        target.hostId &&
        target.taskId &&
        target.attemptId
      ) {
        const result = await vmTasksAPI.get(
          target.projectId,
          target.hostId,
          target.taskId,
          signal,
        );
        const attempt = result.attempts.find(
          (item) => item.id === target.attemptId,
        );
        if (
          result.task.id !== target.taskId ||
          result.task.hostId !== target.hostId ||
          result.task.projectId !== target.projectId ||
          !attempt
        )
          return { detail, unavailable: true };
        const log = await readVMTaskLog(
          target.projectId,
          target.hostId,
          target.taskId,
          target.attemptId,
          signal,
        );
        return { detail, attempt, log };
      }
      if (target.kind === 'workflow' && target.runId)
        return { detail, workflow: { runId: target.runId } };
      if (target.kind === 'github_review' && target.repository) {
        return {
          detail,
          githubReview: {
            repository: target.repository,
            pullRequest: target.pullRequest,
          },
        };
      }
      return { detail, unavailable: true };
    },
    [storeId, notificationId],
  );
  const resource = useNotificationResource(read, interactive);
  const value = resource.value;
  return (
    <div className="notifications-app">
      <div className="app-pad notifications-work-content">
        <div className="notification-heading">
          <h2>Original work</h2>
          <Button
            disabled={!interactive || resource.loading}
            onClick={resource.refresh}
          >
            Refresh
          </Button>
        </div>
        <p className="fine-print">
          Read-only inspection of the recorded run or task attempt.
        </p>
        {resource.error && (
          <p className="notification-error" role="alert">
            {resource.error} Retained information may be stale.
          </p>
        )}
        {!value && !resource.error && (
          <p role="status">Resolving original work…</p>
        )}
        {value && (
          <>
            <p>
              <strong>{kindLabel(value.detail.event.kind)}</strong>
            </p>
            {!value.detail.resolution.current && (
              <p className="notification-error">
                This notification is stale. Its recorded identity is preserved.
              </p>
            )}
            {value.unavailable && (
              <p role="alert">
                The original work is unavailable. No newer run or attempt will
                be opened in its place.
              </p>
            )}
            {value.session && (
              <>
                <dl className="info-list">
                  <dt>Session</dt>
                  <dd>{value.session.title}</dd>
                  {value.session.machineId && (
                    <>
                      <dt>Target</dt>
                      <dd>
                        VM ·{' '}
                        {value.session.machineName || value.session.machineId}
                      </dd>
                    </>
                  )}
                  <dt>Process</dt>
                  <dd>{value.session.status}</dd>
                  <dt>Last inspected activity</dt>
                  <dd>{value.session.activity?.state || 'Unknown'}</dd>
                </dl>
                <div className="app-actions">
                  <Button
                    primary
                    disabled={!interactive}
                    onClick={() => openCodexSession(desktop, value.session!)}
                  >
                    Open Codex session
                  </Button>
                </div>
              </>
            )}
            {value.workflow && (
              <Button
                primary
                disabled={!interactive}
                onClick={() => openWorkflows(desktop, value.workflow!)}
              >
                Inspect workflow run
              </Button>
            )}
            {value.githubReview && (
              <>
                <dl className="info-list">
                  <dt>Repository</dt>
                  <dd>{value.githubReview.repository}</dd>
                  {value.githubReview.pullRequest && (
                    <>
                      <dt>Pull request</dt>
                      <dd>#{value.githubReview.pullRequest}</dd>
                    </>
                  )}
                </dl>
                <div className="app-actions">
                  <Button
                    primary
                    disabled={!interactive}
                    onClick={() => desktop.openApp('github-review')}
                  >
                    Open GitHub Review
                  </Button>
                </div>
              </>
            )}
            {value.attempt && (
              <dl className="info-list">
                <dt>Attempt state</dt>
                <dd>{value.attempt.status}</dd>
                <dt>Attempt number</dt>
                <dd>{value.attempt.number}</dd>
                {value.attempt.exitCode !== undefined && (
                  <>
                    <dt>Exit code</dt>
                    <dd>{value.attempt.exitCode}</dd>
                  </>
                )}
              </dl>
            )}
            <details open>
              <summary>Recorded identity</summary>
              <TargetIdentity target={value.detail.event.target} />
            </details>
            {value.log && (
              <>
                <h3>Original attempt output</h3>
                <pre
                  className="notification-task-output"
                  aria-label="Original attempt output"
                  tabIndex={interactive ? 0 : -1}
                >
                  {value.log.text || 'No output recorded.'}
                </pre>
                {value.log.nextOffset < value.log.logBytes && (
                  <p className="fine-print">
                    Showing the first page of recorded output.
                  </p>
                )}
              </>
            )}
          </>
        )}
      </div>
      <StatusBar>Read-only · Original work identity</StatusBar>
    </div>
  );
}
