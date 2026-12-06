import type { DesktopAPI } from '@cofy-x/axv-nextstep';
import type { SerialPoller } from '../../shared/api/serial-poller';
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import {
  githubReviewAPI,
  reviewEnvironment,
  reviewError,
  shellComparisonRuntime,
} from './api';
import type {
  ReviewJob,
  ReviewProvider,
  ReviewSnapshot,
  TestRecommendation,
} from './api';
import { reviewProviderNames } from './settings/ReviewGlobalSettings';
import { configFromDraft } from './settings/review-settings';
import type { SettingsDraft } from './settings/review-settings';
import type {
  AssessmentControls,
  DecisionDraft,
} from './candidates/CandidateDecisions';
import type { ComparisonDraft } from './candidates/CandidateComparisons';
import type { CommentDraftEdit } from './candidates/CommentDraft';

interface UseGitHubReviewActionsOptions {
  desktop: DesktopAPI;
  snapshot?: ReviewSnapshot;
  draft?: SettingsDraft;
  stale: boolean;
  disabled: boolean;
  operation: MutableRefObject<AbortController | null>;
  poller: MutableRefObject<SerialPoller | null>;
  assessmentDrafts: Record<string, Record<string, DecisionDraft>>;
  comparisonDrafts: Record<string, ComparisonDraft>;
  commentEdits: Record<string, Record<string, CommentDraftEdit>>;
  setSnapshot: Dispatch<SetStateAction<ReviewSnapshot | undefined>>;
  setDraft: Dispatch<SetStateAction<SettingsDraft | undefined>>;
  setBusy: Dispatch<SetStateAction<string>>;
  setNotice: Dispatch<SetStateAction<string>>;
  setActionError: Dispatch<SetStateAction<string>>;
  setReviewRefresh: Dispatch<SetStateAction<number>>;
  setAssessmentDrafts: Dispatch<
    SetStateAction<Record<string, Record<string, DecisionDraft>>>
  >;
  setComparisonDrafts: Dispatch<
    SetStateAction<Record<string, ComparisonDraft>>
  >;
  setCommentEdits: Dispatch<
    SetStateAction<Record<string, Record<string, CommentDraftEdit>>>
  >;
}

export function useGitHubReviewActions({
  desktop,
  snapshot,
  draft,
  stale,
  disabled,
  operation,
  poller,
  assessmentDrafts,
  comparisonDrafts,
  commentEdits,
  setSnapshot,
  setDraft,
  setBusy,
  setNotice,
  setActionError,
  setReviewRefresh,
  setAssessmentDrafts,
  setComparisonDrafts,
  setCommentEdits,
}: UseGitHubReviewActionsOptions) {
  async function change<Result extends ReviewSnapshot>(
    label: string,
    request: (signal: AbortSignal) => Promise<Result>,
    onSuccess?: (value: Result) => void,
    onError: (message: string) => void = setActionError,
  ) {
    if (disabled || operation.current) return;
    const controller = new AbortController();
    operation.current = controller;
    poller.current?.stop();
    setBusy(label);
    setNotice('');
    setActionError('');
    try {
      const signal = AbortSignal.any([
        controller.signal,
        AbortSignal.timeout(15000),
      ]);
      const value = await request(signal);
      signal.throwIfAborted();
      setSnapshot(value);
      setReviewRefresh((previous) => previous + 1);
      onSuccess?.(value);
    } catch (error) {
      if (!controller.signal.aborted) onError(reviewError(error));
    } finally {
      operation.current = null;
      if (!controller.signal.aborted) {
        setBusy('');
        poller.current?.start();
      }
    }
  }

  function savedPolicy(job: ReviewJob) {
    if (
      !snapshot?.github.connected ||
      job.status === 'stale' ||
      !snapshot.config.repositories?.some(
        (repo) => repo.toLowerCase() === job.repository.toLowerCase(),
      )
    )
      return;

    const current = Object.entries(
      snapshot?.config.repositoryPolicies ?? {},
    ).find(
      ([repo]) => repo.toLowerCase() === job.repository.toLowerCase(),
    )?.[1];
    return current;
  }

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

  const scanEnabled =
    snapshot?.config.enabled &&
    snapshot.github.connected &&
    snapshot.codex.connected;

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

  const owner = snapshot?.github.account ?? '';

  function editAssessment(id: string, next?: DecisionDraft) {
    setAssessmentDrafts((all) => {
      const drafts = { ...all[owner] };
      if (next) drafts[id] = next;
      else delete drafts[id];
      return { ...all, [owner]: drafts };
    });
  }

  function editComment(id: string, edit?: CommentDraftEdit) {
    setCommentEdits((all) => {
      const edits = { ...all[owner] };
      if (edit) edits[id] = edit;
      else delete edits[id];
      return { ...all, [owner]: edits };
    });
  }

  function comparisonRuntimes(job: ReviewJob) {
    if (
      !snapshot?.github.connected ||
      !snapshot.config.repositories.some(
        (repo) => repo.toLowerCase() === job.repository.toLowerCase(),
      )
    )
      return [];
    const entries = savedPolicy(job)?.comparisonRuntimes;
    return entries?.length ? entries : [shellComparisonRuntime];
  }

  function editComparison(id: string, nextDraft?: ComparisonDraft) {
    setComparisonDrafts((all) => {
      const next = { ...all };
      if (nextDraft) next[id] = nextDraft;
      else delete next[id];
      return next;
    });
  }

  const assessments: AssessmentControls = {
    automation: {
      scenarios: (job) => savedPolicy(job)?.comparisonScenarios ?? [],
      onApprove: (job, candidate, comparison, name) => {
        if (!owner || !snapshot?.github.connected || job.status === 'stale')
          return;
        const { repository, number, baseSha, headSha } = job;
        void change(
          'Approving the recorded assertion…',
          (signal) =>
            githubReviewAPI.approveComparisonScenario(
              {
                account: owner,
                repository,
                number,
                baseSha,
                headSha,
                revision: snapshot.config.revision,
                candidateId: candidate.id,
                comparisonId: comparison.id,
                name,
                enable: true,
              },
              signal,
            ),
          () => setNotice('Automatic verification enabled for this scenario'),
        );
      },
    },
    comments: {
      edits: commentEdits[owner] ?? {},
      onEdit: editComment,
      onSave: (job, candidateId, edit) => {
        if (!owner || !snapshot?.github.connected || job.status === 'stale')
          return;
        const { repository, number, baseSha, headSha } = job;
        void change(
          'Saving local comment draft…',
          (signal) =>
            githubReviewAPI.saveCommentDraft(
              {
                repository,
                number,
                baseSha,
                headSha,
                candidateId,
                account: owner,
                body: edit.body,
                revision: edit.revision,
              },
              signal,
            ),
          () => {
            editComment(candidateId);
            setNotice('Local comment draft saved');
          },
        );
      },
      onReviewed: (job, candidateId, revision, reviewed) => {
        if (!owner || !snapshot?.github.connected || job.status === 'stale')
          return;
        const { repository, number, baseSha, headSha } = job;
        void change(
          'Updating draft status…',
          (signal) =>
            githubReviewAPI.reviewCommentDraft(
              {
                repository,
                number,
                baseSha,
                headSha,
                candidateId,
                account: owner,
                revision,
                reviewed,
              },
              signal,
            ),
          () =>
            setNotice(
              reviewed ? 'Draft marked as reviewed' : 'Draft marked as unread',
            ),
        );
      },
    },
    comparisons: {
      drafts: comparisonDrafts,
      ready: (job) => reviewEnvironment(snapshot, job.repository).configured,
      disabled: disabled || !snapshot?.github.connected || !owner,
      runtimes: comparisonRuntimes,
      onEdit: editComparison,
      onRun: (job, candidateId, edit) => {
        if (
          !owner ||
          !snapshot ||
          !reviewEnvironment(snapshot, job.repository).configured ||
          job.status === 'stale' ||
          !job.mergeBaseSha
        )
          return;
        const { repository, number, baseSha, headSha } = job;
        void change(
          'Queuing comparison…',
          (signal) =>
            githubReviewAPI.compare(
              {
                account: owner,
                repository,
                number,
                baseSha,
                headSha,
                revision: snapshot.config.revision,
                candidateId,
                requestId: edit.requestId,
                runtimeId: edit.runtime.id,
                assertion: edit.assertion,
              },
              signal,
            ),
          () => {
            editComparison(candidateId);
            setNotice('Comparison queued');
          },
        );
      },
    },
    drafts: assessmentDrafts[owner] ?? {},
    disabled: disabled || !snapshot?.github.connected || !owner,
    onEdit: editAssessment,
    onFollowup: (job, previousCandidateId, onOpened) => {
      if (!owner || !snapshot?.github.connected || job.status === 'stale')
        return;
      const { repository, number, baseSha, headSha } = job;
      void change(
        'Opening local follow-up…',
        async (signal) => {
          const target = { repository, number, baseSha, headSha };
          const updated = await githubReviewAPI.followup(
            {
              ...target,
              account: owner,
              previousCandidateId,
            },
            signal,
          );
          if (
            updated.jobs.some(
              (item) =>
                item.repository.toLowerCase() === repository.toLowerCase() &&
                item.number === number &&
                item.baseSha === baseSha &&
                item.headSha === headSha,
            )
          )
            return updated;
          const result = await githubReviewAPI.job(target, signal);
          return result.account.toLowerCase() === owner.toLowerCase()
            ? { ...updated, jobs: [...updated.jobs, result.job] }
            : updated;
        },
        (updated) => {
          const revision = updated.jobs.find(
            (j) =>
              j.repository.toLowerCase() === repository.toLowerCase() &&
              j.number === number &&
              j.baseSha === baseSha &&
              j.headSha === headSha,
          );
          const followup = revision?.followups?.find(
            (item) => item.originId === previousCandidateId,
          );
          if (followup) onOpened(followup.id);
          setNotice('Reviewer follow-up opened');
        },
      );
    },
    onSave: (job, candidateId, decision) => {
      if (!owner || !snapshot?.github.connected || job.status === 'stale')
        return;
      const { repository, number, baseSha, headSha } = job;
      void change(
        'Saving local assessment…',
        (signal) =>
          githubReviewAPI.decide(
            {
              account: owner,
              repository,
              number,
              baseSha,
              headSha,
              candidateId,
              revision: decision.revision,
              status: decision.status,
              note: decision.note,
              previousCandidateId: decision.previousCandidateId,
              evidenceIds: decision.evidence.map((item) => item.id),
            },
            signal,
          ),
        () => {
          editAssessment(candidateId);
          setNotice('Local assessment saved');
        },
      );
    },
    onOpenInCodex: (job) => {
      const env = reviewEnvironment(snapshot, job.repository);
      if (env.configured && env.machineId) {
        desktop.openApp('codex', {
          newVmMachineId: env.machineId,
          ...(env.projectId ? { newVmProjectId: env.projectId } : {}),
        });
      } else {
        desktop.openApp('codex');
      }
    },
  };

  return {
    change,
    scanEnabled,
    savedPolicy,
    saveSettings,
    connection,
    triggerScan,
    retryReview,
    refreshChecks,
    retryTest,
    confirmTestRecommendation,
    assessments,
  };
}
