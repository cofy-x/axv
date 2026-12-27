import { Button, IconButton } from '@cofy-x/axv-nextstep';
import type { DesktopAPI, MenuItem } from '@cofy-x/axv-nextstep';
import type { WindowCommands } from '../../../shared/desktop/window-commands';
import { VMProjectSwitch } from '../../../shared/desktop/VMProjectSwitch';
import { reportError } from '../../../shared/desktop/dialogs';
import {
  isVMSession,
  projectName,
  sessionCanContinue,
  sessionCanEnd,
  sessionTitle,
} from '../../../shared/domains/codex/api';
import type { CodexSessionRecord } from '../../../shared/domains/codex/api';
import type { CodexConnectionState } from '../session';
import { CodexActivity } from '../CodexActivity';
import {
  activityLabel,
  canReviewActivity,
  shouldShowSessionActivity,
} from '../../../shared/domains/codex/activity';
import { codexMoreMenu } from '../menus';
import { openCodexSession } from '../../../shared/desktop/app-launchers';
import type { SwitchableSessions } from './useCodexSessionSwitcher';

export interface CodexTerminalToolbarProps {
  desktop: DesktopAPI;
  commands: WindowCommands;
  windowId: string;
  isVM: boolean;
  vmMachineName: string;
  state: CodexConnectionState;
  canReconnect: boolean;
  canContinue: boolean;
  continuing: boolean;
  resumePending?: string;
  activeRun?: string;
  metadataError: string;
  feedback: string;
  onDismissFeedback?: () => void;
  reviewing: boolean;
  switcher: SwitchableSessions & { refresh: () => void };
  onInterrupt: () => void;
  onReconnect: () => void;
  onContinue: () => void;
  onOpenRunning: () => void;
  onReview: (button: HTMLButtonElement) => void;
}

function sessionSwitchLabel(session: CodexSessionRecord, attention: boolean) {
  const title = sessionTitle(session);
  const target = isVMSession(session)
    ? `VM · ${session.machineName || session.machineId}`
    : projectName(session.projectPath);
  const detail = attention
    ? activityLabel(session.activity)
    : session.status === 'ended'
      ? 'Ended'
      : activityLabel(session.activity);
  return `${attention ? '! ' : ''}${title} — ${target} (${detail})`;
}

function buildSwitchMenu(
  desktop: DesktopAPI,
  switcher: SwitchableSessions,
): MenuItem[] {
  const toItem = (
    session: CodexSessionRecord,
    attention = false,
  ): MenuItem => ({
    label: sessionSwitchLabel(session, attention),
    action: () => {
      openCodexSession(desktop, session);
    },
  });
  const items: MenuItem[] = [];
  if (switcher.attention.length > 0) {
    items.push(...switcher.attention.map((session) => toItem(session, true)));
  }
  if (switcher.active.length > 0) {
    if (items.length > 0) items.push({ separator: true });
    items.push(...switcher.active.map((session) => toItem(session)));
  }
  if (switcher.recent.length > 0) {
    if (items.length > 0) items.push({ separator: true });
    items.push(...switcher.recent.map((session) => toItem(session)));
  }
  if (items.length > 0) items.push({ separator: true });
  items.push({
    label: 'All Sessions…',
    action: () => {
      desktop.openApp('codex');
    },
  });
  return items;
}

export function CodexTerminalToolbar({
  desktop,
  commands,
  windowId,
  isVM,
  vmMachineName,
  state,
  canReconnect,
  canContinue,
  continuing,
  resumePending,
  activeRun,
  metadataError,
  feedback,
  onDismissFeedback,
  reviewing,
  switcher,
  onInterrupt,
  onReconnect,
  onContinue,
  onOpenRunning,
  onReview,
}: CodexTerminalToolbarProps) {
  const onError = (error: unknown) => reportError(desktop, error);

  function switchProject(command: 'codex:terminal' | 'codex:project-files') {
    return state.session
      ? () => void commands.execute(windowId, command).catch(onError)
      : undefined;
  }

  const showActivity = shouldShowSessionActivity(state.session);
  // The footer reports normal completion. Preserve distinct transport errors and feedback.
  const message =
    state.phase === 'ended' &&
    state.session?.status === 'ended' &&
    state.message === state.session.reason
      ? undefined
      : state.message;
  return (
    <>
      <div className="app-toolbar terminal-toolbar codex-primary-toolbar">
        <div className="codex-toolbar-actions">
          {isVM && (
            <VMProjectSwitch
              current="codex"
              files={switchProject('codex:project-files')}
              terminal={switchProject('codex:terminal')}
            />
          )}
          <Button onClick={() => desktop.openApp('codex')}>Sessions</Button>
          {switcher.all.length > 0 && (
            <Button
              aria-haspopup="menu"
              aria-label="Switch Codex session"
              data-testid="codex-session-switcher"
              onClick={(event) => {
                switcher.refresh();
                const rect = event.currentTarget.getBoundingClientRect();
                desktop.contextMenu(
                  buildSwitchMenu(desktop, switcher),
                  { x: rect.left, y: rect.bottom },
                  { title: 'Switch Session' },
                );
              }}
            >
              Switch
            </Button>
          )}
          {switcher.nextAttention && (
            <Button
              className="codex-action-link codex-next-alert-btn"
              data-testid="codex-next-alert"
              aria-label={`Open next session needing attention (${switcher.attention.length})`}
              onClick={() => openCodexSession(desktop, switcher.nextAttention!)}
            >
              Alert · {switcher.attention.length}
            </Button>
          )}
          <Button disabled={state.phase !== 'connected'} onClick={onInterrupt}>
            Interrupt
          </Button>
          {canReconnect && <Button onClick={onReconnect}>Reconnect</Button>}
          {resumePending ? (
            <Button disabled={!canContinue} onClick={onContinue}>
              {continuing ? 'Continuing…' : 'Resolve Continue'}
            </Button>
          ) : activeRun ? (
            <Button onClick={onOpenRunning}>Open Running Session</Button>
          ) : state.session && sessionCanContinue(state.session) ? (
            <Button disabled={!canContinue} onClick={onContinue}>
              {continuing ? 'Continuing…' : 'Continue'}
            </Button>
          ) : null}
        </div>
        <div className="codex-toolbar-status">
          {isVM && (
            <span
              className="codex-target-badge codex-target-badge--vm"
              data-testid="codex-target-badge"
            >
              VM · {vmMachineName}
            </span>
          )}
          {state.session?.archivedAt && (
            <span className="codex-archived-label">Archived</span>
          )}
          {showActivity && (
            <div className="codex-terminal-activity">
              <CodexActivity
                activity={state.session?.activity}
                stale={!!metadataError}
              />
              {canReviewActivity(state.session?.activity) && (
                <Button
                  disabled={reviewing}
                  onClick={(event) => onReview(event.currentTarget)}
                >
                  {reviewing ? 'Dismissing…' : 'Dismiss alert'}
                </Button>
              )}
            </div>
          )}
          <IconButton
            icon="more"
            label="More Codex actions"
            className="codex-more-actions"
            aria-haspopup="menu"
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect();
              desktop.contextMenu(
                codexMoreMenu(commands, windowId, isVM, onError),
                { x: rect.left, y: rect.bottom },
                { title: 'Codex' },
              );
            }}
          />
        </div>
      </div>
      {showActivity && state.session?.activity?.reason && (
        <div className="terminal-message" role="status">
          {state.session.activity.reason}
        </div>
      )}
      {(message || feedback || metadataError) && (
        <div
          className="terminal-message"
          role={
            !feedback &&
            !metadataError &&
            (state.phase === 'ended' || state.phase === 'reconnecting')
              ? 'status'
              : 'alert'
          }
        >
          <div className="terminal-message-body">
            {[
              ...new Set([message, feedback, metadataError].filter(Boolean)),
            ].map((entry) => (
              <div key={entry}>{entry}</div>
            ))}
          </div>
          {feedback && onDismissFeedback && (
            <Button
              className="terminal-message-dismiss"
              aria-label="Dismiss notice"
              title="Dismiss notice"
              onClick={onDismissFeedback}
            >
              ×
            </Button>
          )}
        </div>
      )}
      {state.session &&
        (state.session.status === 'ended' || !state.session.reason) &&
        !sessionCanEnd(state.session) &&
        state.session.continuation.state === 'unavailable' && (
          <div className="terminal-message" role="status">
            {state.session.continuation.reason ||
              'Conversation history is unavailable. This run cannot be continued.'}
          </div>
        )}
    </>
  );
}
