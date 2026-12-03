import { cloudflareAPI } from './api';
import type { CloudflareConnection, CloudflareSnapshot } from './types';
import { PollingStore } from '../../shared/api/polling-store';

/** The utility owns read-only polling only while its content is interactive. */
export class CloudflareStore extends PollingStore<
  CloudflareSnapshot,
  CloudflareConnection
> {
  constructor(api: Pick<typeof cloudflareAPI, 'status'> = cloudflareAPI) {
    super({
      initial: { loading: true },
      read: (signal) => api.status(signal),
      toSnapshot: (info) => ({ info, updatedAt: Date.now() }),
      formatError: (error, signal) =>
        signal.aborted
          ? 'The Cloudflare status check timed out. Refresh to retry.'
          : error instanceof Error
            ? error.message
            : 'Could not check Cloudflare status.',
    });
  }
}
