import { Button, Checkbox, Field } from '@cofy-x/axv-nextstep';
import { notificationKinds } from './types';
import type { BrowserPushOptions } from './browser-push-operations';
import type { PushSnapshot } from './webpush';

export function BrowserPushForm({
  editable,
  serverDisabled,
  snapshot,
  options,
  setOptions,
  canSubscribe,
  subscribing,
  onSubscribe,
}: {
  editable: boolean;
  serverDisabled: boolean;
  snapshot?: PushSnapshot;
  options: BrowserPushOptions;
  setOptions: (value: BrowserPushOptions) => void;
  canSubscribe: boolean;
  subscribing: boolean;
  onSubscribe: (source: HTMLButtonElement) => void;
}) {
  const { label, contact, eventTypes } = options;
  return (
    <fieldset hidden={!editable} disabled={serverDisabled || !editable}>
      <legend>Subscribe this browser</legend>
      <Field
        label="Device label"
        value={label}
        autoComplete="off"
        onChange={(event) =>
          setOptions({ ...options, label: event.target.value })
        }
      />
      <Field
        label="Push service contact"
        value={snapshot?.contact || contact}
        disabled={!!snapshot?.publicKey}
        placeholder="mailto:you@example.com"
        autoComplete="off"
        onChange={(event) =>
          setOptions({ ...options, contact: event.target.value })
        }
      />
      <p className="notification-note">
        Push services receive this public email or HTTPS contact in the
        authentication token. Changing it requires sending-key rotation on the
        AXV host and a new subscription.
      </p>
      <fieldset className="notification-event-options">
        <legend>Notify this browser about</legend>
        {notificationKinds.map(([kind, text]) => (
          <Checkbox
            key={kind}
            label={text}
            checked={eventTypes.includes(kind)}
            onChange={(event) =>
              setOptions({
                ...options,
                eventTypes: event.target.checked
                  ? [...eventTypes, kind]
                  : eventTypes.filter((value) => value !== kind),
              })
            }
          />
        ))}
      </fieldset>
      <div className="notification-browser-actions">
        <Button
          primary
          disabled={
            !canSubscribe ||
            !eventTypes.length ||
            (!snapshot?.publicKey && !contact.trim())
          }
          onClick={(event) => onSubscribe(event.currentTarget)}
        >
          {subscribing ? 'Subscribing…' : 'Subscribe this browser'}
        </Button>
      </div>
    </fieldset>
  );
}
