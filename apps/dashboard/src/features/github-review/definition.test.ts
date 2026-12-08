import { describe, expect, it, vi } from 'vitest';
import type { DesktopAPI } from '@cofy-x/axv-nextstep';
import { openGitHubReviewPullRequest } from './definition';

describe('openGitHubReviewPullRequest', () => {
  it('opens GitHub Review with the pull request payload and clears stale targets', () => {
    let viewState: Record<string, unknown> = {
      githubReviewTab: 'settings',
      githubReviewTarget: { repository: 'old/repo', number: 1, requestId: 'x' },
    };
    const updateWindowState = vi.fn(
      (
        _id: string,
        updater: (state: Record<string, unknown>) => Record<string, unknown>,
      ) => {
        viewState = updater(viewState);
      },
    );
    const desktop = {
      openApp: vi.fn(() => 'github-review:main'),
      updateWindowState,
    } as unknown as DesktopAPI;

    openGitHubReviewPullRequest(desktop, {
      repository: 'owner/repository',
      number: 12,
      url: 'https://github.com/owner/repository/pull/12',
      headSha: '1111111111111111111111111111111111111111',
    });

    expect(desktop.openApp).toHaveBeenCalledWith('github-review');
    expect(updateWindowState).toHaveBeenCalledOnce();
    expect(viewState.githubReviewTab).toBe('history');
    expect(viewState.githubReviewTarget).toBeUndefined();
    expect(viewState.githubReviewPullRequest).toMatchObject({
      repository: 'owner/repository',
      number: 12,
      url: 'https://github.com/owner/repository/pull/12',
      headSha: '1111111111111111111111111111111111111111',
    });
    expect(
      (viewState.githubReviewPullRequest as { requestId?: string }).requestId,
    ).toBeTruthy();
  });
});
