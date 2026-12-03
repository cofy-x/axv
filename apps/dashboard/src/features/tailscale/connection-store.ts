import { connectionAPI } from './api';
import type { ConnectionInfo, ConnectionSnapshot } from './types';
import { PollingStore } from '../../shared/api/polling-store';

/** Read-only status polling while a connection view is interactive. */
export class ConnectionStore extends PollingStore<
  ConnectionSnapshot,
  ConnectionInfo
> {
  constructor(api: Pick<typeof connectionAPI, 'status'> = connectionAPI) {
    super({
      initial: { loading: true },
      read: (signal) => api.status(signal),
      toSnapshot: (info) => ({ info, updatedAt: Date.now() }),
      formatError: (error, signal) =>
        signal.aborted
          ? 'The connection status check timed out. Refresh to retry.'
          : error instanceof Error
            ? error.message
            : 'Could not check connection status.',
    });
  }
}
