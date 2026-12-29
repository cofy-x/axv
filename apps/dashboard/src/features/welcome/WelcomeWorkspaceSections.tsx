import { Button } from '@cofy-x/axv-nextstep';
import type { DesktopAPI } from '@cofy-x/axv-nextstep';
import type { DesktopAttentionItem } from '../../shared/desktop/attention';
import {
  isVMSession,
  sessionKey,
  sessionWindowTitle,
} from '../../shared/domains/codex/api';
import type { CodexSessionRecord } from '../../shared/domains/codex/api';
import {
  openCodexSession,
  openGitHubReviewTarget,
  openHostProject,
  openMachineInspector,
  openVMProject,
  openVMProjectVolume,
  openVMProjectsLauncher,
  openWorkflows,
} from '../../shared/desktop/app-launchers';
import type { ReviewJobSummary } from '../../shared/domains/github-review/inbox';
import type { Machine } from '../../shared/domains/machines/api';
import {
  guestTerminalReason,
  humanize,
} from '../../shared/domains/machines/presentation';
import type { Project } from '../../shared/domains/projects/api';
import { projectLabel } from '../../shared/domains/projects/presentation';
import type { VMProject } from '../../shared/domains/projects/vm-api';

function reviewSummary(job: ReviewJobSummary): string {
  const parts = [job.title || `${job.repository} #${job.number}`];
  const findings = job.findings?.length ?? 0;
  if (findings > 0)
    parts.push(`${findings} finding${findings === 1 ? '' : 's'}`);
  const pendingCandidates =
    job.candidates?.filter((candidate) => candidate.status === 'pending')
      .length ?? 0;
  if (pendingCandidates > 0)
    parts.push(
      `${pendingCandidates} candidate${pendingCandidates === 1 ? '' : 's'}`,
    );
  return parts.join(' · ');
}

export function WelcomeAttentionSection({
  desktop,
  items,
}: {
  desktop: DesktopAPI;
  items: DesktopAttentionItem[];
}) {
  if (items.length === 0) return null;
  return (
    <div className="welcome-section" role="region" aria-label="Action needed">
      <h3>Action needed</h3>
      <ul className="welcome-list">
        {items.slice(0, 5).map((item) =>
          item.kind === 'workflow' ? (
            <li key={item.id} className="welcome-item is-attention">
              <div className="welcome-item-main">
                <strong>
                  <span className="welcome-badge welcome-badge--attention">
                    {item.badge}
                  </span>
                  {item.workflow.name}
                </strong>
                <small>
                  Iteration {item.workflow.iteration} · {item.workflow.node}
                </small>
              </div>
              <Button
                primary
                onClick={() =>
                  openWorkflows(desktop, { runId: item.workflow.runId })
                }
              >
                Inspect
              </Button>
            </li>
          ) : item.kind === 'codex' ? (
            <li key={item.id} className="welcome-item is-attention">
              <div className="welcome-item-main">
                <strong>
                  <span className="welcome-badge welcome-badge--attention">
                    {item.badge}
                  </span>
                  {sessionWindowTitle(item.session)}
                </strong>
                <small>
                  {isVMSession(item.session)
                    ? `VM · ${item.session.machineName || item.session.machineId} · `
                    : ''}
                  {item.session.projectPath}
                </small>
              </div>
              <div className="welcome-item-actions">
                <Button
                  primary
                  onClick={() => openCodexSession(desktop, item.session)}
                >
                  Open
                </Button>
              </div>
            </li>
          ) : (
            <li key={item.id} className="welcome-item is-attention">
              <div className="welcome-item-main">
                <strong>
                  <span className="welcome-badge welcome-badge--review">
                    {item.badge}
                  </span>
                  {item.job.repository} #{item.job.number}
                </strong>
                <small>{reviewSummary(item.job)}</small>
              </div>
              <div className="welcome-item-actions">
                <Button
                  primary
                  onClick={() => openGitHubReviewTarget(desktop, item.job)}
                >
                  Review
                </Button>
              </div>
            </li>
          ),
        )}
      </ul>
    </div>
  );
}

export function WelcomeMachinesSection({
  desktop,
  machines,
  openingTerminalId,
  onOpenTerminal,
}: {
  desktop: DesktopAPI;
  machines: Machine[];
  openingTerminalId: string;
  onOpenTerminal: (machine: Machine) => void;
}) {
  if (machines.length === 0) return null;
  return (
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
        {machines.map((machine) => {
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
                  {humanize(machine.status)} · {machine.spec.resources.cpus} CPU
                  · {machine.spec.resources.memoryMiB} MiB
                </small>
              </div>
              <div className="welcome-item-actions">
                {canTerminal && (
                  <Button
                    disabled={openingTerminalId === machine.id}
                    onClick={() => onOpenTerminal(machine)}
                  >
                    {openingTerminalId === machine.id ? 'Opening…' : 'Terminal'}
                  </Button>
                )}
                {canOpenFiles && volumeId && (
                  <Button
                    onClick={() =>
                      openVMProjectVolume(desktop, {
                        hostId: machine.hostId,
                        machineId: machine.id,
                        volumeId,
                        title: `${machine.spec.name} — Project Files`,
                      })
                    }
                  >
                    Projects
                  </Button>
                )}
                <Button onClick={() => openMachineInspector(desktop, machine)}>
                  Inspect
                </Button>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function WelcomeProjectsSection({
  desktop,
  vmProjects,
  hostProjects,
}: {
  desktop: DesktopAPI;
  vmProjects: VMProject[];
  hostProjects: Project[];
}) {
  if (vmProjects.length + hostProjects.length === 0) return null;
  return (
    <div className="welcome-section" role="region" aria-label="Recent projects">
      <div className="welcome-section-heading">
        <h3>Projects</h3>
        <button
          type="button"
          className="welcome-section-link"
          onClick={() =>
            openVMProjectsLauncher(
              desktop,
              vmProjects.length > 0 ? { location: 'vm' } : undefined,
            )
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
                  openVMProject(desktop, {
                    projectId: project.id,
                    hostId: project.hostId,
                    title: `VM · ${project.name}`,
                  })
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
                      openHostProject(desktop, {
                        projectId: project.id,
                        title: label,
                      })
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
  );
}

export function WelcomeCodexSection({
  desktop,
  activeSessions,
  recentSessions,
  continuingKey,
  pendingContinueKeys,
  onContinueSession,
}: {
  desktop: DesktopAPI;
  activeSessions: CodexSessionRecord[];
  recentSessions: CodexSessionRecord[];
  continuingKey: string;
  pendingContinueKeys: Set<string>;
  onContinueSession: (session: CodexSessionRecord) => void;
}) {
  return (
    <>
      {activeSessions.length > 0 && (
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

      {recentSessions.length > 0 && (
        <div
          className="welcome-section"
          role="region"
          aria-label="Recent Codex sessions"
        >
          <div className="welcome-section-heading">
            <h3>Recent Codex Sessions</h3>
            {activeSessions.length === 0 && (
              <button
                type="button"
                className="welcome-section-link"
                onClick={() => desktop.openApp('codex')}
              >
                All sessions
              </button>
            )}
          </div>
          <ul className="welcome-list">
            {recentSessions.map((session) => {
              const key = sessionKey(session);
              const isContinuing = continuingKey === key;
              const isPending = pendingContinueKeys.has(key);
              return (
                <li key={`${key}:${session.runId}`} className="welcome-item">
                  <div className="welcome-item-main">
                    <strong>{sessionWindowTitle(session)}</strong>
                    <small>
                      {isVMSession(session)
                        ? `VM · ${session.machineName || session.machineId} · `
                        : ''}
                      {session.projectPath}
                    </small>
                  </div>
                  <div className="welcome-item-actions">
                    <Button
                      disabled={!!continuingKey}
                      onClick={() => onContinueSession(session)}
                    >
                      {isContinuing
                        ? 'Continuing…'
                        : isPending
                          ? 'Resolve Continue'
                          : 'Continue'}
                    </Button>
                    <Button onClick={() => openCodexSession(desktop, session)}>
                      Open
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </>
  );
}
