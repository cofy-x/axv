import { formatDateTime } from '../../shared/format/date';
import { pushDeliveryLabel } from './presentation';
import type { PushDelivery } from './types';

export function PushDeliveryDetails({
  deliveries,
}: {
  deliveries?: PushDelivery[];
}) {
  if (!deliveries?.length) return null;
  return (
    <>
      {deliveries.some((delivery) => delivery.status === 'accepted') && (
        <p className="notification-note">
          Push service acceptance records the provider response. Device display
          and reading remain unverified.
        </p>
      )}
      <ul
        aria-label="Web Push delivery history"
        className="notification-push-deliveries"
      >
        {deliveries.map((delivery) => (
          <li key={`${delivery.subscriptionId}:${delivery.keyId}`}>
            <strong>Web Push: {pushDeliveryLabel(delivery.status)}</strong>
            <details>
              <summary>Browser delivery details</summary>
              <dl className="info-list">
                <dt>Registration</dt>
                <dd>
                  <code>{delivery.subscriptionId}</code>
                </dd>
                <dt>Sending key</dt>
                <dd>
                  <code>{delivery.keyId}</code>
                </dd>
                <dt>Attempts</dt>
                <dd>{delivery.attempts}</dd>
                <dt>Expires</dt>
                <dd>
                  <time dateTime={delivery.expiresAt}>
                    {formatDateTime(delivery.expiresAt)}
                  </time>
                </dd>
                {delivery.nextAttemptAt && (
                  <>
                    <dt>Next attempt</dt>
                    <dd>
                      <time dateTime={delivery.nextAttemptAt}>
                        {formatDateTime(delivery.nextAttemptAt)}
                      </time>
                    </dd>
                  </>
                )}
              </dl>
              {delivery.status === 'uncertain' && (
                <p>
                  A previous request may have been accepted. A scheduled retry
                  can display a duplicate; delivery is best-effort.
                </p>
              )}
              {delivery.status === 'expired' && (
                <p>
                  {delivery.error === 'subscription_expired'
                    ? 'The push service retired this browser subscription. Unsubscribe and explicitly subscribe again.'
                    : 'The finite delivery window elapsed. AXV will not retry this alert.'}
                </p>
              )}
              {delivery.error && (
                <p>
                  Review this browser’s registration and delivery settings.
                  Provider response details are not exposed.
                </p>
              )}
            </details>
          </li>
        ))}
      </ul>
    </>
  );
}
