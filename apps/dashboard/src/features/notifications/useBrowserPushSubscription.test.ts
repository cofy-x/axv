import { afterEach, expect, it, vi } from 'vitest';
import { browserPushRegistration } from './useBrowserPushSubscription';
import {
  subscribeBrowser,
  updateBrowserDelivery,
} from './browser-push-operations';
import * as push from './webpush';
import type { BrowserPushBinding, PushSnapshot } from './webpush';

const binding: BrowserPushBinding = {
  version: 1,
  storeId: 'store',
  keyId: 'key',
  origin: 'https://axv.example',
  installationId: '1'.repeat(32),
  subscriptionId: '2'.repeat(32),
};
const registration = {
  id: binding.subscriptionId,
  installationId: binding.installationId,
  origin: binding.origin,
  fingerprint: 'fingerprint',
  enabled: true,
  status: 'active',
  label: 'Browser',
  eventTypes: [],
  createdAt: '',
};
const snapshot: PushSnapshot = {
  storeId: 'store',
  revision: 1,
  keyId: 'key',
  publicKey: 'application-key',
  subscriptions: [registration],
};
const state = {
  binding,
  snapshot,
  permission: 'granted' as const,
  browserSubscribed: true,
  fingerprint: 'fingerprint',
  applicationKey: 'application-key',
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('confirms only the reviewed installation with its original native fingerprint and application key', () => {
  expect(browserPushRegistration(state, binding.origin)).toMatchObject({
    confirmed: true,
    own: registration,
  });
  for (const changed of [
    { ...state, browserSubscribed: false },
    { ...state, fingerprint: 'new-endpoint' },
    { ...state, applicationKey: 'new-key' },
    { ...state, binding: { ...binding, needsReview: true } },
    { ...state, binding: { ...binding, subscriptionId: '' } },
    {
      ...state,
      binding: { ...binding, installationId: 'another-installation' },
    },
    { ...state, snapshot: { ...snapshot, storeId: 'another-store' } },
    {
      ...state,
      snapshot: {
        ...snapshot,
        subscriptions: [{ ...registration, id: 'another-device' }],
      },
    },
  ])
    expect(browserPushRegistration(changed, binding.origin).confirmed).toBe(
      false,
    );
  expect(
    browserPushRegistration(state, 'https://another.example').confirmed,
  ).toBe(false);
});

it('requests permission directly from the subscription action and stops on denial', async () => {
  const permission = vi.fn(async () => 'denied');
  vi.stubGlobal('Notification', { requestPermission: permission });
  const prepare = vi.spyOn(push.webPushAPI, 'prepare');
  const subscribe = vi.spyOn(push.webPushAPI, 'subscribe');
  const pending = subscribeBrowser(
    snapshot,
    { label: 'Browser', contact: '', eventTypes: ['task_failed'] },
    new AbortController().signal,
  );
  expect(permission).toHaveBeenCalledOnce();
  await expect(pending).resolves.toContain('permission denied');
  expect(prepare).not.toHaveBeenCalled();
  expect(subscribe).not.toHaveBeenCalled();
});

it('rejects a successful disable receipt for a different installation', async () => {
  const disable = vi.spyOn(push.webPushAPI, 'disable').mockResolvedValue({
    ...snapshot,
    subscriptions: [
      { ...registration, enabled: false, installationId: 'replacement' },
    ],
  });
  const signal = new AbortController().signal;
  await expect(
    updateBrowserDelivery('disable', binding, snapshot, registration, signal),
  ).rejects.toThrow('did not confirm the original registration');
  expect(disable).toHaveBeenCalledExactlyOnceWith(
    {
      storeId: 'store',
      revision: 1,
      keyId: 'key',
      installationId: binding.installationId,
      subscriptionId: binding.subscriptionId,
    },
    signal,
  );
});
