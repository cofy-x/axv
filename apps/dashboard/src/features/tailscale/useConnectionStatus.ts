import { usePollingStore } from '../../shared/api/usePollingStore';
import { ConnectionStore } from './connection-store';

export function useConnectionStatus(interactive: boolean) {
  const [snapshot, refresh] = usePollingStore(
    () => new ConnectionStore(),
    interactive,
  );
  return { ...snapshot, refresh };
}
