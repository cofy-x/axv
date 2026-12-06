import type { CodexActivity } from '../../../shared/domains/codex/api';
import type { CodexConnectionState } from '../session';

export interface QuickKey {
  label: string;
  ariaLabel: string;
  sequence: string;
}

export const QUICK_APPROVAL_KEYS: readonly QuickKey[] = [
  { label: '↑', ariaLabel: 'Arrow Up', sequence: '\x1b[A' },
  { label: '↓', ariaLabel: 'Arrow Down', sequence: '\x1b[B' },
  { label: '↵', ariaLabel: 'Confirm / Enter', sequence: '\r' },
  { label: 'Esc', ariaLabel: 'Escape / Cancel', sequence: '\x1b' },
  { label: 'y', ariaLabel: 'Yes (y)', sequence: 'y' },
  { label: 'n', ariaLabel: 'No (n)', sequence: 'n' },
];

export function isWaitingActivityState(
  state?: CodexActivity['state'],
): boolean {
  return state === 'waiting_approval' || state === 'waiting_input';
}

export function canSubmitComposerKey(
  event: {
    key: string;
    metaKey: boolean;
    ctrlKey: boolean;
    shiftKey: boolean;
    altKey: boolean;
  },
  composing: boolean,
): boolean {
  return (
    !composing &&
    !event.altKey &&
    !event.shiftKey &&
    (event.metaKey || event.ctrlKey) &&
    event.key === 'Enter'
  );
}

export interface QuickInputPromptState {
  connected: boolean;
  waitingApproval: boolean;
  waitingInput: boolean;
  waiting: boolean;
  showComposer: boolean;
  visible: boolean;
}

export function quickInputPromptState({
  phase,
  activity,
  composerOpen,
  dismissedInputEventId,
  hasDraft,
  hiddenOfflineDraft = false,
}: {
  phase: CodexConnectionState['phase'];
  activity?: CodexActivity;
  composerOpen: boolean;
  dismissedInputEventId: string | null;
  hasDraft: boolean;
  hiddenOfflineDraft?: boolean;
}): QuickInputPromptState {
  const connected = phase === 'connected';
  const waitingApproval = connected && activity?.state === 'waiting_approval';
  const waitingInput = connected && activity?.state === 'waiting_input';
  const waiting = waitingApproval || waitingInput;
  const inputKey = activity?.eventId || '__waiting_input__';
  const autoOpenInput = waitingInput && dismissedInputEventId !== inputKey;
  const showComposer =
    composerOpen ||
    autoOpenInput ||
    (!connected && hasDraft && !hiddenOfflineDraft);
  return {
    connected,
    waitingApproval,
    waitingInput,
    waiting,
    showComposer,
    visible: waiting || showComposer,
  };
}
