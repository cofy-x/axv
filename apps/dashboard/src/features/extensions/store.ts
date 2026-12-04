import { PollingStore } from '../../shared/api/polling-store';
import { extensionsApi } from './api';
import type { ExtensionCatalog, ExtensionRecord } from './types';

type DefinitionApplication = Pick<
  ExtensionRecord,
  'id' | 'title' | 'icon' | 'installed'
>;

export interface ExtensionSnapshot extends ExtensionCatalog {
  definitionApps: DefinitionApplication[];
  loading: boolean;
  error?: string;
}

export function createExtensionStore(read = extensionsApi.list) {
  const knownApps = new Map<string, DefinitionApplication>();
  const catalog = new PollingStore<ExtensionSnapshot, ExtensionCatalog>({
    initial: { storeId: '', apps: [], definitionApps: [], loading: true },
    intervalMs: 15_000,
    timeoutMs: 15_000,
    read,
    formatError: (error) =>
      error instanceof Error ? error.message : String(error),
    toSnapshot: (catalog) => {
      const currentIds = new Set(catalog.apps.map((app) => app.id));
      for (const { id, title, icon, installed } of catalog.apps)
        knownApps.set(id, {
          id,
          title,
          ...(icon ? { icon } : {}),
          installed,
        });
      const definitionApps = [...knownApps.values()].map((app) =>
        currentIds.has(app.id) ? app : { ...app, installed: false },
      );
      return { ...catalog, definitionApps };
    },
  });

  let subscribers = 0;
  let pending: Promise<void> | undefined;
  const onFocus = () => {
    if (!catalog.getSnapshot().loading) catalog.refresh();
  };

  // A temporary subscriber keeps even a standalone refresh alive through publication.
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

export const extensionStore = createExtensionStore();
