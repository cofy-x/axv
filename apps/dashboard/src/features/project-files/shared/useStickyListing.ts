import { useRef } from 'react';

export interface StickyListingEntry<T> {
  targetKey: string;
  data: T;
}

export function resolveStickyListing<T>(
  cached: StickyListingEntry<T> | null,
  targetKey: string,
  currentData: T | undefined,
): { cached: StickyListingEntry<T> | null; data: T | undefined } {
  if (currentData !== undefined) {
    return {
      cached: { targetKey, data: currentData },
      data: currentData,
    };
  }
  return {
    cached,
    data: cached?.targetKey === targetKey ? cached.data : undefined,
  };
}

/**
 * Keeps the last successful value while refreshing the exact same target key,
 * preventing empty flashes and preserving scroll position without bleeding old
 * entries across folders, cursors, or bindings.
 */
export function useStickyListing<T>(
  targetKey: string,
  currentData: T | undefined,
): T | undefined {
  const cached = useRef<StickyListingEntry<T> | null>(null);
  const resolved = resolveStickyListing(cached.current, targetKey, currentData);
  cached.current = resolved.cached;
  return resolved.data;
}
