import { sessionCanContinue, sessionKey } from '../../shared/domains/codex/api';
import type { CodexSessionRecord } from '../../shared/domains/codex/api';
import type { DesktopAttentionItem } from '../../shared/desktop/attention';
import type { Machine } from '../../shared/domains/machines/api';
import type { Project } from '../../shared/domains/projects/api';
import type { VMProject } from '../../shared/domains/projects/vm-api';
import type { ReviewJobSummary } from '../../shared/domains/github-review/inbox';

export type WelcomeFocusTab = 'all' | 'alerts' | 'codex' | 'vms' | 'projects';

export interface WelcomeWorkspaceState {
  hostProjects: Project[];
  vmProjects: VMProject[];
  focusTab: WelcomeFocusTab;
  refreshing: boolean;
  openingTerminalId: string;
  continuingKey: string;
  actionError: string;
}

export type WelcomeWorkspaceAction =
  | { type: 'setFocusTab'; tab: WelcomeFocusTab }
  | { type: 'refreshStart' }
  | { type: 'refreshDone'; hostProjects?: Project[]; vmProjects?: VMProject[] }
  | { type: 'openTerminalStart'; machineId: string }
  | { type: 'openTerminalDone' }
  | { type: 'continueStart'; key: string }
  | { type: 'continueDone' }
  | { type: 'actionError'; error: string };

export const initialWelcomeWorkspaceState: WelcomeWorkspaceState = {
  hostProjects: [],
  vmProjects: [],
  focusTab: 'all',
  refreshing: false,
  openingTerminalId: '',
  continuingKey: '',
  actionError: '',
};

export function welcomeWorkspaceReducer(
  state: WelcomeWorkspaceState,
  action: WelcomeWorkspaceAction,
): WelcomeWorkspaceState {
  switch (action.type) {
    case 'setFocusTab':
      return { ...state, focusTab: action.tab };
    case 'refreshStart':
      return { ...state, refreshing: true };
    case 'refreshDone':
      return {
        ...state,
        refreshing: false,
        hostProjects: action.hostProjects ?? state.hostProjects,
        vmProjects: action.vmProjects ?? state.vmProjects,
      };
    case 'openTerminalStart':
      return {
        ...state,
        openingTerminalId: action.machineId,
        actionError: '',
      };
    case 'openTerminalDone':
      return { ...state, openingTerminalId: '' };
    case 'continueStart':
      return { ...state, continuingKey: action.key, actionError: '' };
    case 'continueDone':
      return { ...state, continuingKey: '' };
    case 'actionError':
      return { ...state, actionError: action.error };
  }
}

export function deriveWelcomeOverview({
  attentionItems,
  codexSessions,
  machines,
  hostProjects,
  vmProjects,
  reviewJobs,
}: {
  attentionItems: DesktopAttentionItem[];
  codexSessions: CodexSessionRecord[];
  machines: Machine[];
  hostProjects: Project[];
  vmProjects: VMProject[];
  reviewJobs: ReviewJobSummary[];
}) {
  const attentionIds = new Set(
    attentionItems
      .filter((item) => item.kind === 'codex')
      .map((item) => `${sessionKey(item.session)}:${item.session.runId}`),
  );
  const ordered = [...codexSessions].sort((a, b) =>
    b.createdAt.localeCompare(a.createdAt),
  );
  const activeSessions = ordered.filter(
    (session) =>
      !session.archivedAt &&
      !attentionIds.has(`${sessionKey(session)}:${session.runId}`) &&
      (session.status === 'running' || session.status === 'starting'),
  );
  const recentSessions: CodexSessionRecord[] = [];
  const seenRecent = new Set<string>();
  for (const session of ordered) {
    if (session.archivedAt) continue;
    if (session.status === 'running' || session.status === 'starting') continue;
    if (attentionIds.has(`${sessionKey(session)}:${session.runId}`)) continue;
    const key = sessionKey(session);
    if (seenRecent.has(key) || !sessionCanContinue(session)) continue;
    seenRecent.add(key);
    recentSessions.push(session);
    if (recentSessions.length >= 3) break;
  }

  const codexAttentionCount = attentionIds.size;
  const sortedMachines = [...machines].sort((a, b) => {
    const rank = (status: string) =>
      status === 'running' ? 0 : status === 'starting' ? 1 : 2;
    return rank(a.status) - rank(b.status);
  });
  const visibleMachines = sortedMachines.slice(0, 4);
  const runningMachinesCount = machines.filter(
    (machine) => machine.status === 'running',
  ).length;
  const totalProjects = vmProjects.length + hostProjects.length;
  const actionableReviewsCount = reviewJobs.filter(
    (job) => job.status !== 'stale',
  ).length;
  const codexCount =
    codexAttentionCount + activeSessions.length + recentSessions.length;
  const hasContent =
    attentionItems.length > 0 ||
    activeSessions.length > 0 ||
    recentSessions.length > 0 ||
    visibleMachines.length > 0 ||
    totalProjects > 0;

  const summaryParts = [
    runningMachinesCount > 0
      ? `${runningMachinesCount} VM${runningMachinesCount === 1 ? '' : 's'} running`
      : visibleMachines.length > 0
        ? `${machines.length} VM${machines.length === 1 ? '' : 's'}`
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

  return {
    activeSessions,
    recentSessions,
    codexAttentionCount,
    codexCount,
    visibleMachines,
    runningMachinesCount,
    totalProjects,
    actionableReviewsCount,
    hasContent,
    summaryParts,
  };
}
