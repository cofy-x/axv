import { notificationError } from './api';
import { usePollingResource } from '../../shared/api/usePollingResource';

export function useNotificationResource<T>(
  read: (signal: AbortSignal) => Promise<T>,
  active: boolean,
  pollMs?: number,
) {
  const resource = usePollingResource(read, active, {
    pollMs,
    formatError: notificationError,
  });
  return {
    value: resource.value,
    loading: resource.loading,
    error: resource.error ?? '',
    refresh: resource.refresh,
    accept: resource.accept,
  };
}
