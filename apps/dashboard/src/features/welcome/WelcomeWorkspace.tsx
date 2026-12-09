import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { IconButton } from '@cofy-x/axv-nextstep';
import type { DesktopAPI } from '@cofy-x/axv-nextstep';
import { useSharedDesktopAttention } from '../../shared/desktop/DesktopAttentionContext';
import { openCodexSession } from '../../shared/desktop/app-launchers';
import { useDraftNamespace } from '../../shared/drafts/context';
import { sessionCanContinue, sessionKey } from '../../shared/domains/codex/api';
import type { CodexSessionRecord } from '../../shared/domains/codex/api';
import {
  CodexResumeRequests,
  continueConversation,
} from '../../shared/domains/codex/continuation-requests';
import { computeStore } from '../../shared/domains/machines/compute-store';
import {
  currentGuestTerminalTarget,
  guestTerminalRequests,
  openGuestTerminal,
} from '../../shared/domains/machines/open-terminal';
import { machinesApi } from '../../shared/domains/machines/api';
import type { Machine } from '../../shared/domains/machines/api';
import { projectsAPI } from '../../shared/domains/projects/api';
import type { Project } from '../../shared/domains/projects/api';
import { vmProjectsAPI } from '../../shared/domains/projects/vm-api';
import type { VMProject } from '../../shared/domains/projects/vm-api';
import {
  WelcomeAttentionSection,
  WelcomeCodexSection,
  WelcomeMachinesSection,
  WelcomeProjectsSection,
} from './WelcomeWorkspaceSections';

export function WelcomeWorkspace({
  desktop,
  windowId,
  visible,
}: {
  desktop: DesktopAPI;
  windowId: string;
  visible?: boolean;
}) {
  const compute = useSyncExternalStore(
    computeStore.subscribeDesktop,
    computeStore.getDesktopSnapshot,
  );
  const {
    items: attentionItems,
    codexSessions,
    reviewJobs,
    refresh: refreshAttention,
  } = useSharedDesktopAttention();
  const { databaseId, clientId } = useDraftNamespace();
  const active = visible !== false && desktop.activeWindowId === windowId;
  const [hostProjects, setHostProjects] = useState<Project[]>([]);
  const [vmProjects, setVMProjects] = useState<VMProject[]>([]);
  const [focusTab, setFocusTab] = useState<
    'all' | 'alerts' | 'codex' | 'vms' | 'projects'
  >('all');
  const [refreshing, setRefreshing] = useState(false);
  const [openingTerminalId, setOpeningTerminalId] = useState('');
  const [continuingKey, setContinuingKey] = useState('');
  const [actionError, setActionError] = useState('');
  const mounted = useRef(true);
  const continuingRef = useRef(false);
  const resumeRequests = useRef(
    new CodexResumeRequests(
      JSON.stringify({ databaseId, clientId }),
      databaseId,
    ),
  );
  const hostId = compute.info?.configured ? compute.info.hostId || '' : '';

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const loadWorkspace = useCallback(
    async (signal?: AbortSignal) => {
      setRefreshing(true);
      try {
        const [hostResult, vmResult] = await Promise.allSettled([
          projectsAPI.list(),
          hostId
            ? vmProjectsAPI.list(hostId, signal)
            : Promise.resolve({ projects: [] as VMProject[] }),
        ]);
        if (!mounted.current || signal?.aborted) return;
        if (
          hostResult.status === 'fulfilled' &&
          Array.isArray(hostResult.value?.projects)
        )
          setHostProjects(hostResult.value.projects);
        if (
          vmResult.status === 'fulfilled' &&
          Array.isArray(vmResult.value?.projects)
        )
          setVMProjects(vmResult.value.projects);
      } finally {
        if (mounted.current && !signal?.aborted) setRefreshing(false);
      }
    },
    [hostId],
  );

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    void loadWorkspace(controller.signal);
    return () => controller.abort();
  }, [active, loadWorkspace]);

  const { activeSessions, recentSessions, codexAttentionCount } =
    useMemo(() => {
      const attentionIds = new Set(
        attentionItems
          .filter((item) => item.kind === 'codex')
          .map((item) => `${sessionKey(item.session)}:${item.session.runId}`),
      );
      const ordered = [...codexSessions].sort((a, b) =>
        b.createdAt.localeCompare(a.createdAt),
      );
      const running = ordered.filter(
        (session) =>
          !session.archivedAt &&
          !attentionIds.has(`${sessionKey(session)}:${session.runId}`) &&
          (session.status === 'running' || session.status === 'starting'),
      );
      const recent: CodexSessionRecord[] = [];
      const seenRecent = new Set<string>();
      for (const session of ordered) {
        if (session.archivedAt) continue;
        if (session.status === 'running' || session.status === 'starting')
          continue;
        if (attentionIds.has(`${sessionKey(session)}:${session.runId}`))
          continue;
        const key = sessionKey(session);
        if (seenRecent.has(key) || !sessionCanContinue(session)) continue;
        seenRecent.add(key);
        recent.push(session);
        if (recent.length >= 3) break;
      }
      return {
        activeSessions: running,
        recentSessions: recent,
        codexAttentionCount: attentionIds.size,
      };
    }, [attentionItems, codexSessions]);

  const pendingContinueKeys = new Set<string>();
  for (const session of recentSessions) {
    const key = sessionKey(session);
    if (resumeRequests.current.hasPending(key)) pendingContinueKeys.add(key);
  }

  const sortedMachines = [...compute.machines].sort((a, b) => {
    const rank = (status: string) =>
      status === 'running' ? 0 : status === 'starting' ? 1 : 2;
    return rank(a.status) - rank(b.status);
  });
  const visibleMachines = sortedMachines.slice(0, 4);
  const runningMachinesCount = compute.machines.filter(
    (machine) => machine.status === 'running',
  ).length;
  const totalProjects = vmProjects.length + hostProjects.length;
  const actionableReviewsCount = reviewJobs.filter(
    (job) => job.status !== 'stale',
  ).length;
  const hasContent =
    attentionItems.length > 0 ||
    activeSessions.length > 0 ||
    recentSessions.length > 0 ||
    visibleMachines.length > 0 ||
    totalProjects > 0;

  if (!hasContent) return null;

  async function openTerminal(machine: Machine) {
    if (openingTerminalId) return;
    const target = currentGuestTerminalTarget(machine);
    if (!target) return;
    setOpeningTerminalId(machine.id);
    setActionError('');
    try {
      const { terminals } = await machinesApi.terminals(
        target.id,
        target.hostId,
        AbortSignal.timeout(15000),
      );
      if (!mounted.current) return;
      const running = terminals.filter((item) => item.status === 'running');
      const session =
        running[0] ??
        (await guestTerminalRequests.execute(target.id, target.hostId));
      if (!mounted.current) return;
      const current = currentGuestTerminalTarget(target);
      if (current) openGuestTerminal(desktop, current, session);
    } catch (failure) {
      if (mounted.current)
        setActionError(
          failure instanceof Error ? failure.message : String(failure),
        );
    } finally {
      if (mounted.current) setOpeningTerminalId('');
    }
  }

  async function continueRecentSession(session: CodexSessionRecord) {
    if (continuingRef.current) return;
    continuingRef.current = true;
    const key = sessionKey(session);
    const expectedRequestId =
      resumeRequests.current.pendingRequestId(key) ?? null;
    setContinuingKey(key);
    setActionError('');
    try {
      const result = await continueConversation(
        desktop,
        session,
        resumeRequests.current,
        expectedRequestId,
      );
      if (result && mounted.current) {
        openCodexSession(desktop, result);
        refreshAttention();
      }
    } catch (failure) {
      if (mounted.current) {
        const reason =
          failure instanceof Error
            ? failure.message
            : 'Could not continue the conversation.';
        setActionError(
          resumeRequests.current.hasPending(key)
            ? `The continuation result is unknown. Choose Continue again to check the same request, or open the running session if it appears. ${reason}`
            : reason,
        );
      }
    } finally {
      continuingRef.current = false;
      if (mounted.current) setContinuingKey('');
    }
  }

  const codexCount =
    codexAttentionCount + activeSessions.length + recentSessions.length;
  const summaryParts = [
    runningMachinesCount > 0
      ? `${runningMachinesCount} VM${runningMachinesCount === 1 ? '' : 's'} running`
      : visibleMachines.length > 0
        ? `${compute.machines.length} VM${compute.machines.length === 1 ? '' : 's'}`
        : '',
    totalProjects > 0
      ? `${totalProjects} project${totalProjects === 1 ? '' : 's'}`
      : '',
    activeSessions.length + codexAttentionCount > 0
      ? `${activeSessions.length + codexAttentionCount} active session${activeSessions.length + codexAttentionCount === 1 ? '' : 's'}`
      : '',
    actionableReviewsCount > 0
      ? `${actionableReviewsCount} PR review${actionableReviewsCount === 1 ? '' : 's'}`
      : '',
  ].filter(Boolean);
  return (
    <section className="welcome-workspace" aria-label="Workspace overview">
      <div className="welcome-workspace-header">
        <div>
          <h2>Workspace</h2>
          {summaryParts.length > 0 && (
            <span className="welcome-workspace-summary">
              {summaryParts.join(' · ')}
            </span>
          )}
        </div>
        <IconButton
          icon="refresh"
          label="Refresh workspace"
          disabled={refreshing}
          onClick={() => {
            void computeStore.refresh();
            refreshAttention();
            void loadWorkspace();
          }}
        />
      </div>

      {actionError && (
        <p className="welcome-workspace-error" role="alert">
          {actionError}
        </p>
      )}

      <nav
        className="welcome-mobile-focus"
        aria-label="Mobile workspace focus"
        data-testid="welcome-mobile-focus"
      >
        {(
          [
            { id: 'all', label: 'All', count: 0 },
            {
              id: 'alerts',
              label: 'Alerts',
              count: attentionItems.length,
            },
            {
              id: 'codex',
              label: 'Codex',
              count: codexCount,
            },
            { id: 'vms', label: 'VMs', count: compute.machines.length },
            { id: 'projects', label: 'Projects', count: totalProjects },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            className={`welcome-focus-tab${focusTab === tab.id ? ' is-active' : ''}${tab.id === 'alerts' && tab.count > 0 ? ' is-attention' : ''}`}
            aria-pressed={focusTab === tab.id}
            data-focus-tab={tab.id}
            onClick={() => setFocusTab(tab.id)}
          >
            <span>{tab.label}</span>
            {tab.count > 0 && (
              <span className="welcome-focus-count">{tab.count}</span>
            )}
          </button>
        ))}
        <button
          type="button"
          className="welcome-focus-tab"
          onClick={() => desktop.openApp('notifications')}
        >
          Inbox
        </button>
      </nav>

      {focusTab === 'alerts' && attentionItems.length === 0 && (
        <p className="welcome-focus-empty" role="status">
          No pending approvals, alerts, or PR reviews right now.
        </p>
      )}

      {(focusTab === 'all' ||
        focusTab === 'alerts' ||
        focusTab === 'codex') && (
        <WelcomeAttentionSection
          desktop={desktop}
          items={
            focusTab === 'codex'
              ? attentionItems.filter((item) => item.kind === 'codex')
              : attentionItems
          }
        />
      )}

      {(focusTab === 'all' || focusTab === 'vms') && (
        <WelcomeMachinesSection
          desktop={desktop}
          machines={visibleMachines}
          openingTerminalId={openingTerminalId}
          onOpenTerminal={(machine) => void openTerminal(machine)}
        />
      )}

      {(focusTab === 'all' || focusTab === 'projects') && (
        <WelcomeProjectsSection
          desktop={desktop}
          vmProjects={vmProjects}
          hostProjects={hostProjects}
        />
      )}

      {(focusTab === 'all' || focusTab === 'codex') && (
        <WelcomeCodexSection
          desktop={desktop}
          activeSessions={activeSessions}
          recentSessions={recentSessions}
          continuingKey={continuingKey}
          pendingContinueKeys={pendingContinueKeys}
          onContinueSession={(session) => void continueRecentSession(session)}
        />
      )}
    </section>
  );
}
