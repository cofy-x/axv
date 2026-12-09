import { useRef, useState } from 'react';
import { Button } from '@cofy-x/axv-nextstep';
import type { CodexActivity } from '../../../shared/domains/codex/api';
import type { CodexConnectionState } from '../session';
import {
  QUICK_APPROVAL_KEYS,
  canSubmitComposerKey,
  quickInputPromptState,
} from './quick-input';

export interface CodexQuickInputBarProps {
  phase: CodexConnectionState['phase'];
  activity?: CodexActivity;
  composerOpen: boolean;
  scrolling: boolean;
  nextAttentionCount?: number;
  onOpenNextAttention?: () => void;
  onSetComposerOpen: (open: boolean) => void;
  onJumpLive: () => void;
  onSendSequence: (sequence: string) => boolean;
  onSendPrompt: (text: string, submit: boolean) => boolean;
  onReturnFocus: () => void;
}

export function CodexQuickInputBar({
  phase,
  activity,
  composerOpen,
  scrolling,
  nextAttentionCount = 0,
  onOpenNextAttention,
  onSetComposerOpen,
  onJumpLive,
  onSendSequence,
  onSendPrompt,
  onReturnFocus,
}: CodexQuickInputBarProps) {
  const [draft, setDraft] = useState('');
  const [dismissedInputEventId, setDismissedInputEventId] = useState<
    string | null
  >(null);
  const [hiddenOfflineDraft, setHiddenOfflineDraft] = useState(false);
  const composingRef = useRef(false);

  const promptState = quickInputPromptState({
    phase,
    activity,
    composerOpen,
    dismissedInputEventId,
    hasDraft: draft.length > 0,
    hiddenOfflineDraft,
  });

  if (!promptState.visible) return null;

  const { connected, waitingApproval, waitingInput, waiting, showComposer } =
    promptState;
  const inputEventKey = activity?.eventId || '__waiting_input__';

  const keepFocus = (event: React.PointerEvent<HTMLButtonElement>) => {
    event.preventDefault();
  };

  const toggleComposer = () => {
    if (showComposer) {
      if (waitingInput) setDismissedInputEventId(inputEventKey);
      if (!connected && draft.length > 0) setHiddenOfflineDraft(true);
      onSetComposerOpen(false);
      onReturnFocus();
    } else {
      if (waitingInput) setDismissedInputEventId(null);
      setHiddenOfflineDraft(false);
      onSetComposerOpen(true);
    }
  };

  const submitPrompt = (submit: boolean) => {
    if (!connected) return;
    if (submit ? !draft.trim() : !draft) return;
    if (!onSendPrompt(draft, submit)) return;
    setDraft('');
    setHiddenOfflineDraft(false);
    if (!composerOpen) onReturnFocus();
  };

  return (
    <section
      className="codex-action-bar"
      aria-label="Codex prompt controls"
      data-testid="codex-action-bar"
      data-waiting-state={activity?.state || 'none'}
    >
      {waiting && (
        <div className="codex-action-bar-header">
          <span className="codex-action-bar-status" role="status">
            {waitingApproval
              ? 'Waiting for approval — review terminal output above'
              : 'Waiting for input — review terminal output above'}
          </span>
          <div className="codex-action-bar-controls">
            {scrolling && (
              <Button onPointerDown={keepFocus} onClick={onJumpLive}>
                Jump to live
              </Button>
            )}
            {nextAttentionCount > 0 && onOpenNextAttention && (
              <button
                type="button"
                className="ns-button codex-next-alert-btn"
                data-testid="codex-action-next"
                aria-label={`Open next item needing attention (${nextAttentionCount})`}
                onPointerDown={keepFocus}
                onClick={onOpenNextAttention}
              >
                Next · {nextAttentionCount}
              </button>
            )}
            {waitingApproval && (
              <div
                className="codex-quick-keys"
                role="group"
                aria-label="Quick approval keys"
              >
                {QUICK_APPROVAL_KEYS.map((key) => (
                  <button
                    key={key.ariaLabel}
                    type="button"
                    className="ns-button codex-quick-key"
                    aria-label={key.ariaLabel}
                    disabled={!connected}
                    onPointerDown={keepFocus}
                    onClick={() => {
                      onSendSequence(key.sequence);
                    }}
                  >
                    {key.label}
                  </button>
                ))}
              </div>
            )}
            <Button
              aria-expanded={showComposer}
              onPointerDown={keepFocus}
              onClick={toggleComposer}
            >
              {showComposer ? 'Hide input' : 'Compose'}
            </Button>
          </div>
        </div>
      )}

      {showComposer && (
        <div className="codex-composer" data-testid="codex-composer">
          <textarea
            className="ns-field codex-composer-input"
            aria-label="Compose Codex input"
            data-testid="codex-quick-input"
            rows={2}
            value={draft}
            placeholder="Type a reply or multi-line prompt… (Ctrl/Cmd+Enter to send)"
            onChange={(event) => setDraft(event.target.value)}
            onCompositionStart={() => {
              composingRef.current = true;
            }}
            onCompositionEnd={() => {
              composingRef.current = false;
            }}
            onKeyDown={(event) => {
              if (
                canSubmitComposerKey(
                  event,
                  composingRef.current || event.nativeEvent.isComposing,
                )
              ) {
                event.preventDefault();
                submitPrompt(true);
              }
            }}
          />
          <div className="codex-composer-actions">
            {!connected && draft.length > 0 && (
              <span className="codex-composer-note" role="status">
                Reconnect to send this draft.
              </span>
            )}
            <div className="codex-composer-buttons">
              <Button
                primary
                disabled={!connected || !draft.trim()}
                onClick={() => submitPrompt(true)}
              >
                Send
              </Button>
              <Button
                disabled={!connected || !draft}
                onClick={() => submitPrompt(false)}
              >
                Insert
              </Button>
              <Button disabled={!draft} onClick={() => setDraft('')}>
                Clear
              </Button>
              <Button onClick={toggleComposer}>Hide</Button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
