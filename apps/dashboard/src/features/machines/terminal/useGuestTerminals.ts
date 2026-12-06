import { useEffect, useState } from 'react';
import { SerialPoller } from '../../../shared/api/serial-poller';
import { machinesApi } from '../../../shared/domains/machines/api';
import type { GuestTerminal } from '../../../shared/domains/machines/api';

interface TerminalInventory {
  scope: string;
  terminals: GuestTerminal[];
  error?: string;
}

export function startGuestTerminalPolling(
  id: string,
  hostId: string,
  scope: string,
  publish: (value: TerminalInventory) => void,
) {
  const poller = new SerialPoller({
    timeoutMs: 15000,
    intervalMs: 5000,
    read: async ({ signal, isCurrent }) => {
      const result = await machinesApi.terminals(id, hostId, signal);
      if (!isCurrent()) return;
      signal.throwIfAborted();
      publish({
        scope,
        terminals: [...result.terminals].sort(
          (a, b) =>
            (a.sequence ?? 0) - (b.sequence ?? 0) || a.id.localeCompare(b.id),
        ),
      });
    },
    onError: (error) =>
      publish({
        scope,
        terminals: [],
        error: error instanceof Error ? error.message : String(error),
      }),
  });
  poller.start();
  return () => poller.stop();
}

export function useGuestTerminals({
  id,
  hostId,
  revision,
  generation,
  enabled,
}: {
  id: string;
  hostId: string;
  revision?: number;
  generation?: number;
  enabled: boolean;
}) {
  const terminalScope = enabled
    ? JSON.stringify([hostId, id, revision, generation])
    : '';
  const [inventory, setInventory] = useState<TerminalInventory>();
  const [refreshCount, setRefreshCount] = useState(0);
  useEffect(() => {
    if (!terminalScope) {
      setInventory(undefined);
      return;
    }
    return startGuestTerminalPolling(id, hostId, terminalScope, setInventory);
  }, [id, hostId, terminalScope, refreshCount]);
  return {
    roster:
      terminalScope && inventory?.scope === terminalScope
        ? inventory
        : undefined,
    refresh: () => setRefreshCount((value) => value + 1),
  };
}
