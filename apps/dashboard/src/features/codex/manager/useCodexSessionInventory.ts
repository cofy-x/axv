import { useEffect, useMemo, useState } from 'react';
import type { MutableRefObject } from 'react';
import { useVisiblePoller } from '../../../shared/api/useVisiblePoller';
import type { PollContext } from '../../../shared/api/polling-task';
import { desktopDatabase } from '../../../shared/api/desktop';
import { codexAPI } from '../../../shared/domains/codex/api';
import type {
  CodexProject,
  CodexSessionRecord,
} from '../../../shared/domains/codex/api';
import {
  loadSessionSources,
  mergeSessionList,
  sessionsByCreationTime,
} from './session-list';
import type { Machine } from '../../../shared/domains/machines/types';
import {
  mergeSessionMetadata,
  publishSessionMetadata,
  subscribeSessionMetadata,
} from '../../../shared/domains/codex/metadata';
import {
  mergeSessionActivity,
  publishSessionActivity,
  subscribeSessionActivity,
} from '../../../shared/domains/codex/activity';

function sameMachinesSummary(prev: Machine[], next: Machine[]): boolean {
  if (prev.length !== next.length) return false;
  for (let i = 0; i < prev.length; i++) {
    const a = prev[i]!;
    const b = next[i]!;
    if (
      a.id !== b.id ||
      a.hostId !== b.hostId ||
      a.status !== b.status ||
      a.ready !== b.ready ||
      a.revision !== b.revision ||
      a.spec.name !== b.spec.name ||
      a.spec.volumeId !== b.spec.volumeId
    )
      return false;
    const capsA = a.guestCapabilities || [];
    const capsB = b.guestCapabilities || [];
    if (capsA.length !== capsB.length) return false;
    for (let j = 0; j < capsA.length; j++) {
      if (capsA[j] !== capsB[j]) return false;
    }
  }
  return true;
}

// Manual commands and visible polling share ownership of each inventory read.
// An explicit project refresh can supersede a poll after a project mutation.
export function createInventorySource<T>(
  read: (signal: AbortSignal) => Promise<T>,
  receive: (result: T) => void,
  setError: (message: string) => void,
  fallback: string,
  mounted: MutableRefObject<boolean>,
) {
  let active: AbortController | undefined;
  let latestPoll: PollContext | undefined;
  const report = (error: unknown) =>
    setError(error instanceof Error ? error.message : fallback);

  async function load(poll?: PollContext) {
    active?.abort();
    const controller = new AbortController();
    active = controller;
    latestPoll = poll;
    const signal = poll
      ? AbortSignal.any([controller.signal, poll.signal])
      : controller.signal;
    try {
      const result = await read(signal);
      desktopDatabase.assertUnchanged();
      signal.throwIfAborted();
      if (!mounted.current) return;
      receive(result);
      setError('');
    } catch (error) {
      if (mounted.current && !signal.aborted) report(error);
    } finally {
      if (active === controller) active = undefined;
    }
  }

  return {
    canPoll: () => !desktopDatabase.getSnapshot() && !active,
    read: load,
    onError: (error: unknown, context: PollContext) => {
      if (mounted.current && latestPoll === context) report(error);
    },
    refresh: async () => {
      if (!active) await load();
    },
    replace: () => load(),
    cancel: () => {
      latestPoll = undefined;
      active?.abort();
      active = undefined;
    },
  };
}

interface UseCodexSessionInventoryOptions {
  visible: boolean;
  mounted: MutableRefObject<boolean>;
  launchIntent: MutableRefObject<object | null>;
  browseFocus: MutableRefObject<HTMLElement | null>;
}

export function watchInventoryPage(
  launchIntent: UseCodexSessionInventoryOptions['launchIntent'],
  browseFocus: UseCodexSessionInventoryOptions['browseFocus'],
  cancelReads: () => void,
) {
  const visibility = () => {
    if (document.visibilityState !== 'visible') {
      launchIntent.current = null;
      browseFocus.current = null;
      cancelReads();
    }
  };
  document.addEventListener('visibilitychange', visibility);
  return () => {
    document.removeEventListener('visibilitychange', visibility);
    cancelReads();
  };
}

export function useCodexSessionInventory({
  visible,
  mounted,
  launchIntent,
  browseFocus,
}: UseCodexSessionInventoryOptions) {
  const [sessions, setSessions] = useState<CodexSessionRecord[]>([]);
  const [vmMachines, setVmMachines] = useState<Machine[]>([]);
  const [sessionsLoaded, setSessionsLoaded] = useState(false);
  const [projects, setProjects] = useState<CodexProject[]>([]);
  const [projectError, setProjectError] = useState('');
  const [sessionError, setSessionError] = useState('');
  const sessionSource = useMemo(
    () =>
      createInventorySource(
        loadSessionSources,
        ({ machines, host, vmSessions }) => {
          // The VM picker can use the inventory even if a guest's sessions are malformed.
          setVmMachines((current) =>
            sameMachinesSummary(current, machines) ? current : machines,
          );
          const ordered = sessionsByCreationTime(host.sessions, vmSessions);
          const snapshots = ordered.map(publishSessionActivity);
          setSessions((current) => mergeSessionList(current, snapshots));
          for (const session of ordered) {
            publishSessionMetadata(session);
          }
          setSessionsLoaded(true);
        },
        setSessionError,
        'Could not load Codex sessions.',
        mounted,
      ),
    [mounted],
  );
  const projectSource = useMemo(
    () =>
      createInventorySource(
        codexAPI.projects,
        (result) => setProjects(result.projects),
        setProjectError,
        'Could not load recent projects.',
        mounted,
      ),
    [mounted],
  );

  useEffect(() => {
    mounted.current = true;
    const unsubscribe = subscribeSessionMetadata((metadata) => {
      setSessions((current) =>
        current.map((session) => mergeSessionMetadata(session, metadata)),
      );
    });
    const unsubscribeActivity = subscribeSessionActivity((update) => {
      setSessions((current) =>
        current.map((session) =>
          mergeSessionMetadata(mergeSessionActivity(session, update), update),
        ),
      );
    });
    return () => {
      mounted.current = false;
      unsubscribe();
      unsubscribeActivity();
      launchIntent.current = null;
    };
  }, [mounted, launchIntent]);

  useEffect(
    () =>
      watchInventoryPage(launchIntent, browseFocus, () => {
        sessionSource.cancel();
        projectSource.cancel();
      }),
    [visible, sessionSource, projectSource, launchIntent, browseFocus],
  );

  useVisiblePoller({ enabled: visible, ...sessionSource });
  useVisiblePoller({ enabled: visible, ...projectSource });

  return {
    sessions,
    setSessions,
    vmMachines,
    sessionsLoaded,
    projects,
    projectError,
    sessionError,
    refresh: sessionSource.refresh,
    refreshProjects: projectSource.replace,
  };
}
