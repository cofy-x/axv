import type { AppDefinition, DesktopAPI } from '@cofy-x/axv-nextstep';
import { deferWindow } from '../../shared/desktop/defer-window';
import type { ReviewTarget } from './types';

const GitHubReview = deferWindow(() =>
  import('./GitHubReview').then((module) => module.GitHubReview),
);

export const githubReviewApp: AppDefinition = {
  id: 'github-review',
  title: 'GitHub Review',
  icon: 'code-review',
  launchable: true,
  defaultPinned: false,
  defaultDesktop: false,
  windowKey: () => 'main',
  component: GitHubReview,
  defaultSize: { width: 720, height: 690 },
  minSize: { width: 320, height: 300 },
};

export interface GitHubReviewPullRequestLink {
  repository: string;
  number: number;
  url: string;
  headSha?: string;
}

export function openGitHubReviewPullRequest(
  desktop: DesktopAPI,
  request: GitHubReviewPullRequestLink,
) {
  const id = desktop.openApp('github-review');
  if (!id) return;
  desktop.updateWindowState(id, (state) => {
    const next: Record<string, unknown> = {
      ...state,
      githubReviewTab: 'history',
      githubReviewPullRequest: {
        repository: request.repository,
        number: request.number,
        url: request.url,
        ...(request.headSha ? { headSha: request.headSha } : {}),
        requestId: crypto.randomUUID(),
      },
    };
    delete next.githubReviewTarget;
    return next;
  });
}

export function openGitHubReviewTarget(
  desktop: DesktopAPI,
  target: ReviewTarget,
) {
  const id = desktop.openApp('github-review');
  if (!id) return;
  desktop.updateWindowState(id, (state) => ({
    ...state,
    githubReviewTab: 'history',
    githubReviewTarget: {
      repository: target.repository,
      number: target.number,
      baseSha: target.baseSha,
      headSha: target.headSha,
      requestId: crypto.randomUUID(),
    },
  }));
}
