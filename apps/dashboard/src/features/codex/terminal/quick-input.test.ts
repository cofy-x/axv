import { describe, expect, it } from 'vitest';
import type { CodexActivity } from '../../../shared/domains/codex/api';
import {
  QUICK_APPROVAL_KEYS,
  canSubmitComposerKey,
  isWaitingActivityState,
  quickInputPromptState,
} from './quick-input';

function activity(
  state: CodexActivity['state'],
  eventId = 'evt-1',
): CodexActivity {
  return {
    observation: { instanceId: 'inst-1', revision: 1 },
    state,
    eventId,
    needsAttention: state === 'waiting_approval' || state === 'waiting_input',
  };
}

describe('Codex quick input state', () => {
  it('stays hidden during idle, working, and completed states when composer is closed', () => {
    for (const state of ['idle', 'working', 'completed'] as const) {
      expect(
        quickInputPromptState({
          phase: 'connected',
          activity: activity(state),
          composerOpen: false,
          dismissedInputEventId: null,
          hasDraft: false,
        }),
      ).toEqual({
        connected: true,
        waitingApproval: false,
        waitingInput: false,
        waiting: false,
        showComposer: false,
        visible: false,
      });
    }
  });

  it('shows quick approval controls without forcing the composer open', () => {
    const result = quickInputPromptState({
      phase: 'connected',
      activity: activity('waiting_approval', 'evt-approval'),
      composerOpen: false,
      dismissedInputEventId: null,
      hasDraft: false,
    });
    expect(result.waitingApproval).toBe(true);
    expect(result.waiting).toBe(true);
    expect(result.showComposer).toBe(false);
    expect(result.visible).toBe(true);
    expect(QUICK_APPROVAL_KEYS.map((key) => key.label)).toEqual([
      '↑',
      '↓',
      '↵',
      'Esc',
      'y',
      'n',
    ]);
  });

  it('auto-opens the composer for waiting_input until dismissed for that event', () => {
    const open = quickInputPromptState({
      phase: 'connected',
      activity: activity('waiting_input', 'evt-input-1'),
      composerOpen: false,
      dismissedInputEventId: null,
      hasDraft: false,
    });
    expect(open.waitingInput).toBe(true);
    expect(open.showComposer).toBe(true);

    const dismissed = quickInputPromptState({
      phase: 'connected',
      activity: activity('waiting_input', 'evt-input-1'),
      composerOpen: false,
      dismissedInputEventId: 'evt-input-1',
      hasDraft: false,
    });
    expect(dismissed.waitingInput).toBe(true);
    expect(dismissed.showComposer).toBe(false);
    expect(dismissed.visible).toBe(true);
  });

  it('keeps an unsent draft visible across disconnects unless hidden explicitly', () => {
    expect(
      quickInputPromptState({
        phase: 'reconnecting',
        activity: activity('waiting_input'),
        composerOpen: false,
        dismissedInputEventId: null,
        hasDraft: true,
      }).showComposer,
    ).toBe(true);

    expect(
      quickInputPromptState({
        phase: 'reconnecting',
        activity: activity('waiting_input'),
        composerOpen: false,
        dismissedInputEventId: null,
        hasDraft: true,
        hiddenOfflineDraft: true,
      }).showComposer,
    ).toBe(false);
  });

  it('guards Ctrl/Cmd+Enter submission against IME composition', () => {
    const base = {
      key: 'Enter',
      metaKey: false,
      ctrlKey: true,
      shiftKey: false,
      altKey: false,
    };
    expect(canSubmitComposerKey(base, false)).toBe(true);
    expect(
      canSubmitComposerKey({ ...base, metaKey: true, ctrlKey: false }, false),
    ).toBe(true);
    expect(canSubmitComposerKey(base, true)).toBe(false);
    expect(canSubmitComposerKey({ ...base, shiftKey: true }, false)).toBe(
      false,
    );
    expect(canSubmitComposerKey({ ...base, ctrlKey: false }, false)).toBe(
      false,
    );
    expect(isWaitingActivityState('waiting_approval')).toBe(true);
    expect(isWaitingActivityState('waiting_input')).toBe(true);
    expect(isWaitingActivityState('working')).toBe(false);
  });
});
