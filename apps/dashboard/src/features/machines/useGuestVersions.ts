import { useEffect, useState } from 'react';
import { machinesApi } from './api';
import type { GuestRelease } from './api';
import { operationError } from './operation-requests';

export function useGuestVersions(enabled: boolean) {
  const [result, setResult] = useState<{
    versions: GuestRelease[];
    error?: string;
  }>();
  useEffect(() => {
    if (!enabled) return;
    const request = new AbortController();
    void machinesApi.guestVersions(request.signal).then(
      (response) => {
        if (!request.signal.aborted) setResult(response);
      },
      (cause) => {
        if (!request.signal.aborted)
          setResult({ versions: [], error: operationError(cause) });
      },
    );
    return () => request.abort();
  }, [enabled]);
  return {
    versions: result?.versions ?? [],
    error: result?.error,
    loading: enabled && !result,
  };
}
