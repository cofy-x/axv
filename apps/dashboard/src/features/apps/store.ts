import { PollingStore } from '../../shared/api/polling-store';
import { appsApi } from './api';
import type { AppCatalog, AppRecord } from './types';

export type DefinitionApplication = Pick<
  AppRecord,
  'id' | 'kind' | 'title' | 'icon' | 'iconUrl' | 'window' | 'installed'
>;

export interface AppsSnapshot extends AppCatalog {
  definitionApps: DefinitionApplication[];
  devReload: Record<string, number>;
  loading: boolean;
  error?: string;
}

interface CatalogEventPayload {
  storeId?: string;
  appId?: string;
  generation?: number;
  action?: string;
  autoReload?: boolean;
}

export interface AppsEventStream {
  addEventListener: (
    type: string,
    listener: (event: MessageEvent<string>) => void,
  ) => void;
  close: () => void;
}

function defaultOpenEvents(): AppsEventStream | null {
  if (typeof globalThis.EventSource === 'undefined') return null;
  return new globalThis.EventSource('/api/apps/events');
}

export function createAppsStore(
  read = appsApi.list,
  openEvents: () => AppsEventStream | null = read === appsApi.list
    ? defaultOpenEvents
    : () => null,
) {
  const knownApps = new Map<string, DefinitionApplication>();
  const devReload = new Map<string, number>();
  const catalog = new PollingStore<AppsSnapshot, AppCatalog>({
    initial: {
      storeId: '',
      apps: [],
      definitionApps: [],
      devReload: {},
      loading: true,
    },
    intervalMs: 15_000,
    timeoutMs: 15_000,
    read,
    formatError: (error) =>
      error instanceof Error ? error.message : String(error),
    toSnapshot: (data) => {
      const currentIds = new Set(data.apps.map((app) => app.id));
      for (const app of data.apps) {
        knownApps.set(app.id, {
          id: app.id,
          kind: app.kind,
          title: app.title,
          ...(app.icon ? { icon: app.icon } : {}),
          ...(app.iconUrl ? { iconUrl: app.iconUrl } : {}),
          window: app.window,
          installed: app.installed,
        });
      }
      const definitionApps = [...knownApps.values()].map((app) =>
        currentIds.has(app.id) ? app : { ...app, installed: false },
      );
      return {
        ...data,
        definitionApps,
        devReload: Object.fromEntries(devReload),
      };
    },
  });

  let subscribers = 0;
  let pending: Promise<void> | undefined;
  let eventStream: AppsEventStream | null = null;
  const onFocus = () => {
    if (!catalog.getSnapshot().loading) catalog.refresh();
  };

  function connectEvents() {
    if (eventStream) return;
    const stream = openEvents();
    if (!stream) return;
    eventStream = stream;
    stream.addEventListener('catalog', (event) => {
      try {
        const payload = JSON.parse(event.data) as CatalogEventPayload;
        if (
          payload.autoReload &&
          typeof payload.appId === 'string' &&
          typeof payload.generation === 'number'
        ) {
          devReload.set(payload.appId, payload.generation);
        }
      } catch {
        // Ignore malformed event payloads; still refresh catalog.
      }
      catalog.refresh();
    });
  }

  function disconnectEvents() {
    if (!eventStream) return;
    eventStream.close();
    eventStream = null;
  }

  function refresh(force = false): Promise<void> {
    const inFlight =
      !!pending || (subscribers > 0 && catalog.getSnapshot().loading);
    if (!pending) {
      let complete!: () => void;
      pending = new Promise<void>((resolve) => {
        complete = resolve;
      });
      const unsubscribe = catalog.subscribe(() => {
        if (catalog.getSnapshot().loading) return;
        unsubscribe();
        pending = undefined;
        complete();
      });
      if (!catalog.getSnapshot().loading) catalog.refresh();
    }
    return force && inFlight ? pending.then(() => refresh()) : pending;
  }

  return {
    getSnapshot: catalog.getSnapshot,
    refresh,
    subscribe(listener: () => void) {
      if (++subscribers === 1) {
        globalThis.addEventListener?.('focus', onFocus);
        connectEvents();
      }
      const unsubscribe = catalog.subscribe(listener);
      return () => {
        unsubscribe();
        if (--subscribers === 0) {
          globalThis.removeEventListener?.('focus', onFocus);
          disconnectEvents();
        }
      };
    },
  };
}

export const appsStore = createAppsStore();
