import { APIError, request } from '../../shared/api/http';
import type {
  CandidateComparison,
  CandidateDecision,
  ReviewConfig,
  ReviewInboxPage,
  ReviewInboxView,
  ReviewJob,
  ReviewProvider,
  ReviewSnapshot,
  ReviewTarget,
  ReviewVMReadiness,
  RepositoryReviewEnvironment,
} from './types';

export * from './types';

export function reviewEnvironment(
  snapshot: ReviewSnapshot | undefined,
  repository: string,
): RepositoryReviewEnvironment {
  const key = repository.toLowerCase();
  const mapped = Object.entries(snapshot?.repositoryEnvironments ?? {}).find(
    ([name]) => name.toLowerCase() === key,
  );
  return (
    mapped?.[1] ?? {
      name: 'Default review VM',
      configured: Boolean(snapshot?.comparisonReady),
    }
  );
}

export type ReviewPR = Pick<ReviewJob, 'repository' | 'number'>;

export interface ReviewPRRequest extends ReviewPR {
  revision: number;
}

export interface ReviewSelectionResult extends ReviewSnapshot {
  selectedReview: ReviewTarget & Pick<ReviewJob, 'status'>;
}

export type ReviewRetry = ReviewPRRequest &
  Pick<ReviewJob, 'baseSha' | 'headSha'>;

export interface ComparisonScenarioApproval extends ReviewRetry {
  account: string;
  candidateId: string;
  comparisonId: string;
  name: string;
  enable: boolean;
}

const path = '/github-review';

export const githubReviewAPI = {
  snapshot: (signal: AbortSignal) =>
    request<ReviewSnapshot>(`${path}?summary=1`, { signal, cache: 'no-store' }),
  vmReadiness: (repository: string, signal: AbortSignal) =>
    request<ReviewVMReadiness>(
      `${path}/vm-readiness?${new URLSearchParams({ repository })}`,
      { signal, cache: 'no-store' },
    ),
  inbox: (view: ReviewInboxView, cursor: string, signal: AbortSignal) => {
    const query = new URLSearchParams({ view });
    if (cursor) query.set('cursor', cursor);
    return request<ReviewInboxPage>(`${path}/inbox?${query}`, {
      signal,
      cache: 'no-store',
    });
  },
  job: (
    { repository, number, baseSha, headSha }: ReviewTarget,
    signal: AbortSignal,
  ) => {
    const query = new URLSearchParams({
      repository,
      number: String(number),
      baseSha,
      headSha,
    });
    return request<{ account: string; job: ReviewJob }>(
      `${path}/job?${query}`,
      {
        signal,
        cache: 'no-store',
      },
    );
  },
  save: (config: ReviewConfig, signal: AbortSignal) =>
    request<ReviewSnapshot>(`${path}/config`, {
      method: 'PUT',
      body: JSON.stringify(config),
      signal,
    }),
  connection: (
    action: 'connect' | 'disconnect',
    provider: ReviewProvider,
    signal: AbortSignal,
  ) =>
    request<ReviewSnapshot>(`${path}/${action}/${provider}`, {
      method: 'POST',
      signal,
    }),
  run: (signal: AbortSignal) =>
    request<ReviewSnapshot>(`${path}/run`, { method: 'POST', signal }),
  reviewPR: (body: ReviewPRRequest, signal: AbortSignal) =>
    request<ReviewSelectionResult>(`${path}/review-pr`, {
      method: 'POST',
      body: JSON.stringify(body),
      signal,
    }),
  refreshChecks: (retry: ReviewRetry, signal: AbortSignal) =>
    request<ReviewSnapshot>(`${path}/refresh-checks`, {
      method: 'POST',
      body: JSON.stringify(retry),
      signal,
    }),
  comparison: (id: string, signal: AbortSignal) =>
    request<CandidateComparison>(
      `${path}/candidate-comparison/${encodeURIComponent(id)}`,
      { signal, cache: 'no-store' },
    ),
  compare: (
    comparison: ReviewRetry & {
      account: string;
      candidateId: string;
      requestId: string;
      runtimeId: string;
      assertion: string;
    },
    signal: AbortSignal,
  ) =>
    request<ReviewSnapshot>(`${path}/candidate-comparison`, {
      method: 'POST',
      body: JSON.stringify(comparison),
      signal,
    }),
  approveComparisonScenario: (
    approval: ComparisonScenarioApproval,
    signal: AbortSignal,
  ) =>
    request<ReviewSnapshot>(`${path}/approve-comparison-scenario`, {
      method: 'POST',
      body: JSON.stringify(approval),
      signal,
    }),
  decide: (decision: CandidateDecision, signal: AbortSignal) =>
    request<ReviewSnapshot>(`${path}/candidate`, {
      method: 'POST',
      body: JSON.stringify(decision),
      signal,
    }),
  saveCommentDraft: (
    draft: ReviewRetry & { account: string; candidateId: string; body: string },
    signal: AbortSignal,
  ) =>
    request<ReviewSnapshot>(`${path}/candidate-draft`, {
      method: 'POST',
      body: JSON.stringify(draft),
      signal,
    }),
  reviewCommentDraft: (
    draft: ReviewRetry & {
      account: string;
      candidateId: string;
      reviewed: boolean;
    },
    signal: AbortSignal,
  ) =>
    request<ReviewSnapshot>(`${path}/candidate-draft-reviewed`, {
      method: 'POST',
      body: JSON.stringify(draft),
      signal,
    }),
  followup: (
    body: Pick<
      CandidateDecision,
      | 'account'
      | 'repository'
      | 'number'
      | 'headSha'
      | 'baseSha'
      | 'previousCandidateId'
    >,
    signal: AbortSignal,
  ) =>
    request<ReviewSnapshot>(`${path}/candidate-followup`, {
      method: 'POST',
      body: JSON.stringify(body),
      signal,
    }),
  reviewLatest: (body: ReviewRetry, signal: AbortSignal) =>
    request<ReviewSelectionResult>(`${path}/review-latest`, {
      method: 'POST',
      body: JSON.stringify(body),
      signal,
    }),
  retryTest: (
    retry: ReviewRetry & { attempt: number; testId?: string },
    signal: AbortSignal,
  ) =>
    request<ReviewSnapshot>(`${path}/retry-test`, {
      method: 'POST',
      body: JSON.stringify(retry),
      signal,
    }),
  confirmTestRecommendation: (
    body: ReviewRetry & { recommendationId: string },
    signal: AbortSignal,
  ) =>
    request<ReviewSnapshot>(`${path}/confirm-test-recommendation`, {
      method: 'POST',
      body: JSON.stringify(body),
      signal,
    }),
  retry: (retry: ReviewRetry, signal: AbortSignal) =>
    request<ReviewSnapshot>(`${path}/retry`, {
      method: 'POST',
      body: JSON.stringify(retry),
      signal,
    }),
};

export function reviewError(error: unknown) {
  if (error instanceof APIError) {
    if (error.status === 401 || error.status === 403)
      return 'Open GitHub Review on the computer running AXV.';
    return error.message;
  }
  return 'Could not reach GitHub Review. Refresh to check its current state.';
}

function httpsURL(value: string) {
  try {
    const url = new URL(value);
    if (
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !url.port
    )
      return url;
  } catch {
    // An invalid response URL stays plain text.
  }
}

export function reviewLoginURL(provider: ReviewProvider, value?: string) {
  const url = value && httpsURL(value);
  if (!url || url.search || url.hash) return;
  const expected =
    provider === 'github'
      ? 'https://github.com/login/device'
      : 'https://auth.openai.com/codex/device';
  return url.href === expected ? expected : undefined;
}

export function reviewPRURL(repository: string, number: number) {
  const slug = /^[a-z\d][a-z\d-]*\/([a-z\d_.-]+)$/i.exec(repository);
  if (!slug || slug[1] === '.' || slug[1] === '..') return;
  if (!Number.isSafeInteger(number) || number < 1) return;
  return `https://github.com/${repository}/pull/${number}`;
}

export function parseReviewPRURL(value: string): ReviewPR | undefined {
  const url = value.trim();
  const match =
    /^https:\/\/github\.com\/([A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100})\/pull\/([1-9]\d*)$/.exec(
      url,
    );
  if (!match) return;
  const [, repository, rawNumber] = match;
  const number = Number(rawNumber);
  if (reviewPRURL(repository, number) === url) return { repository, number };
}

export function reviewCommentURL(job: ReviewJob) {
  const url = job.commentUrl && httpsURL(job.commentUrl);
  const prURL = reviewPRURL(job.repository, job.number);
  if (
    url &&
    prURL &&
    `${url.origin}${url.pathname}`.toLowerCase() === prURL.toLowerCase() &&
    !url.search &&
    /^#(?:issuecomment|pullrequestreview|discussion_r)-?\d+$/.test(url.hash)
  )
    return url.href;
}

export function reviewCheckURL(value?: string) {
  const url = value && httpsURL(value);
  return url && url.hostname === 'github.com' ? url.href : undefined;
}
