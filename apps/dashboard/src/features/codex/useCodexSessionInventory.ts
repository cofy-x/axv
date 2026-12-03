import { useCallback, useEffect, useRef, useState } from 'react';
import type { MutableRefObject } from 'react';
import { desktopDatabase } from '../../shared/api/desktop';
import { codexAPI } from './api';
import type { CodexProject, CodexSessionRecord } from './api';
import {
  loadSessionSources,
  mergeSessionList,
  sessionsByCreationTime,
} from './session-list';
import type { Machine } from '../machines/types';
import {
  mergeSessionMetadata,
  publishSessionMetadata,
  subscribeSessionMetadata,
} from './metadata';
import {
  mergeSessionActivity,
  publishSessionActivity,
  subscribeSessionActivity,
} from './activity';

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

interface UseCodexSessionInventoryOptions {
  visible: boolean;
  mounted: MutableRefObject<boolean>;
  launchIntent: MutableRefObject<object | null>;
  browseFocus: MutableRefObject<HTMLElement | null>;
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
  const listing = useRef<AbortController | null>(null);
  const listingProjects = useRef<AbortController | null>(null);

  const refresh = useCallback(async () => {
    if (listing.current) return;
    const controller = new AbortController();
    listing.current = controller;
    try {
      const { machines, host, vmSessions } = await loadSessionSources(
        controller.signal,
      );
      desktopDatabase.assertUnchanged();
      if (!controller.signal.aborted && mounted.current) {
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
        setSessionError('');
      }
    } catch (error) {
      if (!controller.signal.aborted && mounted.current)
        setSessionError(
          error instanceof Error
            ? error.message
            : 'Could not load Codex sessions.',
        );
    } finally {
      if (listing.current === controller) listing.current = null;
    }
  }, [mounted]);

  const refreshProjects = useCallback(async () => {
    listingProjects.current?.abort();
    const controller = new AbortController();
    listingProjects.current = controller;
    try {
      const result = await codexAPI.projects(controller.signal);
      desktopDatabase.assertUnchanged();
      if (!controller.signal.aborted && mounted.current) {
        setProjects(result.projects);
        setProjectError('');
      }
    } catch (error) {
      if (!controller.signal.aborted && mounted.current)
        setProjectError(
          error instanceof Error
            ? error.message
            : 'Could not load recent projects.',
        );
    } finally {
      if (listingProjects.current === controller)
        listingProjects.current = null;
    }
  }, [mounted]);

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
      listing.current?.abort();
      listingProjects.current?.abort();
      launchIntent.current = null;
    };
  }, [mounted, launchIntent]);

  useEffect(() => {
    const poll = () => {
      if (
        desktopDatabase.getSnapshot() ||
        !visible ||
        document.visibilityState !== 'visible'
      )
        return;
      void refresh();
      if (!listingProjects.current) void refreshProjects();
    };
    poll();
    const timer = setInterval(() => {
      poll();
    }, 4000);
    const visibility = () => {
      if (document.visibilityState !== 'visible') {
        launchIntent.current = null;
        browseFocus.current = null;
        listing.current?.abort();
        listingProjects.current?.abort();
      } else poll();
    };
    globalThis.addEventListener('focus', poll);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      clearInterval(timer);
      globalThis.removeEventListener('focus', poll);
      document.removeEventListener('visibilitychange', visibility);
      listing.current?.abort();
      listing.current = null;
      listingProjects.current?.abort();
      listingProjects.current = null;
    };
  }, [refresh, refreshProjects, visible, launchIntent, browseFocus]);

  return {
    sessions,
    setSessions,
    vmMachines,
    sessionsLoaded,
    projects,
    projectError,
    sessionError,
    refresh,
    refreshProjects,
  };
}
