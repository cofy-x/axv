import { useLayoutEffect, useRef, useState } from 'react';
import { Button, IconButton } from '@cofy-x/axv-nextstep';
import { canTransferWindowFocus } from '../../shared/desktop/focus-transfer';
import { useBrowserPushSubscription } from './useBrowserPushSubscription';
import { BrowserPushForm } from './BrowserPushForm';
import { BrowserPushDeviceStatus } from './BrowserPushDeviceStatus';

export function BrowserPushPanel({ active }: { active: boolean }) {
  const subscription = useBrowserPushSubscription(active);
  const {
    snapshot,
    binding,
    browserSubscribed,
    permission,
    own,
    confirmed,
    editable,
    disabled,
    serverDisabled,
    loading,
    busy,
    error,
    message,
    environment,
    refresh,
  } = subscription;
  const [options, setOptions] = useState({
    contact: '',
    label: 'Personal browser',
    eventTypes: [
      'agent_waiting_approval',
      'agent_waiting_input',
      'agent_failed',
      'agent_interrupted',
      'task_failed',
      'task_interrupted',
      'task_unknown',
      'github_review_findings',
    ],
  });
  const heading = useRef<HTMLHeadingElement>(null);
  const focusChange = useRef<{
    source: HTMLButtonElement;
    editable: boolean;
  }>(null);
  useLayoutEffect(() => {
    if (active && (loading || busy)) return;
    const change = focusChange.current;
    focusChange.current = null;
    if (
      active &&
      change?.editable === editable &&
      canTransferWindowFocus(heading.current, change.source)
    )
      heading.current?.focus();
  }, [active, busy, editable, loading]);

  function change(
    action: 'subscribe' | 'test' | 'disable' | 'unsubscribe',
    source?: HTMLButtonElement,
  ) {
    return subscription.change(action, options, () => {
      if (source && (action === 'subscribe' || action === 'unsubscribe')) {
        source.focus({ preventScroll: true });
        focusChange.current = { source, editable: action === 'unsubscribe' };
      }
    });
  }

  return (
    <section aria-label="This browser notifications">
      <div className="notification-heading">
        <h2 ref={heading} tabIndex={-1}>
          Browser alerts
        </h2>
        <IconButton
          icon="refresh"
          label="Refresh browser state"
          disabled={disabled}
          onClick={() => void refresh()}
        />
      </div>
      {editable && (
        <p>
          Subscribe in the browser or installed AXV app that should receive
          alerts.
        </p>
      )}
      {environment && <p role="status">{environment}</p>}
      <BrowserPushDeviceStatus {...subscription} />
      {snapshot?.error && (
        <p role="alert">
          Web Push delivery needs attention. Review this browser registration
          and History.
        </p>
      )}
      {error && (
        <p className="notification-error" role="alert">
          {error}
        </p>
      )}
      {message && <p role="status">{message}</p>}
      {loading && <p role="status">Reading browser notification state…</p>}
      <BrowserPushForm
        editable={editable}
        serverDisabled={serverDisabled}
        snapshot={snapshot}
        options={options}
        setOptions={setOptions}
        canSubscribe={!environment && permission !== 'denied'}
        subscribing={busy === 'subscribe'}
        onSubscribe={(source) => void change('subscribe', source)}
      />
      <div
        className="app-actions notification-browser-actions"
        hidden={editable}
      >
        <Button
          disabled={
            serverDisabled ||
            !confirmed ||
            !own?.enabled ||
            !browserSubscribed ||
            permission !== 'granted'
          }
          onClick={() => void change('test')}
        >
          Test this browser
        </Button>
        <Button
          disabled={serverDisabled || !confirmed || !own?.enabled}
          onClick={() => void change('disable')}
        >
          Disable server delivery
        </Button>
        <Button
          disabled={disabled || (!binding && !browserSubscribed)}
          onClick={(event) => void change('unsubscribe', event.currentTarget)}
        >
          Unsubscribe this browser
        </Button>
      </div>
      {confirmed && !own?.enabled && (
        <p>
          To enable delivery again, unsubscribe this browser and explicitly
          subscribe again.
        </p>
      )}
      <details className="notification-delivery">
        <summary>About browser alerts</summary>
        <p className="notification-note">
          Browser alerts work independently of Pocket Alert. They contain a
          short status and a reference to the original event. This browser can
          receive alerts while disconnected from AXV. Reopening the original
          work requires authorization and connectivity.
        </p>
        <p className="notification-note">
          Alerts expire. Stopping AXV postpones sends. Disabling server delivery
          leaves browser permission in place. Queued alerts may still arrive.
        </p>
      </details>
    </section>
  );
}
