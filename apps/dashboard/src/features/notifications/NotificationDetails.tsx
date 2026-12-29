import { useCallback } from 'react';
import type { RefObject } from 'react';
import { Button, IconButton } from '@cofy-x/axv-nextstep';
import type { DesktopAPI } from '@cofy-x/axv-nextstep';
import { formatDateTime } from '../../shared/format/date';
import {
  openCodexSessionTarget,
  openWorkflows,
} from '../../shared/desktop/app-launchers';
import { notificationsAPI } from './api';
import { PushDeliveryDetails } from './PushDeliveryDetails';
import { deliveryExplanation, deliveryLabel, kindLabel } from './presentation';
import { useNotificationResource } from './useNotificationResource';
import type { NotificationReference, NotificationTarget } from './types';

export function TargetIdentity({ target }: { target: NotificationTarget }) {
  return (
    <dl className="info-list notification-identity">
      {Object.entries(target)
        .filter(([, value]) => value !== undefined && value !== '')
        .map(([key, value]) => (
          <div key={key}>
            <dt>
              {(
                {
                  kind: 'Work',
                  storeId: 'Source store',
                  sessionId: 'Session',
                  runId: 'Run',
                  threadId: 'Conversation',
                  turnId: 'Turn',
                  eventId: 'Event',
                  hostId: 'Host',
                  machineId: 'VM',
                  machineName: 'VM name',
                  projectId: 'Project',
                  taskId: 'Task',
                  attemptId: 'Attempt',
                  repository: 'Repository',
                  pullRequest: 'Pull request',
                } as Record<string, string>
              )[key] || key}
            </dt>
            <dd>{value}</dd>
          </div>
        ))}
    </dl>
  );
}

export function NotificationDetails({
  reference,
  active,
  desktop,
  headingRef,
  onBack,
}: {
  reference: NotificationReference;
  active: boolean;
  desktop: DesktopAPI;
  headingRef: RefObject<HTMLHeadingElement | null>;
  onBack: (button: HTMLButtonElement) => void;
}) {
  const { storeId, notificationId } = reference;
  const read = useCallback(
    (signal: AbortSignal) =>
      notificationsAPI.detail({ storeId, notificationId }, signal),
    [storeId, notificationId],
  );
  const resource = useNotificationResource(read, active, 5000);
  const detail = resource.value;
  return (
    <section aria-label="Notification details" className="notification-details">
      <div className="notification-heading">
        <IconButton
          icon="back"
          label="Back to History"
          disabled={!active}
          onClick={(event) => onBack(event.currentTarget)}
        />
        <h2 tabIndex={-1} ref={headingRef}>
          Notification details
        </h2>
        <IconButton
          icon="refresh"
          label="Refresh details"
          disabled={!active || resource.loading}
          onClick={resource.refresh}
        />
      </div>
      {resource.error && <p role="alert">{resource.error}</p>}
      {!detail && !resource.error && <p role="status">Loading notification…</p>}
      {detail && (
        <>
          <h3>{kindLabel(detail.event.kind)}</h3>
          <time className="notification-note" dateTime={detail.event.createdAt}>
            {formatDateTime(detail.event.createdAt)}
          </time>
          <p>
            {resource.error
              ? 'The original event could not be verified. Its recorded identity is retained.'
              : !detail.resolution.available
                ? 'The original work is unavailable. AXV will keep this recorded identity.'
                : !detail.resolution.current
                  ? 'This event is stale. Open the original work to inspect its current state.'
                  : 'The original event is still current.'}
          </p>
          <div className="app-actions">
            {detail.event.target.kind === 'codex' &&
              detail.event.target.sessionId &&
              detail.event.target.runId && (
                <Button
                  primary
                  disabled={
                    !active || !!resource.error || !detail.resolution.available
                  }
                  onClick={() => {
                    const target = detail.event.target;
                    openCodexSessionTarget(desktop, {
                      sessionId: target.sessionId!,
                      runId: target.runId!,
                      hostId: target.hostId,
                      machineId: target.machineId,
                      machineName: target.machineName,
                    });
                  }}
                >
                  {detail.event.target.machineId
                    ? `Open VM Codex (${detail.event.target.machineName || detail.event.target.machineId})`
                    : 'Open Codex session'}
                </Button>
              )}
            {detail.event.target.kind === 'workflow' &&
              detail.event.target.runId && (
                <Button
                  primary
                  disabled={
                    !active || !!resource.error || !detail.resolution.available
                  }
                  onClick={() =>
                    openWorkflows(desktop, {
                      runId: detail.event.target.runId!,
                    })
                  }
                >
                  Inspect workflow run
                </Button>
              )}
            {detail.event.target.kind === 'github_review' && (
              <Button
                primary
                disabled={
                  !active || !!resource.error || !detail.resolution.available
                }
                onClick={() => desktop.openApp('github-review')}
              >
                Open GitHub Review
              </Button>
            )}
            <Button
              primary={
                detail.event.target.kind !== 'codex' &&
                detail.event.target.kind !== 'workflow' &&
                detail.event.target.kind !== 'github_review'
              }
              disabled={
                !active || !!resource.error || !detail.resolution.available
              }
              onClick={() =>
                desktop.openApp('notification-work', {
                  storeId: reference.storeId,
                  notificationId: reference.notificationId,
                })
              }
            >
              Open original work
            </Button>
          </div>
          <details>
            <summary>Recorded identity</summary>
            <TargetIdentity target={detail.event.target} />
          </details>
          <div className="notification-delivery">
            <h3>Delivery</h3>
            <p>{deliveryLabel(detail.event)}</p>
            {deliveryExplanation(detail.event) && (
              <p>{deliveryExplanation(detail.event)}</p>
            )}
            <p className="notification-note">
              Delivery attempts: {detail.event.attempts}
              {detail.event.nextAttemptAt && (
                <>
                  {' '}
                  · Next check:{' '}
                  <time dateTime={detail.event.nextAttemptAt}>
                    {formatDateTime(detail.event.nextAttemptAt)}
                  </time>
                </>
              )}
            </p>
            <PushDeliveryDetails deliveries={detail.event.pushDeliveries} />
          </div>
        </>
      )}
    </section>
  );
}
