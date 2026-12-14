import { useState, useSyncExternalStore } from 'react';
import type { PollingSnapshot, PollingStore } from './polling-store';

const inactiveSubscribe = () => () => {};

/** Subscribes a view to a lazily created PollingStore only while active. */
export function usePollingStore<TSnapshot extends PollingSnapshot, TResult>(
  createStore: () => PollingStore<TSnapshot, TResult>,
  active: boolean,
): [TSnapshot, () => void] {
  const [store] = useState(createStore);
  const snapshot = useSyncExternalStore(
    active ? store.subscribe : inactiveSubscribe,
    store.getSnapshot,
  );
  return [snapshot, store.refresh];
}
