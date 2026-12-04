import { useCallback, useEffect, useRef, useState } from 'react';
import {
  browserPushSubscription,
  pushBindingMatches,
  pushEnvironment,
  pushSubscriptionFingerprint,
  pushSubscriptionKey,
  readBrowserPushBinding,
  webPushAPI,
  webPushError,
  writeBrowserPushBinding,
} from './webpush';
import type { BrowserPushBinding, PushSnapshot } from './webpush';
import {
  subscribeBrowser,
  unsubscribeBrowser,
  updateBrowserDelivery,
} from './browser-push-operations';
import type { BrowserPushOptions } from './browser-push-operations';

interface BrowserState {
  snapshot?: PushSnapshot;
  binding?: BrowserPushBinding;
  browserSubscribed: boolean;
  permission: NotificationPermission | 'unsupported';
  fingerprint?: string;
  applicationKey?: string;
}

export function browserPushRegistration(state: BrowserState, origin: string) {
  const { binding, snapshot } = state;
  const sameScope =
    !!snapshot &&
    !!binding &&
    binding.origin === origin &&
    binding.storeId === snapshot.storeId &&
    binding.keyId === snapshot.keyId;
  const matches = !!snapshot && pushBindingMatches(binding, snapshot, origin);
  const own =
    sameScope && binding
      ? snapshot?.subscriptions.find(
          (value) =>
            value.installationId === binding.installationId &&
            value.origin === binding.origin &&
            (!binding.subscriptionId || value.id === binding.subscriptionId),
        )
      : undefined;
  const confirmed =
    state.browserSubscribed &&
    matches &&
    !!own &&
    !!binding?.subscriptionId &&
    own.id === binding.subscriptionId &&
    !!own.fingerprint &&
    own.fingerprint === state.fingerprint &&
    !!snapshot?.publicKey &&
    snapshot.publicKey === state.applicationKey;
  return { matches, own, confirmed };
}

export function useBrowserPushSubscription(active: boolean) {
  const [state, setState] = useState<BrowserState>({
    browserSubscribed: false,
    permission: 'unsupported',
  });
  const [loading, setLoading] = useState(true);
  const [serverReady, setServerReady] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const pending = useRef<AbortController | null>(null);
  const generation = useRef(0);
  const environment = pushEnvironment();

  const refresh = useCallback(async () => {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    const current = ++generation.current;
    setLoading(true);
    try {
      const signal = AbortSignal.any([
        controller.signal,
        AbortSignal.timeout(15000),
      ]);
      const server = webPushAPI.snapshot(signal).then(
        (value) => ({ ok: true as const, value }),
        (cause) => ({ ok: false as const, cause: cause as unknown }),
      );
      let binding = !('indexedDB' in globalThis)
        ? undefined
        : await readBrowserPushBinding();
      const browser =
        'serviceWorker' in navigator && 'PushManager' in globalThis
          ? await browserPushSubscription()
          : { subscription: null };
      const fingerprint = browser.subscription
        ? await pushSubscriptionFingerprint(browser.subscription)
        : undefined;
      const applicationKey = browser.subscription
        ? pushSubscriptionKey(browser.subscription)
        : undefined;
      const result = await server;
      if (current !== generation.current || controller.signal.aborted) return;
      const local = {
        binding,
        fingerprint,
        applicationKey,
        browserSubscribed: !!browser.subscription,
        permission:
          'Notification' in globalThis
            ? Notification.permission
            : ('unsupported' as const),
      };
      if (!result.ok) {
        setState((previous) => ({ ...previous, ...local }));
        setServerReady(false);
        setError(webPushError(result.cause));
        return;
      }
      const snapshot = result.value;
      if (
        !snapshot.storeId ||
        !Number.isSafeInteger(snapshot.revision) ||
        snapshot.revision < 0 ||
        !Array.isArray(snapshot.subscriptions)
      )
        throw new Error('Invalid push configuration.');
      if (
        binding &&
        !binding.needsReview &&
        !browserPushRegistration({ ...local, snapshot }, location.origin)
          .confirmed
      ) {
        const invalidated = { ...binding, needsReview: true };
        await writeBrowserPushBinding(binding, invalidated);
        binding = invalidated;
      }
      if (current !== generation.current || controller.signal.aborted) return;
      setState({ ...local, binding, snapshot });
      setServerReady(true);
      setError('');
    } catch (cause) {
      if (current === generation.current && !controller.signal.aborted)
        setError(webPushError(cause));
    } finally {
      if (current === generation.current) {
        pending.current = null;
        setLoading(false);
      }
    }
  }, []);

  const cancel = useCallback(() => {
    generation.current++;
    pending.current?.abort();
    pending.current = null;
    setBusy('');
  }, []);

  useEffect(() => {
    if (!active) return;
    void refresh();
    const focused = () => {
      void refresh();
    };
    globalThis.addEventListener('focus', focused);
    return () => {
      cancel();
      globalThis.removeEventListener('focus', focused);
    };
  }, [active, refresh, cancel]);

  const { snapshot, binding, browserSubscribed, permission } = state;
  const { matches, own, confirmed } = browserPushRegistration(
    state,
    location.origin,
  );
  const editable = !binding && !browserSubscribed;

  async function change(
    action: 'subscribe' | 'test' | 'disable' | 'unsubscribe',
    options: BrowserPushOptions,
    onStart?: () => void,
  ) {
    if (
      !active ||
      pending.current ||
      (action !== 'unsubscribe' && (!snapshot || !serverReady))
    )
      return;
    onStart?.();
    const controller = new AbortController();
    pending.current = controller;
    const current = ++generation.current;
    const signal = AbortSignal.any([
      controller.signal,
      AbortSignal.timeout(30000),
    ]);
    setBusy(action);
    setError('');
    setMessage('');
    try {
      if (action === 'subscribe') {
        if (environment || !editable || !snapshot) return;
        const message = await subscribeBrowser(snapshot, options, signal);
        if (current === generation.current) setMessage(message);
      } else if (action === 'unsubscribe') {
        const message = await unsubscribeBrowser(
          binding,
          serverReady ? snapshot : undefined,
          own,
          signal,
        );
        if (current === generation.current) setMessage(message);
      } else if (confirmed && own && binding && snapshot) {
        const message = await updateBrowserDelivery(
          action,
          binding,
          snapshot,
          own,
          signal,
        );
        if (current === generation.current) setMessage(message);
      }
    } catch (cause) {
      if (current === generation.current && !controller.signal.aborted)
        setError(webPushError(cause));
    } finally {
      if (current === generation.current) {
        pending.current = null;
        setBusy('');
        void refresh();
      }
    }
  }

  const disabled = !active || loading || !!busy;
  const serverDisabled = disabled || !snapshot || !serverReady;
  return {
    snapshot,
    binding,
    browserSubscribed,
    permission,
    environment,
    matches,
    own,
    confirmed,
    editable,
    disabled,
    serverDisabled,
    loading,
    busy,
    error,
    message,
    refresh,
    change,
  };
}
