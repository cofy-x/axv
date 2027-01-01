import { desktopDatabase } from './desktop';
import { useResource } from './useResource';

/** Validate the original store immediately before committing a resource view. */
export function useDesktopResource<T>(
  key: string | object | null,
  load: (signal: AbortSignal) => Promise<T>,
  options?: { keepPreviousData?: boolean },
) {
  return useResource(key, load, desktopDatabase.assertActive, options);
}
