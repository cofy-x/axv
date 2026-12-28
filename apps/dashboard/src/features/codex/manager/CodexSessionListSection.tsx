import { Button, ButtonGroup, PixelIcon } from '@cofy-x/axv-nextstep';
import type { DesktopAPI } from '@cofy-x/axv-nextstep';
import { sessionKey, sessionTitle } from '../../../shared/domains/codex/api';
import type { CodexSessionRecord } from '../../../shared/domains/codex/api';
import { CodexSessionRow } from './CodexSessionRow';

type SessionFilter = 'unarchived' | 'archived' | 'attention';

interface CodexSessionListSectionProps {
  desktop: DesktopAPI;
  startNotice: string;
  attentionCount: number;
  filter: SessionFilter;
  targetFilter: 'all' | 'host' | 'vm';
  showVMControls: boolean;
  hasVMSessions: boolean;
  sessionsLoaded: boolean;
  workingCount: number;
  sessionError: string;
  visibleSessions: CodexSessionRecord[];
  sessionNameCounts: Map<string, number>;
  canStart: boolean;
  pendingRequestId: (key: string) => string | undefined;
  continuing: string | null;
  reviewing: string | null;
  changingMetadata: string | null;
  ending: string | null;
  onShowAttention: () => void;
  onTargetFilterChange: (target: 'all' | 'host' | 'vm') => void;
  onSelectFilter: (filter: 'unarchived' | 'archived') => void;
  onClearNotice: () => void;
  onCreateDefault?: () => void;
  onToggleFolder?: () => void;
  onOpenMachines?: () => void;
  onContinue: (target: CodexSessionRecord, requestId: string | null) => void;
  onReview: (target: CodexSessionRecord) => void;
  onChangeMetadata: (
    target: CodexSessionRecord,
    action: 'rename' | 'archive',
  ) => void;
  onEnd: (target: CodexSessionRecord) => void;
  onError: (message: string) => void;
}

export function CodexSessionListSection({
  desktop,
  startNotice,
  attentionCount,
  filter,
  targetFilter,
  showVMControls,
  hasVMSessions,
  sessionsLoaded,
  workingCount,
  sessionError,
  visibleSessions,
  sessionNameCounts,
  canStart,
  pendingRequestId,
  continuing,
  reviewing,
  changingMetadata,
  ending,
  onShowAttention,
  onTargetFilterChange,
  onSelectFilter,
  onClearNotice,
  onCreateDefault,
  onToggleFolder,
  onOpenMachines,
  onContinue,
  onReview,
  onChangeMetadata,
  onEnd,
  onError,
}: CodexSessionListSectionProps) {
  return (
    <section
      className="codex-section codex-sessions"
      aria-label="Codex sessions"
    >
      {startNotice && (
        <p
          className="codex-note"
          role="status"
          data-testid="codex-start-notice"
        >
          {startNotice}
        </p>
      )}
      <div className="codex-session-heading">
        <div className="codex-session-title">
          <h2>Sessions</h2>
          {attentionCount > 0 && (
            <Button
              className="codex-action-link"
              data-testid="codex-action-needed"
              aria-label={`Action needed (${attentionCount})`}
              title={`Action needed (${attentionCount})`}
              aria-pressed={filter === 'attention'}
              onClick={onShowAttention}
            >
              <span aria-hidden="true">Action needed ·</span>
              <span aria-hidden="true">{attentionCount}</span>
            </Button>
          )}
          {(!sessionsLoaded || workingCount > 0) && (
            <p
              className="codex-activity-summary"
              role="status"
              data-testid="codex-activity-summary"
            >
              {sessionsLoaded
                ? `${workingCount} working${sessionError ? ' · Outdated' : ''}`
                : sessionError
                  ? 'Session activity unavailable'
                  : 'Loading session activity…'}
            </p>
          )}
        </div>
        <div className="codex-session-filters">
          {showVMControls && (
            <ButtonGroup label="Target filter">
              {(['all', 'host', 'vm'] as const).map((target) => (
                <Button
                  key={target}
                  aria-pressed={targetFilter === target}
                  data-target-filter={target}
                  onClick={() => onTargetFilterChange(target)}
                >
                  {target === 'all' ? 'All' : target === 'host' ? 'Host' : 'VM'}
                </Button>
              ))}
            </ButtonGroup>
          )}
          <ButtonGroup label="Session list">
            <Button
              aria-pressed={filter === 'unarchived'}
              data-session-filter="unarchived"
              onClick={() => onSelectFilter('unarchived')}
            >
              Unarchived
            </Button>
            <Button
              aria-pressed={filter === 'archived'}
              data-session-filter="archived"
              onClick={() => onSelectFilter('archived')}
            >
              Archived
            </Button>
          </ButtonGroup>
        </div>
      </div>
      {filter === 'attention' && (
        <p className="codex-note">Includes archived.</p>
      )}
      {sessionError && (
        <p className="app-error" role="alert">
          Session activity may be outdated. {sessionError}
        </p>
      )}
      {sessionsLoaded && !visibleSessions.length && !sessionError && (
        <div className="app-empty-state codex-empty">
          <PixelIcon name="companion" size={32} />
          <div>
            <strong>
              {filter === 'attention'
                ? 'No action needed.'
                : filter === 'archived'
                  ? 'No archived sessions.'
                  : 'No unarchived sessions.'}
            </strong>
            <p>
              {filter === 'attention'
                ? 'Sessions needing a response or review appear here.'
                : filter === 'archived'
                  ? 'Archive a session from its More menu to keep it here.'
                  : 'New Session uses the default folder. New in Folder starts in another project.'}
            </p>
            {filter === 'unarchived' && (onCreateDefault || onToggleFolder) && (
              <div className="app-actions" style={{ marginTop: 8 }}>
                {onCreateDefault && (
                  <Button
                    primary
                    disabled={!canStart}
                    onClick={onCreateDefault}
                  >
                    Start session
                  </Button>
                )}
                {onToggleFolder && (
                  <Button disabled={!canStart} onClick={onToggleFolder}>
                    Choose folder…
                  </Button>
                )}
                {!showVMControls && onOpenMachines && (
                  <Button onClick={onOpenMachines}>Set up VMs</Button>
                )}
              </div>
            )}
          </div>
        </div>
      )}
      <ul className="codex-session-list">
        {visibleSessions.map((session) => {
          const key = sessionKey(session);
          return (
            <CodexSessionRow
              key={key}
              desktop={desktop}
              session={session}
              hasVMSessions={hasVMSessions}
              duplicateTitle={
                (sessionNameCounts.get(sessionTitle(session)) || 0) > 1
              }
              filter={filter}
              sessionError={sessionError}
              canStart={canStart}
              pendingRequestId={pendingRequestId(key)}
              continuing={continuing}
              reviewing={reviewing}
              changingMetadata={changingMetadata}
              ending={ending}
              onClearNotice={onClearNotice}
              onContinue={onContinue}
              onReview={onReview}
              onChangeMetadata={onChangeMetadata}
              onEnd={onEnd}
              onError={onError}
            />
          );
        })}
      </ul>
    </section>
  );
}
