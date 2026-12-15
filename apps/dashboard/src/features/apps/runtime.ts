import { APIError } from '../../shared/api/http';
import { appsApi } from './api';
import type { HostThemePayload } from './theme-bridge';
import type { AppRecord } from './types';

export interface AppNotificationToast {
  id: number;
  title: string;
  body: string;
}

export interface RuntimeSnapshot {
  phase: 'initial' | 'loading' | 'ready' | 'error';
  bundleUrl: string;
  epoch: number;
  digest: string;
  generation: number;
  version: string;
  error: string;
  notification?: AppNotificationToast;
}

export interface RuntimeHostCallbacks {
  focus: () => void;
  setTitle: (title: string) => void;
}

type RuntimeAPI = Pick<
  typeof appsApi,
  'createSession' | 'renewSession' | 'rpc' | 'releaseSession'
>;

const SERVER_RPC_METHODS = new Set([
  'kv.get',
  'kv.set',
  'kv.delete',
  'kv.list',
  'blob.put',
  'blob.get',
  'blob.delete',
  'blob.list',
  'http.fetch',
]);

const RENEW_INTERVAL_MS = 10 * 60 * 1000;
const HANDSHAKE_TIMEOUT_MS = 12_000;
const MAX_PENDING_REQUESTS = 128;
const MAX_NOTIFICATIONS_PER_MINUTE = 6;

const reloadHandlers = new Map<string, () => void>();
const externalUrlResolvers = new Map<string, () => string | undefined>();

export function registerWindowReload(windowId: string, handler: () => void) {
  reloadHandlers.set(windowId, handler);
  return () => {
    if (reloadHandlers.get(windowId) === handler) {
      reloadHandlers.delete(windowId);
    }
  };
}

export function triggerWindowReload(windowId: string) {
  reloadHandlers.get(windowId)?.();
}

export function registerWindowExternalUrl(
  windowId: string,
  resolver: () => string | undefined,
) {
  externalUrlResolvers.set(windowId, resolver);
  return () => {
    if (externalUrlResolvers.get(windowId) === resolver) {
      externalUrlResolvers.delete(windowId);
    }
  };
}

export function openWindowExternalUrl(windowId: string) {
  const url = externalUrlResolvers.get(windowId)?.();
  if (url) {
    globalThis.open?.(url, '_blank', 'noopener,noreferrer');
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isValidRequestId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 64;
}

function validateBundleUrl(url: string): string {
  if (!/^\/app-bundle\/[0-9a-f]{64}\/.+$/.test(url)) {
    throw new Error('Server returned an unexpected application bundle URL.');
  }
  return url;
}

/** Manages one mounted bundle window's session, MessagePort, auto-renewal, and RPCs. */
export class AppRuntime {
  private snapshot: RuntimeSnapshot = {
    phase: 'initial',
    bundleUrl: '',
    epoch: 0,
    digest: '',
    generation: 0,
    version: '',
    error: '',
  };
  private listeners = new Set<() => void>();
  private sessionId = '';
  private generation = 0;
  private port?: MessagePort;
  private handshakeTimer?: ReturnType<typeof setTimeout>;
  private renewTimer?: ReturnType<typeof setInterval>;
  private toastTimer?: ReturnType<typeof setTimeout>;
  private connected = false;
  private ready = false;
  private disposed = false;
  private lifecycle = { visible: false, interactive: false };
  private theme?: HostThemePayload;
  private requests = new Set<string>();
  private notificationTimestamps: number[] = [];
  private notificationSeq = 0;
  private appMeta?: Pick<AppRecord, 'id' | 'title' | 'version' | 'grants'>;

  constructor(
    readonly appId: string,
    readonly windowId: string,
    private storeId: string,
    private clientId: string,
    private api: RuntimeAPI = appsApi,
  ) {}

  getSnapshot = () => this.snapshot;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private publish(patch: Partial<RuntimeSnapshot>) {
    this.snapshot = { ...this.snapshot, ...patch };
    this.listeners.forEach((listener) => listener());
  }

  private post(message: unknown) {
    if (this.ready) this.port?.postMessage(message);
  }

  setLifecycle(visible: boolean, interactive: boolean) {
    this.lifecycle = { visible, interactive };
    this.post({ type: 'lifecycle', ...this.lifecycle });
  }

  setTheme(theme: HostThemePayload) {
    this.theme = theme;
    this.post({ type: 'theme', theme });
  }

  dismissNotification() {
    clearTimeout(this.toastTimer);
    this.publish({ notification: undefined });
  }

  async start(app: AppRecord) {
    if (!app.installed || !app.enabled) {
      throw new Error(
        'Enable this application in Application Manager before opening it.',
      );
    }
    const current = ++this.generation;
    this.closePort();
    this.stopRenewal();
    this.releaseSession();
    this.appMeta = {
      id: app.id,
      title: app.title,
      version: app.version,
      grants: app.grants,
    };
    this.publish({
      phase: 'loading',
      error: '',
      bundleUrl: '',
      digest: app.digest ?? '',
      generation: app.generation,
      version: app.version,
      epoch: this.snapshot.epoch + 1,
    });
    try {
      const session = await this.api.createSession(
        this.storeId,
        app,
        this.clientId,
        this.windowId,
      );
      if (this.disposed || current !== this.generation) {
        void this.api
          .releaseSession(this.storeId, this.appId, session.sessionId)
          .catch(() => {});
        return;
      }
      this.sessionId = session.sessionId;
      this.startRenewal(current, session.sessionId);
      this.publish({ bundleUrl: validateBundleUrl(session.bundleUrl) });
    } catch (error) {
      if (!this.disposed && current === this.generation) {
        this.releaseSession();
        this.publish({ phase: 'error', error: errorMessage(error) });
      }
    }
  }

  connect(
    frame: Window,
    callbacks: RuntimeHostCallbacks,
    expectedEpoch: number,
  ) {
    if (this.disposed || expectedEpoch !== this.snapshot.epoch) return;
    if (this.connected || !this.sessionId) {
      this.fail('The application navigated away. Reload to reconnect.');
      return;
    }
    this.connected = true;
    const nonce = crypto.randomUUID();
    const channel = new MessageChannel();
    this.port = channel.port1;
    const epoch = this.generation;

    channel.port1.onmessage = (event: MessageEvent<unknown>) => {
      if (this.disposed || epoch !== this.generation) return;
      const data = event.data;
      if (!data || typeof data !== 'object') return;
      const input = data as Record<string, unknown>;
      if (!this.ready) {
        if (input.type !== 'ready' || input.nonce !== nonce) return;
        clearTimeout(this.handshakeTimer);
        this.ready = true;
        this.publish({ phase: 'ready' });
        this.post({
          type: 'init',
          apiVersion: 2,
          app: this.appMeta,
          ...this.lifecycle,
          ...(this.theme ? { theme: this.theme } : {}),
        });
        return;
      }
      if (
        input.type !== 'request' ||
        !isValidRequestId(input.id) ||
        typeof input.method !== 'string' ||
        this.requests.has(input.id)
      ) {
        return;
      }
      const id = input.id;
      if (this.requests.size >= MAX_PENDING_REQUESTS) {
        this.post({
          type: 'response',
          id,
          error: { code: 'busy', message: 'Too many pending requests.' },
        });
        return;
      }
      this.requests.add(id);
      void this.handleRequest(input.method, input.params, callbacks)
        .then((result) => {
          if (epoch === this.generation) {
            this.post({ type: 'response', id, result });
          }
        })
        .catch((error: unknown) => {
          if (epoch !== this.generation) return;
          this.post({
            type: 'response',
            id,
            error: {
              code: error instanceof APIError ? error.code : 'app_error',
              message: errorMessage(error),
            },
          });
        })
        .finally(() => {
          if (epoch === this.generation) this.requests.delete(id);
        });
    };

    channel.port1.start();
    frame.postMessage({ axv: 'connect', version: 2, nonce }, '*', [
      channel.port2,
    ]);
    this.handshakeTimer = setTimeout(
      () => this.fail('The application did not connect. Reload to retry.'),
      HANDSHAKE_TIMEOUT_MS,
    );
  }

  private async handleRequest(
    method: string,
    params: unknown,
    callbacks: RuntimeHostCallbacks,
  ): Promise<unknown> {
    if (method === 'window.focus') {
      if (this.lifecycle.visible && this.lifecycle.interactive) {
        callbacks.focus();
      }
      return { ok: true };
    }
    if (method === 'window.setTitle') {
      const p = params as Record<string, unknown> | null;
      if (!p || typeof p.title !== 'string') {
        throw new Error('Provide a window title string.');
      }
      const next = p.title.trim().slice(0, 80);
      if (!next) throw new Error('Window title cannot be empty.');
      callbacks.setTitle(next);
      return { ok: true };
    }
    if (method === 'clipboard.writeText' || method === 'clipboard.readText') {
      if (!this.lifecycle.interactive) {
        throw new Error('Clipboard access requires an active window.');
      }
      await this.api.rpc(
        this.storeId,
        this.appId,
        this.sessionId,
        'clipboard.authorize',
      );
      if (!navigator.clipboard) {
        throw new Error('Browser clipboard API is unavailable.');
      }
      if (method === 'clipboard.writeText') {
        const p = params as Record<string, unknown> | null;
        if (!p || typeof p.text !== 'string' || p.text.length > 262_144) {
          throw new Error('Provide clipboard text of at most 256 KiB.');
        }
        await navigator.clipboard.writeText(p.text);
        return { ok: true };
      }
      const text = await navigator.clipboard.readText();
      return { text };
    }
    if (method === 'notifications.send') {
      const p = params as Record<string, unknown> | null;
      const title =
        typeof p?.title === 'string' ? p.title.trim().slice(0, 80) : '';
      const body =
        typeof p?.body === 'string' ? p.body.trim().slice(0, 240) : '';
      if (!title) {
        throw new Error('Provide a notification title.');
      }
      const now = Date.now();
      this.notificationTimestamps = this.notificationTimestamps.filter(
        (ts) => now - ts < 60_000,
      );
      if (this.notificationTimestamps.length >= MAX_NOTIFICATIONS_PER_MINUTE) {
        throw new Error('Too many notifications sent. Try again shortly.');
      }
      await this.api.rpc(
        this.storeId,
        this.appId,
        this.sessionId,
        'notifications.authorize',
      );
      this.notificationTimestamps.push(now);
      const toast: AppNotificationToast = {
        id: ++this.notificationSeq,
        title,
        body,
      };
      this.publish({ notification: toast });
      clearTimeout(this.toastTimer);
      this.toastTimer = setTimeout(() => {
        if (this.snapshot.notification?.id === toast.id) {
          this.publish({ notification: undefined });
        }
      }, 6000);
      if (
        typeof Notification !== 'undefined' &&
        Notification.permission === 'granted'
      ) {
        try {
          new Notification(`${this.appMeta?.title || this.appId}: ${title}`, {
            body,
          });
        } catch {
          // Ignore browser OS notification errors; in-window toast is already shown.
        }
      }
      return { ok: true };
    }
    if (!SERVER_RPC_METHODS.has(method)) {
      throw new Error(`Unsupported application method: ${method}`);
    }
    return this.api.rpc(
      this.storeId,
      this.appId,
      this.sessionId,
      method,
      params,
    );
  }

  private startRenewal(epoch: number, sessionId: string) {
    this.stopRenewal();
    this.renewTimer = setInterval(() => {
      if (
        this.disposed ||
        epoch !== this.generation ||
        this.sessionId !== sessionId
      ) {
        this.stopRenewal();
        return;
      }
      void this.api
        .renewSession(this.storeId, this.appId, sessionId)
        .catch(() => {
          // Next RPC or reload will surface expired sessions cleanly.
        });
    }, RENEW_INTERVAL_MS);
  }

  private stopRenewal() {
    if (this.renewTimer) {
      clearInterval(this.renewTimer);
      this.renewTimer = undefined;
    }
  }

  private fail(error: string) {
    this.suspend();
    this.publish({ phase: 'error', error });
  }

  suspend() {
    this.generation++;
    this.closePort();
    this.stopRenewal();
    this.releaseSession();
    this.publish({ phase: 'error' });
  }

  private closePort() {
    clearTimeout(this.handshakeTimer);
    this.port?.close();
    this.port = undefined;
    this.ready = false;
    this.connected = false;
    this.requests.clear();
  }

  private releaseSession() {
    const sessionId = this.sessionId;
    this.sessionId = '';
    if (sessionId) {
      void this.api
        .releaseSession(this.storeId, this.appId, sessionId)
        .catch(() => {});
    }
  }

  dispose() {
    this.disposed = true;
    this.generation++;
    clearTimeout(this.toastTimer);
    this.closePort();
    this.stopRenewal();
    this.releaseSession();
  }
}
