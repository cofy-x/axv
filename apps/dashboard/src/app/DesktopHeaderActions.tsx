import type { DesktopAPI } from '@cofy-x/axv-nextstep';
import type { DesktopAttentionState } from '../shared/desktop/DesktopAttentionContext';
import {
  openCodexSession,
  openGitHubReviewTarget,
  openWorkflows,
} from '../shared/desktop/app-launchers';
import type { QuickSwitcherFilter } from '../features/quick-switcher/items';

export function DesktopHeaderActions({
  attention,
  getDesktop,
  onOpenQuickSwitcher,
}: {
  attention: DesktopAttentionState;
  getDesktop: () => DesktopAPI | null;
  onOpenQuickSwitcher: (filter: QuickSwitcherFilter) => void;
}) {
  return (
    <div className="desktop-header-actions">
      {attention.items.length > 0 && (
        <button
          type="button"
          className={`desktop-attention-trigger${attention.summary.hasApproval ? ' is-urgent' : ''}`}
          data-testid="desktop-attention-trigger"
          aria-label={attention.summary.ariaLabel}
          title={attention.summary.ariaLabel}
          onClick={() => {
            const desktop = getDesktop();
            if (!desktop) return;
            if (attention.items.length === 1) {
              const only = attention.items[0]!;
              if (only.kind === 'codex')
                openCodexSession(desktop, only.session);
              else if (only.kind === 'workflow')
                openWorkflows(desktop, { runId: only.workflow.runId });
              else openGitHubReviewTarget(desktop, only.job);
            } else {
              onOpenQuickSwitcher('attention');
            }
          }}
        >
          <span className="desktop-attention-dot" aria-hidden="true" />
          <span className="desktop-attention-label">
            {attention.summary.label}
          </span>
          <span className="desktop-attention-count">
            {attention.items.length}
          </span>
        </button>
      )}
      <button
        type="button"
        className="desktop-quick-switcher-trigger"
        aria-label="Quick Switcher"
        title="Quick Switcher (⌘K / Ctrl+K)"
        aria-keyshortcuts="Meta+K Control+Shift+K"
        onClick={() => onOpenQuickSwitcher('all')}
      >
        <span className="desktop-quick-switcher-label">Jump</span>
        <kbd>⌘K</kbd>
      </button>
    </div>
  );
}
