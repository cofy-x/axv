import type { DesktopLayout } from '@cofy-x/axv-nextstep';
import type { Preferences } from '../features/appearance/preferences';
import { request } from '../shared/api/http';
import { requestDesktop } from '../shared/api/desktop';

export interface Bootstrap {
  databaseId: string;
  version?: string;
  layoutError?: string;
  preferences: Preferences;
  layout: DesktopLayout | null;
}

export const desktopApi = {
  bootstrap: (clientId: string) =>
    request<Bootstrap>(`/bootstrap?clientId=${encodeURIComponent(clientId)}`),
  health: (signal: AbortSignal) =>
    requestDesktop<{ status: 'ok' }>('/health', { signal }),
  layout: (clientId: string, layout: DesktopLayout) => {
    const body = JSON.stringify({ clientId, layout });
    // Browsers cap the shared keepalive request budget at 64 KiB.
    return requestDesktop<{ ok: boolean }>('/layout', {
      method: 'PUT',
      body,
      keepalive: new TextEncoder().encode(body).byteLength <= 60_000,
    });
  },
};
