import { SerialPoller } from '../../../shared/api/serial-poller';
import { vmPreviewsAPI } from './vm-preview-api';
import type { VMPreviewSnapshot } from './vm-preview-api';

export function startPreviewPolling(
  projectId: string,
  hostId: string,
  idleGeneration: () => number | null,
  receive: (snapshot: VMPreviewSnapshot) => void,
  fail: (error: unknown) => void,
) {
  let generation: number | null;
  const poller = new SerialPoller({
    intervalMs: 5000,
    timeoutMs: 10000,
    async read({ signal }) {
      generation = idleGeneration();
      if (generation === null) return;
      const snapshot = await vmPreviewsAPI.list(projectId, hostId, signal);
      signal.throwIfAborted();
      if (generation === idleGeneration()) receive(snapshot);
    },
    onError(error) {
      if (generation !== null && generation === idleGeneration()) fail(error);
    },
  });
  poller.start();
  return () => poller.stop();
}
