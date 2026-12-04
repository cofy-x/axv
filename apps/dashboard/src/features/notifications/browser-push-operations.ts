import {
  browserPushSubscription,
  newPushInstallationId,
  pushApplicationKey,
  pushSubscriptionFingerprint,
  pushSubscriptionKey,
  pushWorkerPath,
  pushWorkerScope,
  readBrowserPushBinding,
  webPushAPI,
  writeBrowserPushBinding,
} from './webpush';
import type {
  BrowserPushBinding,
  PushSnapshot,
  PushSubscriptionState,
} from './webpush';

async function activated(
  registration: ServiceWorkerRegistration,
  signal: AbortSignal,
) {
  if (registration.active) return;
  const worker = registration.installing || registration.waiting;
  if (!worker) throw new Error('Notification worker unavailable.');
  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(
      () => done(new Error('Notification worker did not become ready.')),
      15000,
    );
    const changed = () => {
      if (worker.state === 'activated') done();
      else if (worker.state === 'redundant')
        done(new Error('Notification worker became unavailable.'));
    };
    const aborted = () => done(new Error('Notification setup cancelled.'));
    const done = (error?: Error) => {
      clearTimeout(timeout);
      worker.removeEventListener('statechange', changed);
      signal.removeEventListener('abort', aborted);
      if (error) reject(error);
      else resolve();
    };
    worker.addEventListener('statechange', changed);
    signal.addEventListener('abort', aborted, { once: true });
    if (signal.aborted) aborted();
    else changed();
  });
}

export interface BrowserPushOptions {
  contact: string;
  label: string;
  eventTypes: string[];
}

export async function subscribeBrowser(
  originalSnapshot: PushSnapshot,
  { contact, label, eventTypes }: BrowserPushOptions,
  signal: AbortSignal,
) {
  // Request permission before the first await, directly in the click handler.
  const permitted = await Notification.requestPermission();
  signal.throwIfAborted();
  if (permitted !== 'granted') {
    return permitted === 'denied'
      ? 'Browser permission denied. Change it in browser or OS settings before subscribing.'
      : 'Browser permission was not granted. Nothing was subscribed.';
  }
  if (!navigator.locks)
    throw new Error('Browser notification locking unavailable.');
  await navigator.locks.request(
    'axv-web-push-binding',
    { signal },
    async () => {
      if (
        (await readBrowserPushBinding()) ||
        (await browserPushSubscription()).subscription
      )
        throw new Error(
          'An existing browser subscription requires explicit removal.',
        );
      let reviewed = originalSnapshot;
      if (!reviewed.keyId || !reviewed.publicKey)
        reviewed = await webPushAPI.prepare(
          {
            storeId: reviewed.storeId,
            revision: reviewed.revision,
            contact,
          },
          signal,
        );
      signal.throwIfAborted();
      if (
        reviewed.storeId !== originalSnapshot.storeId ||
        !reviewed.keyId ||
        !reviewed.publicKey
      )
        throw new Error('Notification store changed.');
      const installationId = newPushInstallationId();
      const provisional: BrowserPushBinding = {
        version: 1,
        installationId,
        origin: location.origin,
        storeId: reviewed.storeId,
        keyId: reviewed.keyId,
        subscriptionId: '',
      };
      await writeBrowserPushBinding(undefined, provisional);
      const registration = await navigator.serviceWorker.register(
        pushWorkerPath,
        { scope: pushWorkerScope, updateViaCache: 'none' },
      );
      await activated(registration, signal);
      signal.throwIfAborted();
      const subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: pushApplicationKey(reviewed.publicKey),
      });
      const json = subscription.toJSON();
      if (!json.endpoint || !json.keys?.p256dh || !json.keys.auth)
        throw new Error('Browser returned an incomplete subscription.');
      const saved = await webPushAPI.subscribe(
        {
          storeId: reviewed.storeId,
          revision: reviewed.revision,
          keyId: reviewed.keyId,
          installationId,
          label,
          eventTypes,
          subscription: {
            endpoint: json.endpoint,
            keys: { p256dh: json.keys.p256dh, auth: json.keys.auth },
          },
        },
        signal,
      );
      signal.throwIfAborted();
      const registered = saved.subscriptions.find(
        (value) =>
          value.installationId === installationId &&
          value.origin === provisional.origin,
      );
      if (
        saved.storeId !== provisional.storeId ||
        saved.keyId !== provisional.keyId ||
        !registered?.enabled ||
        !/^[a-f0-9]{32}$/.test(registered.id)
      )
        throw new Error('Server did not confirm the reviewed registration.');
      await writeBrowserPushBinding(provisional, {
        ...provisional,
        subscriptionId: registered.id,
      });
    },
  );
  return 'Browser subscribed.';
}

export async function unsubscribeBrowser(
  binding: BrowserPushBinding | undefined,
  snapshot: PushSnapshot | undefined,
  own: PushSubscriptionState | undefined,
  signal: AbortSignal,
) {
  if (!navigator.locks)
    throw new Error('Browser notification locking unavailable.');
  return navigator.locks.request(
    'axv-web-push-binding',
    { signal },
    async () => {
      if (
        JSON.stringify(await readBrowserPushBinding()) !==
        JSON.stringify(binding)
      )
        throw new Error(
          'Browser registration changed. Refresh before removing it.',
        );
      // Browser removal must succeed before its server record is retired.
      const browser = await browserPushSubscription();
      if (browser.subscription && !(await browser.subscription.unsubscribe()))
        throw new Error('Browser did not confirm unsubscribe.');
      signal.throwIfAborted();
      if (!snapshot)
        return 'Browser subscription removed. The server registration could not be checked; reconnect and use Unsubscribe again to retire its saved record. Browser permission is unchanged.';
      if (binding && own) {
        const saved = await webPushAPI.unsubscribe(
          {
            storeId: snapshot.storeId,
            revision: snapshot.revision,
            keyId: binding.keyId,
            installationId: binding.installationId,
            subscriptionId: own.id,
          },
          signal,
        );
        if (
          saved.storeId !== snapshot.storeId ||
          saved.keyId !== binding.keyId ||
          saved.subscriptions.some((value) => value.id === own.id)
        )
          throw new Error(
            'Server did not confirm removal of the original registration.',
          );
      }
      if (binding) await writeBrowserPushBinding(binding, undefined);
      return 'Browser subscription removed. Browser or OS notification permission is unchanged; previously queued alerts may still arrive.';
    },
  );
}

export async function updateBrowserDelivery(
  action: 'test' | 'disable',
  binding: BrowserPushBinding,
  snapshot: PushSnapshot,
  own: PushSubscriptionState,
  signal: AbortSignal,
) {
  if (action === 'test') {
    const currentBinding = await readBrowserPushBinding();
    if (JSON.stringify(currentBinding) !== JSON.stringify(binding))
      throw new Error('Browser registration changed.');
    const browser = await browserPushSubscription();
    if (
      !browser.subscription ||
      (await pushSubscriptionFingerprint(browser.subscription)) !==
        own.fingerprint ||
      pushSubscriptionKey(browser.subscription) !== snapshot.publicKey
    ) {
      await writeBrowserPushBinding(binding, {
        ...binding,
        needsReview: true,
      });
      throw new Error('Browser subscription changed.');
    }
    signal.throwIfAborted();
  }
  const saved = await webPushAPI[action](
    {
      storeId: snapshot.storeId,
      revision: snapshot.revision,
      keyId: binding.keyId,
      installationId: binding.installationId,
      subscriptionId: own.id,
    },
    signal,
  );
  const originalRegistration = saved.subscriptions.find(
    (value) =>
      value.id === own.id &&
      value.installationId === binding.installationId &&
      value.origin === binding.origin,
  );
  if (
    saved.storeId !== snapshot.storeId ||
    saved.keyId !== binding.keyId ||
    !originalRegistration ||
    (action === 'disable' && originalRegistration.enabled)
  )
    throw new Error('Server did not confirm the original registration.');
  return action === 'disable'
    ? 'Server delivery disabled for this browser. Browser permission and subscription remain; previously queued alerts cannot be recalled.'
    : 'Synthetic test recorded. Review History; provider acceptance does not confirm device display.';
}
