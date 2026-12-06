import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { Button, IconButton } from '@cofy-x/axv-nextstep';
import type { DesktopAPI } from '@cofy-x/axv-nextstep';
import {
  codexAPI,
  sessionKey,
  sessionWindowTitle,
} from '../../shared/domains/codex/api';
import type { CodexSessionRecord } from '../../shared/domains/codex/api';
import { vmCodexAPI } from '../../shared/domains/codex/vm-api';
import { useCodexAvailability } from '../../shared/domains/codex/CodexContext';
import { openCodexSession } from '../../shared/desktop/app-launchers';
import { computeStore } from '../../shared/domains/machines/compute-store';
import { openMachineInspector } from '../../shared/desktop/app-launchers';
import {
  currentGuestTerminalTarget,
  guestTerminalRequests,
  openGuestTerminal,
} from '../../shared/domains/machines/open-terminal';
import { machinesApi } from '../../shared/domains/machines/api';
import type { Machine } from '../../shared/domains/machines/api';
import {
  guestTerminalReason,
  humanize,
} from '../../shared/domains/machines/presentation';
import { projectsAPI } from '../../shared/domains/projects/api';
import type { Project } from '../../shared/domains/projects/api';
import { projectLabel } from '../../shared/domains/projects/presentation';
import { vmProjectsAPI } from '../../shared/domains/projects/vm-api';
import type { VMProject } from '../../shared/domains/projects/vm-api';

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
  const { info: codexInfo } = useCodexAvailability();
  const codexReady = codexInfo?.ready === true;
  const active = visible !== false && desktop.activeWindowId === windowId;
  const [sessions, setSessions] = useState<CodexSessionRecord[]>([]);
  const [hostProjects, setHostProjects] = useState<Project[]>([]);
  const [vmProjects, setVMProjects] = useState<VMProject[]>([]);
  const [focusTab, setFocusTab] = useState<
    'all' | 'alerts' | 'codex' | 'vms' | 'projects'
  >('all');
  const [refreshing, setRefreshing] = useState(false);
  const [openingTerminalId, setOpeningTerminalId] = useState('');
  const [actionError, setActionError] = useState('');
  const mounted = useRef(true);
  const hostId = compute.info?.configured ? compute.info.hostId || '' : '';

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const codexMachinesRef = useRef<Machine[]>([]);
  codexMachinesRef.current = compute.machines.filter(
    (machine) =>
      machine.status === 'running' &&
      machine.ready &&
      machine.guestCapabilities?.includes('codex'),
  );
  const codexMachineIds = codexMachinesRef.current.map((m) => m.id).join(',');

  const loadWorkspace = useCallback(
    async (signal?: AbortSignal) => {
      setRefreshing(true);
      try {
        const vmTargets = codexMachinesRef.current;
        const [codexResult, hostResult, vmResult, vmCodexResult] =
          await Promise.allSettled([
            codexReady
              ? codexAPI.list(signal)
              : Promise.resolve({ sessions: [] as CodexSessionRecord[] }),
            projectsAPI.list(),
            hostId
              ? vmProjectsAPI.list(hostId, signal)
              : Promise.resolve({ projects: [] as VMProject[] }),
            Promise.all(
              vmTargets.map((machine) =>
                vmCodexAPI
                  .list(
                    {
                      hostId: machine.hostId,
                      machineId: machine.id,
                      machineName: machine.spec.name || machine.id,
                    },
                    signal,
                  )
                  .then((res) => res.sessions)
                  .catch(() => [] as CodexSessionRecord[]),
              ),
            ),
          ]);
        if (!mounted.current || signal?.aborted) return;
        const hostList =
          codexResult.status === 'fulfilled' &&
          Array.isArray(codexResult.value?.sessions)
            ? codexResult.value.sessions
            : [];
        const vmList =
          vmCodexResult.status === 'fulfilled'
            ? vmCodexResult.value.flat()
            : [];
        setSessions([...hostList, ...vmList]);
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
    [codexReady, hostId],
  );

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    void loadWorkspace(controller.signal);
    return () => controller.abort();
  }, [active, loadWorkspace, codexMachineIds]);

  const attentionSessions = sessions.filter(
    (session) => !session.archivedAt && session.activity?.needsAttention,
  );
  const activeSessions = sessions.filter(
    (session) =>
      !session.archivedAt &&
      !session.activity?.needsAttention &&
      (session.status === 'running' || session.status === 'starting'),
  );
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
  const hasContent =
    attentionSessions.length > 0 ||
    activeSessions.length > 0 ||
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

  const summaryParts = [
    runningMachinesCount > 0
      ? `${runningMachinesCount} VM${runningMachinesCount === 1 ? '' : 's'} running`
      : visibleMachines.length > 0
        ? `${compute.machines.length} VM${compute.machines.length === 1 ? '' : 's'}`
        : '',
    totalProjects > 0
      ? `${totalProjects} project${totalProjects === 1 ? '' : 's'}`
      : '',
    activeSessions.length + attentionSessions.length > 0
      ? `${activeSessions.length + attentionSessions.length} active session${activeSessions.length + attentionSessions.length === 1 ? '' : 's'}`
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
              count: attentionSessions.length,
            },
            {
              id: 'codex',
              label: 'Codex',
              count: attentionSessions.length + activeSessions.length,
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

      {focusTab === 'alerts' && attentionSessions.length === 0 && (
        <p className="welcome-focus-empty" role="status">
          No pending approvals or alerts right now.
        </p>
      )}

      {(focusTab === 'all' || focusTab === 'alerts' || focusTab === 'codex') &&
        attentionSessions.length > 0 && (
          <div
            className="welcome-section"
            role="region"
            aria-label="Action needed"
          >
            <h3>Action needed</h3>
            <ul className="welcome-list">
              {attentionSessions.slice(0, 3).map((session) => (
                <li
                  key={sessionKey(session)}
                  className="welcome-item is-attention"
                >
                  <div className="welcome-item-main">
                    <strong>{sessionWindowTitle(session)}</strong>
                    <small>
                      {humanize(session.activity?.state || session.status)} ·{' '}
                      {session.projectPath}
                    </small>
                  </div>
                  <div className="welcome-item-actions">
                    <Button
                      primary
                      onClick={() => openCodexSession(desktop, session)}
                    >
                      Open
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        )}

      {(focusTab === 'all' || focusTab === 'vms') &&
        visibleMachines.length > 0 && (
          <div
            className="welcome-section"
            role="region"
            aria-label="Recent virtual machines"
          >
            <div className="welcome-section-heading">
              <h3>Virtual Machines</h3>
              <button
                type="button"
                className="welcome-section-link"
                onClick={() => desktop.openApp('machines')}
              >
                View all
              </button>
            </div>
            <ul className="welcome-list">
              {visibleMachines.map((machine) => {
                const volumeId = machine.spec.volumeId;
                const canOpenFiles =
                  !!volumeId &&
                  machine.spec.retainVolume &&
                  machine.status === 'running' &&
                  machine.desired === 'running' &&
                  machine.ready &&
                  !!machine.guestCapabilities?.includes('project-files');
                const canTerminal = !guestTerminalReason(machine);
                return (
                  <li
                    key={`${machine.hostId}:${machine.id}`}
                    className="welcome-item"
                  >
                    <div className="welcome-item-main">
                      <strong>
                        <span
                          className="welcome-status-dot"
                          data-status={machine.status}
                          aria-hidden="true"
                        />
                        {machine.spec.name}
                      </strong>
                      <small>
                        {humanize(machine.status)} ·{' '}
                        {machine.spec.resources.cpus} CPU ·{' '}
                        {machine.spec.resources.memoryMiB} MiB
                      </small>
                    </div>
                    <div className="welcome-item-actions">
                      {canTerminal && (
                        <Button
                          disabled={openingTerminalId === machine.id}
                          onClick={() => void openTerminal(machine)}
                        >
                          {openingTerminalId === machine.id
                            ? 'Opening…'
                            : 'Terminal'}
                        </Button>
                      )}
                      {canOpenFiles && volumeId && (
                        <Button
                          onClick={() =>
                            desktop.openApp(
                              'project-files',
                              {
                                hostId: machine.hostId,
                                machineId: machine.id,
                                vmProjectVolumeId: volumeId,
                              },
                              { title: `${machine.spec.name} — Project Files` },
                            )
                          }
                        >
                          Projects
                        </Button>
                      )}
                      <Button
                        onClick={() => openMachineInspector(desktop, machine)}
                      >
                        Inspect
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>
        )}

      {(focusTab === 'all' || focusTab === 'projects') && totalProjects > 0 && (
        <div
          className="welcome-section"
          role="region"
          aria-label="Recent projects"
        >
          <div className="welcome-section-heading">
            <h3>Projects</h3>
            <button
              type="button"
              className="welcome-section-link"
              onClick={() =>
                desktop.openApp('project-files', {
                  ...(vmProjects.length > 0 ? { projectLocation: 'vm' } : {}),
                })
              }
            >
              Manage
            </button>
          </div>
          <ul className="welcome-list">
            {vmProjects.slice(0, 4).map((project) => (
              <li key={`vm:${project.id}`} className="welcome-item">
                <div className="welcome-item-main">
                  <strong>
                    <span className="welcome-badge">VM</span>
                    {project.name}
                  </strong>
                  <small>{project.root || 'Volume root'}</small>
                </div>
                <div className="welcome-item-actions">
                  <Button
                    onClick={() =>
                      desktop.openApp(
                        'project-files',
                        { vmProjectId: project.id, hostId: project.hostId },
                        { title: `VM · ${project.name}` },
                      )
                    }
                  >
                    Open
                  </Button>
                </div>
              </li>
            ))}
            {hostProjects
              .slice(0, Math.max(0, 6 - Math.min(vmProjects.length, 4)))
              .map((project) => {
                const label = projectLabel(project, hostProjects);
                return (
                  <li key={`host:${project.id}`} className="welcome-item">
                    <div className="welcome-item-main">
                      <strong>
                        <span className="welcome-badge">Host</span>
                        {label}
                      </strong>
                      <small>{project.rootPath}</small>
                    </div>
                    <div className="welcome-item-actions">
                      <Button
                        onClick={() =>
                          desktop.openApp(
                            'project-files',
                            { projectId: project.id },
                            { title: label },
                          )
                        }
                      >
                        Open
                      </Button>
                    </div>
                  </li>
                );
              })}
          </ul>
        </div>
      )}

      {(focusTab === 'all' || focusTab === 'codex') &&
        activeSessions.length > 0 && (
          <div
            className="welcome-section"
            role="region"
            aria-label="Active Codex sessions"
          >
            <div className="welcome-section-heading">
              <h3>Active Codex Sessions</h3>
              <button
                type="button"
                className="welcome-section-link"
                onClick={() => desktop.openApp('codex')}
              >
                All sessions
              </button>
            </div>
            <ul className="welcome-list">
              {activeSessions.slice(0, 3).map((session) => (
                <li key={sessionKey(session)} className="welcome-item">
                  <div className="welcome-item-main">
                    <strong>{sessionWindowTitle(session)}</strong>
                    <small>{session.projectPath}</small>
                  </div>
                  <div className="welcome-item-actions">
                    <Button onClick={() => openCodexSession(desktop, session)}>
                      Open
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        )}
    </section>
  );
}
