import type { useBrowserPushSubscription } from './useBrowserPushSubscription';

const permissionLabels = {
  default: 'Not decided',
  denied: 'Blocked',
  granted: 'Allowed',
  unsupported: 'Unavailable',
};

export function BrowserPushDeviceStatus({
  permission,
  browserSubscribed,
  own,
  confirmed,
  binding,
  matches,
}: Pick<
  ReturnType<typeof useBrowserPushSubscription>,
  | 'permission'
  | 'browserSubscribed'
  | 'own'
  | 'confirmed'
  | 'binding'
  | 'matches'
>) {
  return (
    <>
      <dl className="info-list notification-device-status">
        <dt>Browser permission</dt>
        <dd>{permissionLabels[permission]}</dd>
        <dt>Browser subscription</dt>
        <dd>
          {browserSubscribed
            ? 'Present in this browser context'
            : 'Not subscribed'}
        </dd>
        <dt>Server delivery</dt>
        <dd>
          {own?.status === 'expired'
            ? 'Subscription expired'
            : confirmed
              ? own?.enabled
                ? 'Enabled'
                : 'Disabled'
              : 'No confirmed matching registration'}
        </dd>
      </dl>
      {permission === 'denied' && (
        <p>
          Browser permission denied. AXV cannot change this permission; review
          browser or OS settings.
        </p>
      )}
      {binding && !matches && (
        <p role="alert">
          The notification store, origin, sending key or browser subscription
          changed. AXV has not adopted this browser subscription. Unsubscribe
          this browser, then explicitly subscribe again.
        </p>
      )}
      {(browserSubscribed || binding) && !confirmed && matches && (
        <p role="status">
          The browser and server registration do not match. Remove this browser
          subscription before enrolling again.
        </p>
      )}
      {browserSubscribed && !binding && (
        <p role="alert">
          This browser has an unrecognized subscription. Unsubscribe it
          explicitly before enrolling.
        </p>
      )}
      {own?.status === 'expired' && (
        <p>
          The push service retired this browser registration. Unsubscribe this
          browser, then explicitly subscribe again.
        </p>
      )}
    </>
  );
}
