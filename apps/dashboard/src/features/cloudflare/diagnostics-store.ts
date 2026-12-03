import { cloudflareAPI } from './api';
import type { CloudflareStatus } from './types';
import { PollingStore } from '../../shared/api/polling-store';

interface DiagnosticsSnapshot {
  status?: CloudflareStatus;
  error?: string;
  loading: boolean;
}

/** Local diagnostics finish each read before polling again. */
export class CloudflareDiagnosticsStore extends PollingStore<
  DiagnosticsSnapshot,
  CloudflareStatus
> {
  constructor(
    read: (signal?: AbortSignal) => Promise<CloudflareStatus> = (signal) =>
      cloudflareAPI.localStatus({ local: true }, signal),
  ) {
    super({
      initial: { loading: true },
      read: (signal) => read(signal),
      toSnapshot: (status) => ({ status }),
      formatError: (error, signal) =>
        signal.aborted
          ? 'The Cloudflare diagnostics check timed out. Refresh to retry.'
          : error instanceof Error
            ? error.message
            : 'Could not load diagnostics. Refresh to retry.',
    });
  }
}
