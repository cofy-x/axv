import type { Dispatch, SetStateAction } from 'react';
import { githubReviewAPI } from './api';
import type {
  ReviewJob,
  ReviewProvider,
  ReviewSnapshot,
  ReviewTarget,
  TestRecommendation,
} from './api';
import { reviewProviderNames } from './settings/ReviewGlobalSettings';
import { configFromDraft } from './settings/review-settings';
import type { SettingsDraft } from './settings/review-settings';
import type { ReviewMutationRunner } from './useReviewMutation';

export function findSavedRepositoryPolicy(
  snapshot: ReviewSnapshot | undefined,
  job: ReviewJob,
) {
  if (
    !snapshot?.github.connected ||
    job.status === 'stale' ||
    !snapshot.config.repositories?.some(
      (repo) => repo.toLowerCase() === job.repository.toLowerCase(),
    )
  )
    return;

  return Object.entries(snapshot.config.repositoryPolicies ?? {}).find(
    ([repo]) => repo.toLowerCase() === job.repository.toLowerCase(),
  )?.[1];
}

export function useReviewJobActions({
  snapshot,
  draft,
  stale,
  disabled,
  change,
  setDraft,
  setNotice,
}: {
  snapshot?: ReviewSnapshot;
  draft?: SettingsDraft;
  stale: boolean;
  disabled: boolean;
  change: ReviewMutationRunner;
  setDraft: Dispatch<SetStateAction<SettingsDraft | undefined>>;
  setNotice: Dispatch<SetStateAction<string>>;
}) {
  const savedPolicy = (job: ReviewJob) =>
    findSavedRepositoryPolicy(snapshot, job);

  const scanEnabled =
    snapshot?.config.enabled &&
    snapshot.github.connected &&
    snapshot.codex.connected;

  function saveSettings() {
    if (!draft || stale) return;
    const config = configFromDraft(draft);
    void change(
      'Saving settings…',
      (signal) => githubReviewAPI.save(config, signal),
      () => {
        setDraft(undefined);
        setNotice('Settings saved');
      },
    );
  }

  function connection(
    action: 'connect' | 'disconnect',
    provider: ReviewProvider,
  ) {
    void change(
      `${action === 'connect' ? 'Connecting' : 'Disconnecting'} ${reviewProviderNames[provider]}…`,
      (signal) => githubReviewAPI.connection(action, provider, signal),
    );
  }

  function triggerScan() {
    void change('Requesting scan…', githubReviewAPI.run, () =>
      setNotice('Scan requested'),
    );
  }

  function requestPullRequestReview(
    target: { repository: string; number: number },
    close: () => void,
    openReview: (review: ReviewTarget) => void,
    onError: (message: string) => void,
  ) {
    if (!snapshot) return;
    void change(
      'Checking the pull request…',
      (signal) =>
        githubReviewAPI.reviewPR(
          { ...target, revision: snapshot.config.revision },
          signal,
        ),
      ({ selectedReview }) => {
        close();
        openReview(selectedReview);
        setNotice(
          selectedReview.status === 'queued'
            ? 'Review queued'
            : selectedReview.status === 'reviewing'
              ? 'Review in progress'
              : 'Existing review opened',
        );
      },
      onError,
    );
  }

  function checkLatestComparison(
    job: ReviewJob,
    select: (review: ReviewTarget) => void,
  ) {
    if (!snapshot) return;
    const { repository, number, baseSha, headSha } = job;
    void change(
      'Checking the latest commit…',
      (signal) =>
        githubReviewAPI.reviewLatest(
          {
            repository,
            number,
            baseSha,
            headSha,
            revision: snapshot.config.revision,
          },
          signal,
        ),
      ({ selectedReview }) => {
        select(selectedReview);
        setNotice('Latest PR comparison checked');
      },
    );
  }

  function retryReview({ repository, number, baseSha, headSha }: ReviewJob) {
    if (!snapshot || !scanEnabled) return;
    const revision = snapshot.config.revision;
    void change(
      'Requesting retry…',
      (signal) =>
        githubReviewAPI.retry(
          { repository, number, baseSha, headSha, revision },
          signal,
        ),
      () => setNotice('Retry queued'),
    );
  }

  function refreshChecks({
    repository,
    number,
    baseSha,
    headSha,
    status,
  }: ReviewJob) {
    if (!snapshot?.github.connected || status === 'stale') return;
    void change(
      'Refreshing GitHub Checks…',
      (signal) =>
        githubReviewAPI.refreshChecks(
          {
            repository,
            number,
            baseSha,
            headSha,
            revision: snapshot.config.revision,
          },
          signal,
        ),
      () => setNotice('Check refresh requested'),
    );
  }

  function retryTest(job: ReviewJob, attempt: number, testId?: string) {
    const policy = savedPolicy(job);
    if (
      !snapshot ||
      disabled ||
      !job.evidence ||
      (!policy?.testCommand?.length && !policy?.testProfiles?.length) ||
      (testId &&
        !policy.testProfiles?.some((profile) => profile.id === testId)) ||
      (job.evidence.tests.at(-1)?.attempt ?? 0) !== attempt
    )
      return;
    const { repository, number, baseSha, headSha } = job;
    const revision = snapshot.config.revision;
    void change(
      'Requesting VM test…',
      (signal) =>
        githubReviewAPI.retryTest(
          {
            repository,
            number,
            baseSha,
            headSha,
            revision,
            attempt,
            ...(testId ? { testId } : {}),
          },
          signal,
        ),
      () => setNotice('Test retry queued'),
    );
  }

  function confirmTestRecommendation(
    job: ReviewJob,
    recommendation: TestRecommendation,
  ) {
    const { repository, number, baseSha, headSha } = job;
    if (
      !snapshot?.github.connected ||
      job.status === 'stale' ||
      recommendation.status !== 'run' ||
      recommendation.baseSha !== baseSha ||
      recommendation.headSha !== headSha
    )
      return;
    void change(
      'Confirming the recommended VM test…',
      (signal) =>
        githubReviewAPI.confirmTestRecommendation(
          {
            repository,
            number,
            baseSha,
            headSha,
            revision: snapshot.config.revision,
            recommendationId: recommendation.id,
          },
          signal,
        ),
      () => setNotice('Recommended test queued'),
    );
  }

  return {
    scanEnabled,
    savedPolicy,
    saveSettings,
    connection,
    triggerScan,
    requestPullRequestReview,
    checkLatestComparison,
    retryReview,
    refreshChecks,
    retryTest,
    confirmTestRecommendation,
  };
}
