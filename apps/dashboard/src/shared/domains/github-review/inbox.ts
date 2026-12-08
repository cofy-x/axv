import { request } from '../../api/http';

export type ReviewInboxView = 'action' | 'active' | 'history';

export interface ReviewTarget {
  repository: string;
  number: number;
  baseSha: string;
  headSha: string;
}

export interface ReviewJobSummary extends ReviewTarget {
  title?: string;
  source?: 'repository' | 'requested';
  status: string;
  updatedAt: string;
  findings?: readonly unknown[];
  candidates?: readonly { status?: string }[];
}

export interface ReviewInboxSummaryPage<TJob = ReviewJobSummary> {
  account: string;
  jobs: TJob[];
  nextCursor?: string;
}

export function fetchReviewInbox<TJob = ReviewJobSummary>(
  view: ReviewInboxView,
  cursor: string,
  signal: AbortSignal,
) {
  const query = new URLSearchParams({ view });
  if (cursor) query.set('cursor', cursor);
  return request<ReviewInboxSummaryPage<TJob>>(
    `/github-review/inbox?${query}`,
    {
      signal,
      cache: 'no-store',
    },
  );
}
