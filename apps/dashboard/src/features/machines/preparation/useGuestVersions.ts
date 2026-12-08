import { useEffect, useState } from 'react';
import { machinesApi } from '../../../shared/domains/machines/api';
import type { GuestRelease } from '../../../shared/domains/machines/api';
import { operationError } from '../../../shared/domains/machines/operation-requests';

interface GuestVersionsResult {
  versions: GuestRelease[];
  error?: string;
}

// Deduplicate concurrent guest-version fetches across rapid mount/StrictMode
// cycles without retaining stale results across separate openings or tests.
let inFlight: {
  fetcher: typeof machinesApi.guestVersions;
  promise: Promise<GuestVersionsResult>;
} | null = null;

function loadGuestVersions(): Promise<GuestVersionsResult> {
  const fetcher = machinesApi.guestVersions;
  if (inFlight && inFlight.fetcher === fetcher) return inFlight.promise;
  const promise = fetcher(new AbortController().signal).then(
    (response): GuestVersionsResult => ({
      versions: response.versions,
    }),
    (cause): GuestVersionsResult => ({
      versions: [],
      error: operationError(cause),
    }),
  );
  const entry = { fetcher, promise };
  inFlight = entry;
  void promise.finally(() => {
    if (inFlight === entry) inFlight = null;
  });
  return promise;
}

export function useGuestVersions(enabled: boolean) {
  const [result, setResult] = useState<GuestVersionsResult>();
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    void loadGuestVersions().then((next) => {
      if (active) setResult(next);
    });
    return () => {
      active = false;
    };
  }, [enabled]);
  return {
    versions: result?.versions ?? [],
    error: result?.error,
    loading: enabled && !result,
  };
}
