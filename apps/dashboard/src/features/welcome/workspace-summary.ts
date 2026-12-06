import type { CodexSessionRecord } from '../../shared/domains/codex/api';
import type { Machine } from '../../shared/domains/machines/api';

function machineStatusRank(status: string): number {
  if (status === 'running') return 0;
  if (status === 'starting') return 1;
  return 2;
}

export interface WorkspaceSummary {
  attentionSessions: CodexSessionRecord[];
  activeSessions: CodexSessionRecord[];
  visibleMachines: Machine[];
  runningMachinesCount: number;
  totalProjects: number;
  hasContent: boolean;
  summaryParts: string[];
}

export function summarizeWorkspace({
  sessions,
  machines,
  vmProjectsCount,
  hostProjectsCount,
  maxVisibleMachines = 4,
}: {
  sessions: CodexSessionRecord[];
  machines: Machine[];
  vmProjectsCount: number;
  hostProjectsCount: number;
  maxVisibleMachines?: number;
}): WorkspaceSummary {
  const attentionSessions = sessions.filter(
    (session) => !session.archivedAt && session.activity?.needsAttention,
  );
  const activeSessions = sessions.filter(
    (session) =>
      !session.archivedAt &&
      !session.activity?.needsAttention &&
      (session.status === 'running' || session.status === 'starting'),
  );
  const visibleMachines = [...machines]
    .sort((a, b) => machineStatusRank(a.status) - machineStatusRank(b.status))
    .slice(0, maxVisibleMachines);
  const runningMachinesCount = machines.filter(
    (machine) => machine.status === 'running',
  ).length;
  const totalProjects = vmProjectsCount + hostProjectsCount;
  const hasContent =
    attentionSessions.length > 0 ||
    activeSessions.length > 0 ||
    visibleMachines.length > 0 ||
    totalProjects > 0;
  const liveSessionCount = activeSessions.length + attentionSessions.length;
  const summaryParts = [
    runningMachinesCount > 0
      ? `${runningMachinesCount} VM${runningMachinesCount === 1 ? '' : 's'} running`
      : visibleMachines.length > 0
        ? `${machines.length} VM${machines.length === 1 ? '' : 's'}`
        : '',
    totalProjects > 0
      ? `${totalProjects} project${totalProjects === 1 ? '' : 's'}`
      : '',
    liveSessionCount > 0
      ? `${liveSessionCount} active session${liveSessionCount === 1 ? '' : 's'}`
      : '',
  ].filter(Boolean);

  return {
    attentionSessions,
    activeSessions,
    visibleMachines,
    runningMachinesCount,
    totalProjects,
    hasContent,
    summaryParts,
  };
}
