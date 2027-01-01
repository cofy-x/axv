import { useRef } from 'react';

/**
 * Keeps the last successful value while refreshing the exact same target key,
 * preventing empty flashes and preserving scroll position without bleeding old
 * entries across folders, cursors, or bindings.
 */
export function useStickyListing<T>(
  targetKey: string,
  currentData: T | undefined,
): T | undefined {
  const cached = useRef<{ targetKey: string; data: T } | null>(null);
  if (currentData !== undefined) {
    cached.current = { targetKey, data: currentData };
    return currentData;
  }
  return cached.current?.targetKey === targetKey
    ? cached.current.data
    : undefined;
}
