import { describe, expect, it, vi } from 'vitest';
import type { AppDefinition } from '@cofy-x/axv-nextstep';
import { createInstalledAppDefinitions } from './definition';
import {
  computeCapabilityDiff,
  formatBytes,
  summarizeCapabilities,
} from './package-utils';
import { composeApplicationDefinitions } from './registry';
import { AppRuntime } from './runtime';
import { getChecklistBundleZip } from './sample';
import { createAppsStore } from './store';
import type { AppRecord } from './types';
import { buildZipArchive } from './zip-builder';

const sampleRecord: AppRecord = {
  id: 'local.checklist',
  kind: 'bundle',
  title: 'Checklist',
  version: '2.0.0',
  apiVersion: 2,
  entry: 'index.html',
  icon: 'checklist',
  hasIconFile: true,
  iconUrl: '/api/apps/local.checklist/icon/store-1/' + 'a'.repeat(64),
  window: {
    mode: 'multi',
    defaultWidth: 520,
    defaultHeight: 460,
    minWidth: 300,
    minHeight: 260,
  },
  capabilities: { storage: true, notifications: true },
  grants: { storage: true, notifications: true },
  digest: 'a'.repeat(64),
  generation: 1,
  enabled: true,
  installed: true,
  dataBytes: 128,
  updatedAt: '2026-12-15T00:00:00Z',
};

describe('features/apps', () => {
  it('builds a valid store-mode zip archive for the Checklist example', () => {
    const zip = getChecklistBundleZip();
    expect(zip.byteLength).toBeGreaterThan(500);
    // ZIP local header magic PK\x03\x04
    expect(zip[0]).toBe(0x50);
    expect(zip[1]).toBe(0x4b);
    expect(zip[2]).toBe(0x03);
    expect(zip[3]).toBe(0x04);

    const custom = buildZipArchive({ 'a.txt': 'hello' });
    expect(custom.byteLength).toBeGreaterThan(30);
  });

  it('computes permission diffs on upgrades accurately', () => {
    const diff = computeCapabilityDiff(
      {
        storage: true,
        notifications: true,
        clipboard: true,
        http: { domains: ['api.example.com', 'cdn.example.com'] },
      },
      {
        storage: true,
        http: { domains: ['api.example.com'] },
      },
    );
    expect(diff).toEqual({
      newStorage: false,
      newClipboard: true,
      newNotifications: true,
      newHTTPDomains: ['cdn.example.com'],
    });
    expect(
      summarizeCapabilities({
        storage: true,
        http: { domains: ['api.example.com'] },
      }),
    ).toEqual(['Storage', 'HTTP (1)']);
    expect(formatBytes(2048)).toBe('2.0 KiB');
  });

  it('maps installed apps into Nextstep AppDefinitions with custom iconSrc, window sizes, and multi-window menu', () => {
    const defs = createInstalledAppDefinitions([sampleRecord]);
    expect(defs).toHaveLength(1);
    const def = defs[0];
    expect(def.id).toBe('app.local.checklist');
    expect(def.iconSrc).toBe(sampleRecord.iconUrl);
    expect(def.defaultSize).toEqual({ width: 520, height: 460 });
    expect(def.windowKey?.({ instance: 'w-2' })).toBe('w-2');

    const serviceRecord: AppRecord = {
      ...sampleRecord,
      id: 'service.local-tool',
      kind: 'service',
      title: 'Local Tool',
      iconUrl: undefined,
      service: { targetType: 'local', port: 5173, path: '/' },
    };
    const [svcDef] = createInstalledAppDefinitions([serviceRecord]);
    const svcMenu = svcDef.menu?.(
      { id: 'w1' } as never,
      { openApp: vi.fn() } as never,
    );
    expect(svcMenu?.[0]?.items.some((i) => i.id === 'open-external')).toBe(
      true,
    );

    const builtin = { id: 'applications' } as AppDefinition;
    expect(() => composeApplicationDefinitions([builtin], [builtin])).toThrow(
      /Duplicate application ID/,
    );
  });

  it('tracks catalog snapshots and retains uninstalled definitions', async () => {
    let installed = true;
    const store = createAppsStore(async () => ({
      storeId: 'store-1',
      apps: installed ? [sampleRecord] : [],
    }));
    await store.refresh();
    expect(store.getSnapshot().definitionApps[0]?.installed).toBe(true);
    installed = false;
    await store.refresh(true);
    expect(store.getSnapshot().definitionApps[0]?.installed).toBe(false);
  });

  it('refreshes immediately on SSE catalog events and records dev autoReload generations', async () => {
    let gen = 1;
    let onCatalog: ((event: MessageEvent<string>) => void) | undefined;
    let closed = false;
    const store = createAppsStore(
      async () => ({
        storeId: 'store-1',
        apps: [{ ...sampleRecord, generation: gen }],
      }),
      () => ({
        addEventListener: (type, listener) => {
          if (type === 'catalog') onCatalog = listener;
        },
        close: () => {
          closed = true;
        },
      }),
    );

    const unsubscribe = store.subscribe(() => {});
    await store.refresh();
    expect(store.getSnapshot().apps[0]?.generation).toBe(1);
    expect(store.getSnapshot().devReload).toEqual({});

    gen = 2;
    onCatalog?.({
      data: JSON.stringify({
        storeId: 'store-1',
        appId: sampleRecord.id,
        generation: 2,
        action: 'install',
        autoReload: true,
      }),
    } as MessageEvent<string>);
    await store.refresh(true);
    expect(store.getSnapshot().apps[0]?.generation).toBe(2);
    expect(store.getSnapshot().devReload[sampleRecord.id]).toBe(2);

    unsubscribe();
    expect(closed).toBe(true);
  });

  it('handshakes over MessagePort v2 and routes KV, notifications, and window title RPCs', async () => {
    const rpcSpy = vi.fn(async (_store, _app, _sess, method: string) => {
      if (method === 'kv.get')
        return { key: 'k', exists: true, value: 42, revision: 1 };
      return { ok: true };
    });
    const runtime = new AppRuntime(
      'local.checklist',
      'win-1',
      'store-1',
      'client-1',
      {
        createSession: vi.fn(async () => ({
          sessionId: 'sess-1',
          bundleUrl: '/app-bundle/' + 'b'.repeat(64) + '/index.html',
          expiresAt: '2026-12-15T01:00:00Z',
        })),
        renewSession: vi.fn(async () => ({
          ok: true,
          expiresAt: '2026-12-15T01:30:00Z',
        })),
        rpc: rpcSpy as never,
        releaseSession: vi.fn(async () => ({ ok: true })),
      },
    );

    await runtime.start(sampleRecord);
    expect(runtime.getSnapshot().bundleUrl).toContain('/app-bundle/');

    let clientPort!: MessagePort;
    let connectNonce = '';
    const fakeFrame = {
      postMessage: (
        data: { nonce: string },
        _target: string,
        transfer: Transferable[],
      ) => {
        connectNonce = data.nonce;
        clientPort = transfer[0] as MessagePort;
      },
    } as unknown as Window;

    const setTitle = vi.fn();
    const focus = vi.fn();
    runtime.setLifecycle(true, true);
    runtime.connect(
      fakeFrame,
      { focus, setTitle },
      runtime.getSnapshot().epoch,
    );

    const messages: unknown[] = [];
    const waitFor = (predicate: (msg: Record<string, unknown>) => boolean) =>
      new Promise<Record<string, unknown>>((resolve) => {
        const handler = (event: MessageEvent<unknown>) => {
          messages.push(event.data);
          if (
            event.data &&
            typeof event.data === 'object' &&
            predicate(event.data as Record<string, unknown>)
          ) {
            clientPort.removeEventListener('message', handler);
            resolve(event.data as Record<string, unknown>);
          }
        };
        clientPort.addEventListener('message', handler);
      });

    clientPort.start();
    const initPromise = waitFor((m) => m.type === 'init');
    clientPort.postMessage({ type: 'ready', nonce: connectNonce });
    const initMsg = await initPromise;
    expect(initMsg.apiVersion).toBe(2);

    const titlePromise = waitFor((m) => m.type === 'response' && m.id === '1');
    clientPort.postMessage({
      type: 'request',
      id: '1',
      method: 'window.setTitle',
      params: { title: 'Checklist (3)' },
    });
    await titlePromise;
    expect(setTitle).toHaveBeenCalledWith('Checklist (3)');

    const kvPromise = waitFor((m) => m.type === 'response' && m.id === '2');
    clientPort.postMessage({
      type: 'request',
      id: '2',
      method: 'kv.get',
      params: { key: 'k' },
    });
    const kvResp = await kvPromise;
    expect((kvResp.result as { value: number }).value).toBe(42);

    const notifPromise = waitFor((m) => m.type === 'response' && m.id === '3');
    clientPort.postMessage({
      type: 'request',
      id: '3',
      method: 'notifications.send',
      params: { title: 'Done', body: 'All clear' },
    });
    await notifPromise;
    expect(runtime.getSnapshot().notification?.title).toBe('Done');

    runtime.dispose();
  });
});
