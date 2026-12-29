import { continueConversation } from '../../shared/desktop/codex-continuation';
import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  Button,
  ButtonGroup,
  IconButton,
  PixelIcon,
} from '@cofy-x/axv-nextstep';
import type { DesktopAPI } from '@cofy-x/axv-nextstep';
import { useSharedDesktopAttention } from '../../shared/desktop/DesktopAttentionContext';
import {
  openCodexSession,
  openNotificationHistory,
} from '../../shared/desktop/app-launchers';
import { useDraftNamespace } from '../../shared/drafts/context';
import { sessionKey } from '../../shared/domains/codex/api';
import type { CodexSessionRecord } from '../../shared/domains/codex/api';
import { CodexResumeRequests } from '../../shared/domains/codex/continuation-requests';
import { computeStore } from '../../shared/domains/machines/compute-store';
import {
  currentGuestTerminalTarget,
  guestTerminalRequests,
  openGuestTerminal,
} from '../../shared/domains/machines/open-terminal';
import { machinesApi } from '../../shared/domains/machines/api';
import type { Machine } from '../../shared/domains/machines/api';
import { projectsAPI } from '../../shared/domains/projects/api';
import { vmProjectsAPI } from '../../shared/domains/projects/vm-api';
import type { VMProject } from '../../shared/domains/projects/vm-api';
import {
  WelcomeAttentionSection,
  WelcomeCodexSection,
  WelcomeMachinesSection,
  WelcomeProjectsSection,
} from './WelcomeWorkspaceSections';
import {
  deriveWelcomeOverview,
  initialWelcomeWorkspaceState,
  welcomeWorkspaceReducer,
} from './welcome-state';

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
  const { databaseId } = useDraftNamespace();
  const active = visible !== false && desktop.activeWindowId === windowId;
  const [state, dispatch] = useReducer(
    welcomeWorkspaceReducer,
    initialWelcomeWorkspaceState,
  );
  const {
    hostProjects,
    vmProjects,
    focusTab,
    refreshing,
    openingTerminalId,
    continuingKey,
    actionError,
  } = state;
  const mounted = useRef(true);
  const continuingRef = useRef(false);
  const [resumeRequests] = useState(() => new CodexResumeRequests(databaseId));
  const hostId = compute.info?.configured ? compute.info.hostId || '' : '';

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const loadWorkspace = useCallback(
    async (signal?: AbortSignal) => {
      dispatch({ type: 'refreshStart' });
      try {
        const [hostResult, vmResult] = await Promise.allSettled([
          projectsAPI.list(),
          hostId
            ? vmProjectsAPI.list(hostId, signal)
            : Promise.resolve({ projects: [] as VMProject[] }),
        ]);
        if (!mounted.current || signal?.aborted) return;
        dispatch({
          type: 'refreshDone',
          hostProjects:
            hostResult.status === 'fulfilled' &&
            Array.isArray(hostResult.value?.projects)
              ? hostResult.value.projects
              : undefined,
          vmProjects:
            vmResult.status === 'fulfilled' &&
            Array.isArray(vmResult.value?.projects)
              ? vmResult.value.projects
              : undefined,
        });
      } catch {
        if (mounted.current && !signal?.aborted)
          dispatch({ type: 'refreshDone' });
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

  const {
    activeSessions,
    recentSessions,
    codexCount,
    visibleMachines,
    totalProjects,
    hasContent,
    summaryParts,
  } = useMemo(
    () =>
      deriveWelcomeOverview({
        attentionItems,
        codexSessions,
        machines: compute.machines,
        hostProjects,
        vmProjects,
        reviewJobs,
      }),
    [
      attentionItems,
      codexSessions,
      compute.machines,
      hostProjects,
      vmProjects,
      reviewJobs,
    ],
  );

  const pendingContinueKeys = new Set<string>();
  for (const session of recentSessions) {
    const key = sessionKey(session);
    if (resumeRequests.pending(key)) pendingContinueKeys.add(key);
  }

  const filters = [
    { id: 'all', label: 'All', count: 0, empty: '' },
    {
      id: 'alerts',
      label: 'Alerts',
      count: attentionItems.length,
      empty: 'No pending approvals, alerts, or PR reviews right now.',
    },
    {
      id: 'codex',
      label: 'Codex',
      count: codexCount,
      empty: 'No active or recent Codex sessions.',
    },
    {
      id: 'vms',
      label: 'VMs',
      count: compute.machines.length,
      empty: 'No virtual machines.',
    },
    {
      id: 'projects',
      label: 'Projects',
      count: totalProjects,
      empty: 'No projects.',
    },
  ] as const;
  const emptyFocus = filters.find(
    (tab) => tab.id === focusTab && tab.count === 0,
  )?.empty;

  async function openTerminal(machine: Machine) {
    if (openingTerminalId) return;
    const target = currentGuestTerminalTarget(machine);
    if (!target) return;
    dispatch({ type: 'openTerminalStart', machineId: machine.id });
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
        dispatch({
          type: 'actionError',
          error: failure instanceof Error ? failure.message : String(failure),
        });
    } finally {
      if (mounted.current) dispatch({ type: 'openTerminalDone' });
    }
  }

  async function continueRecentSession(session: CodexSessionRecord) {
    if (continuingRef.current) return;
    continuingRef.current = true;
    const key = sessionKey(session);
    const expectedRequestId = resumeRequests.pending(key)?.requestId ?? null;
    dispatch({ type: 'continueStart', key });
    try {
      const result = await continueConversation(
        desktop,
        session,
        resumeRequests,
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
        dispatch({
          type: 'actionError',
          error: resumeRequests.pending(key)
            ? `The continuation result is unknown. Choose Continue again to check the same request, or open the running session if it appears. ${reason}`
            : reason,
        });
      }
    } finally {
      continuingRef.current = false;
      if (mounted.current) dispatch({ type: 'continueDone' });
    }
  }

  return (
    <section className="welcome-workspace" aria-label="Workspace overview">
      <div className="welcome-workspace-header">
        <div className="welcome-workspace-title">
          <h2>Workspace</h2>
          {summaryParts.length > 0 && (
            <span className="welcome-workspace-summary">
              {summaryParts.join(' · ')}
            </span>
          )}
        </div>
        <Button onClick={() => desktop.openApp('workflows')}>Workflows</Button>
        <Button onClick={() => openNotificationHistory(desktop)}>Inbox</Button>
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

      {!hasContent ? (
        <div className="app-empty-state">
          <PixelIcon name="workspace" size={32} />
          <div>
            <strong>Recent work</strong>
            <p>
              Your VMs, projects and Codex sessions appear here. Use <b>Jump</b>{' '}
              in the top bar to find an app or switch windows.
            </p>
          </div>
        </div>
      ) : (
        <ButtonGroup label="Filter workspace" className="welcome-focus">
          {filters.map((tab) => (
            <Button
              key={tab.id}
              className={
                tab.id === 'alerts' && tab.count > 0 ? 'is-attention' : ''
              }
              aria-pressed={focusTab === tab.id}
              data-focus-tab={tab.id}
              onClick={() => dispatch({ type: 'setFocusTab', tab: tab.id })}
            >
              <span>{tab.label}</span>
              {tab.count > 0 && (
                <span className="welcome-focus-count">{tab.count}</span>
              )}
            </Button>
          ))}
        </ButtonGroup>
      )}

      {hasContent && emptyFocus && (
        <p className="welcome-focus-empty" role="status">
          {emptyFocus}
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
