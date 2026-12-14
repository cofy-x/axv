import type { DesktopAPI } from '@cofy-x/axv-nextstep';
import type { Dispatch, SetStateAction } from 'react';
import { openCodexNewVMSession } from '../../shared/desktop/app-launchers';
import {
  githubReviewAPI,
  reviewEnvironment,
  shellComparisonRuntime,
} from './api';
import type { ReviewJob, ReviewSnapshot } from './api';
import type {
  AssessmentControls,
  DecisionDraft,
} from './candidates/CandidateDecisions';
import type { ComparisonDraft } from './candidates/CandidateComparisons';
import type { CommentDraftEdit } from './candidates/CommentDraft';
import { findSavedRepositoryPolicy } from './useReviewJobActions';
import type { ReviewMutationRunner } from './useReviewMutation';

export function useCandidateAssessmentActions({
  desktop,
  snapshot,
  disabled,
  change,
  assessmentDrafts,
  comparisonDrafts,
  commentEdits,
  setNotice,
  setAssessmentDrafts,
  setComparisonDrafts,
  setCommentEdits,
}: {
  desktop: DesktopAPI;
  snapshot?: ReviewSnapshot;
  disabled: boolean;
  change: ReviewMutationRunner;
  assessmentDrafts: Record<string, Record<string, DecisionDraft>>;
  comparisonDrafts: Record<string, ComparisonDraft>;
  commentEdits: Record<string, Record<string, CommentDraftEdit>>;
  setNotice: Dispatch<SetStateAction<string>>;
  setAssessmentDrafts: Dispatch<
    SetStateAction<Record<string, Record<string, DecisionDraft>>>
  >;
  setComparisonDrafts: Dispatch<
    SetStateAction<Record<string, ComparisonDraft>>
  >;
  setCommentEdits: Dispatch<
    SetStateAction<Record<string, Record<string, CommentDraftEdit>>>
  >;
}): AssessmentControls {
  const owner = snapshot?.github.account ?? '';
  const savedPolicy = (job: ReviewJob) =>
    findSavedRepositoryPolicy(snapshot, job);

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

  return {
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
        openCodexNewVMSession(desktop, {
          machineId: env.machineId,
          ...(env.projectId ? { projectId: env.projectId } : {}),
        });
      } else {
        desktop.openApp('codex');
      }
    },
  };
}
