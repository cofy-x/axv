import { Button } from '@cofy-x/axv-nextstep';
import type { TerminalPhase } from './terminal-state';

export interface TerminalMessageBannerProps {
  phase: TerminalPhase;
  stateMessage?: string;
  feedback: string;
  onDismissFeedback: () => void;
}

export function TerminalMessageBanner({
  phase,
  stateMessage,
  feedback,
  onDismissFeedback,
}: TerminalMessageBannerProps) {
  if (!stateMessage && !feedback) return null;
  const infoTone = phase === 'ended' && !feedback;
  return (
    <div
      className="terminal-message"
      role={infoTone ? 'status' : 'alert'}
      data-tone={infoTone ? 'info' : 'error'}
    >
      <div className="terminal-message-body">
        {stateMessage && <div>{stateMessage}</div>}
        {feedback && feedback !== stateMessage && <div>{feedback}</div>}
      </div>
      {feedback && (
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
  );
}
