import { PollingStore } from '../../shared/api/polling-store';
import { appsApi } from './api';
import type { AppCatalog, AppRecord } from './types';

export type DefinitionApplication = Pick<
  AppRecord,
  'id' | 'kind' | 'title' | 'icon' | 'iconUrl' | 'window' | 'installed'
>;

export interface AppsSnapshot extends AppCatalog {
  definitionApps: DefinitionApplication[];
  loading: boolean;
  error?: string;
}

export function createAppsStore(read = appsApi.list) {
  const knownApps = new Map<string, DefinitionApplication>();
  const catalog = new PollingStore<AppsSnapshot, AppCatalog>({
    initial: { storeId: '', apps: [], definitionApps: [], loading: true },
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
      return { ...data, definitionApps };
    },
  });

  let subscribers = 0;
  let pending: Promise<void> | undefined;
  const onFocus = () => {
    if (!catalog.getSnapshot().loading) catalog.refresh();
  };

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
      if (++subscribers === 1) globalThis.addEventListener?.('focus', onFocus);
      const unsubscribe = catalog.subscribe(listener);
      return () => {
        unsubscribe();
        if (--subscribers === 0)
          globalThis.removeEventListener?.('focus', onFocus);
      };
    },
  };
}

export const appsStore = createAppsStore();
