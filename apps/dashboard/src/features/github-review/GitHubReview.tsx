import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, IconButton, StatusBar, Tabs } from '@cofy-x/axv-nextstep';
import type { AppWindowProps } from '@cofy-x/axv-nextstep';
import { startVisiblePoller } from '../../shared/api/useVisiblePoller';
import { githubReviewAPI, reviewError } from './api';
import type { ReviewSnapshot, ReviewTarget } from './api';
import { ReviewHistory } from './inbox/ReviewHistory';
import { ReviewAutomationStatus } from './inbox/ReviewAutomationStatus';
import { ReviewIntake } from './inbox/ReviewIntake';
import { ReviewSettings } from './settings/ReviewSettings';
import type { ReviewSettingsDestination } from './settings/ReviewSettings';
import { configDraft } from './settings/review-settings';
import type { SettingsDraft, SettingsPatch } from './settings/review-settings';
import type { DecisionDraft } from './candidates/CandidateDecisions';
import type { ComparisonDraft } from './candidates/CandidateComparisons';
import type { CommentDraftEdit } from './candidates/CommentDraft';
import { useGitHubReviewActions } from './useGitHubReviewActions';
import './github-review.css';

function parseRequestedPullRequest(raw: unknown):
  | {
      repository: string;
      number: number;
      url: string;
      headSha?: string;
      requestId: string;
    }
  | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const candidate = raw as Record<string, unknown>;
  if (
    typeof candidate.repository !== 'string' ||
    typeof candidate.number !== 'number' ||
    typeof candidate.url !== 'string' ||
    typeof candidate.requestId !== 'string' ||
    !candidate.requestId
  )
    return undefined;
  return {
    repository: candidate.repository,
    number: candidate.number,
    url: candidate.url,
    headSha:
      typeof candidate.headSha === 'string' ? candidate.headSha : undefined,
    requestId: candidate.requestId,
  };
}

function parseRequestedReviewTarget(
  raw: unknown,
): (ReviewTarget & { requestId: string }) | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const candidate = raw as Record<string, unknown>;
  if (
    typeof candidate.repository !== 'string' ||
    typeof candidate.number !== 'number' ||
    typeof candidate.baseSha !== 'string' ||
    typeof candidate.headSha !== 'string' ||
    typeof candidate.requestId !== 'string' ||
    !candidate.requestId
  )
    return undefined;
  return {
    repository: candidate.repository,
    number: candidate.number,
    baseSha: candidate.baseSha,
    headSha: candidate.headSha,
    requestId: candidate.requestId,
  };
}

function confirmDiscard(desktop: AppWindowProps['desktop']) {
  return desktop.dialog({
    title: 'Discard review settings?',
    message: 'Unsaved review settings will be lost.',
    buttons: [
      { label: 'Cancel', value: 'cancel', cancel: true, default: true },
      { label: 'Discard settings', value: 'discard' },
    ],
  });
}

export function GitHubReview({
  window,
  desktop,
  interactive = true,
}: AppWindowProps) {
  const [snapshot, setSnapshot] = useState<ReviewSnapshot>();
  const snapshotRef = useRef<ReviewSnapshot>(undefined);
  snapshotRef.current = snapshot;
  const [draft, setDraft] = useState<SettingsDraft>();
  const [settingsNavigation, setSettingsNavigation] = useState<{
    section: ReviewSettingsDestination;
  }>();
  const [busy, setBusy] = useState('');
  const [readError, setReadError] = useState('');
  const [actionError, setActionError] = useState('');
  const [notice, setNotice] = useState('');
  const [reviewRefresh, setReviewRefresh] = useState(0);
  const [assessmentDrafts, setAssessmentDrafts] = useState<
    Record<string, Record<string, DecisionDraft>>
  >({});
  const [comparisonDrafts, setComparisonDrafts] = useState<
    Record<string, ComparisonDraft>
  >({});
  const [commentEdits, setCommentEdits] = useState<
    Record<string, Record<string, CommentDraftEdit>>
  >({});
  const [intakePrefill, setIntakePrefill] = useState<{
    url: string;
    requestId: string;
  }>();
  const [clearSelectionKey, setClearSelectionKey] = useState('');
  const handledPullRequest = useRef('');
  const operation = useRef<AbortController>(null);
  const poller = useRef<{
    start: () => void;
    stop: () => void;
    refresh: () => void;
  }>(null);
  const hasReviews = snapshot?.hasJobs ?? Boolean(snapshot?.jobs?.length);
  const requestedPullRequest = parseRequestedPullRequest(
    window.viewState.githubReviewPullRequest,
  );
  const requestedTarget = parseRequestedReviewTarget(
    window.viewState.githubReviewTarget,
  );
  const consumeIntakePrefill = useCallback((requestId: string) => {
    setIntakePrefill((current) =>
      current?.requestId === requestId ? undefined : current,
    );
  }, []);
  const consumeRequestedTarget = useCallback(
    (requestId: string) => {
      desktop.updateWindowState(window.id, (state) => {
        const current = parseRequestedReviewTarget(state.githubReviewTarget);
        if (current?.requestId !== requestId) return state;
        const next = { ...state };
        delete next.githubReviewTarget;
        return next;
      });
    },
    [desktop, window.id],
  );
  const tab =
    window.viewState.githubReviewTab === 'settings' ||
    window.viewState.githubReviewTab === 'history'
      ? window.viewState.githubReviewTab
      : snapshot && !snapshot.config.repositories?.length && !hasReviews
        ? 'settings'
        : 'history';
  const saved = snapshot && configDraft(snapshot.config);
  const settings = draft ?? saved;
  const stale = !!(draft && saved && draft.revision !== saved.revision);
  const disabled = !interactive || !!busy || !!readError;

  useEffect(() => {
    if (!requestedPullRequest) return;
    if (handledPullRequest.current === requestedPullRequest.requestId) return;
    const findMatch = (jobs: ReviewSnapshot['jobs']) => {
      const matches = (jobs ?? []).filter(
        (job) =>
          job.repository.toLowerCase() ===
            requestedPullRequest.repository.toLowerCase() &&
          job.number === requestedPullRequest.number,
      );
      return (
        (requestedPullRequest.headSha
          ? matches.find((job) => job.headSha === requestedPullRequest.headSha)
          : undefined) ?? matches[0]
      );
    };

    const applyResolution = (resolvedSnapshot: ReviewSnapshot) => {
      const exactMatch = findMatch(resolvedSnapshot.jobs);
      if (exactMatch) {
        desktop.updateWindowState(window.id, (state) => {
          const next: Record<string, unknown> = {
            ...state,
            githubReviewTab: 'history',
            githubReviewTarget: {
              repository: exactMatch.repository,
              number: exactMatch.number,
              baseSha: exactMatch.baseSha,
              headSha: exactMatch.headSha,
              requestId: requestedPullRequest.requestId,
            },
          };
          delete next.githubReviewPullRequest;
          return next;
        });
        return;
      }
      setClearSelectionKey(requestedPullRequest.requestId);
      setIntakePrefill({
        url: requestedPullRequest.url,
        requestId: requestedPullRequest.requestId,
      });
      desktop.updateWindowState(window.id, (state) => {
        const current = parseRequestedPullRequest(
          state.githubReviewPullRequest,
        );
        if (current?.requestId !== requestedPullRequest.requestId) return state;
        const next: Record<string, unknown> = {
          ...state,
          githubReviewTab: 'history',
        };
        delete next.githubReviewPullRequest;
        return next;
      });
    };

    const currentSnapshot = snapshotRef.current;
    const immediateMatch = currentSnapshot && findMatch(currentSnapshot.jobs);
    if (immediateMatch && currentSnapshot) {
      handledPullRequest.current = requestedPullRequest.requestId;
      applyResolution(currentSnapshot);
      return;
    }

    const controller = new AbortController();
    void (async () => {
      try {
        const fresh = await githubReviewAPI.snapshot(controller.signal);
        if (controller.signal.aborted) return;
        handledPullRequest.current = requestedPullRequest.requestId;
        setSnapshot(fresh);
        setReadError('');
        applyResolution(fresh);
      } catch (err) {
        if (controller.signal.aborted) return;
        setReadError(reviewError(err));
      }
    })();
    return () => controller.abort();
  }, [desktop, requestedPullRequest, window.id]);

  useEffect(() => {
    if (!interactive) return;
    const current = startVisiblePoller({
      enabled: true,
      timeoutMs: 15000,
      intervalMs: 2500,
      read: async ({ signal, isCurrent }) => {
        const value = await githubReviewAPI.snapshot(signal);
        if (isCurrent() && !signal.aborted) {
          setSnapshot(value);
          setReadError('');
        }
      },
      onError: (error) => setReadError(reviewError(error)),
    });
    const handle = {
      start: current.start,
      stop: current.pause,
      refresh: current.refresh,
    };
    poller.current = handle;
    if (operation.current) current.pause();
    return () => {
      current.stop();
      poller.current = null;
    };
  }, [interactive]);

  useEffect(() => () => operation.current?.abort(), []);
  useEffect(
    () =>
      desktop.beforeClose(window.id, async () => {
        const dirtyDecisions = Object.values(assessmentDrafts).some((byId) =>
          Object.values(byId).some((d) => d.changed),
        );
        const recordedComparisons = new Set(
          snapshot?.jobs.flatMap((job) =>
            [...(job.candidates ?? []), ...(job.followups ?? [])].flatMap(
              (candidate) => candidate.comparisons?.map((run) => run.id) ?? [],
            ),
          ),
        );
        const dirtyComparisons = Object.values(comparisonDrafts).some(
          (d) => !!d.assertion.trim() && !recordedComparisons.has(d.requestId),
        );
        const dirtyComments = Object.values(commentEdits).some((byId) =>
          Object.values(byId).some((edit) => edit.body !== edit.savedBody),
        );
        if (dirtyDecisions || dirtyComparisons || dirtyComments) {
          const answer = await desktop.dialog({
            title: 'Close GitHub Review?',
            message: 'Closing will discard your unsaved GitHub Review edits.',
            buttons: [
              {
                label: 'Keep editing',
                value: 'keep',
                cancel: true,
                default: true,
              },
              { label: 'Discard edits', value: 'discard' },
            ],
          });
          return answer?.button === 'discard';
        }
        if (!draft) return true;
        return (await confirmDiscard(desktop))?.button === 'discard';
      }),
    [
      desktop,
      window.id,
      draft,
      assessmentDrafts,
      comparisonDrafts,
      commentEdits,
      snapshot,
    ],
  );

  function edit(change: SettingsPatch) {
    if (!settings) return;
    const next = { ...settings, ...change };
    const unchanged =
      next.revision === saved?.revision &&
      JSON.stringify(next.repositories) ===
        JSON.stringify(saved.repositories) &&
      next.intervalMinutes === saved.intervalMinutes &&
      next.dailyLimit === saved.dailyLimit &&
      next.enabled === saved.enabled &&
      next.watchOnly === saved.watchOnly &&
      JSON.stringify(next.policies) === JSON.stringify(saved.policies) &&
      JSON.stringify(next.vmTargets) === JSON.stringify(saved.vmTargets);
    setDraft(unchanged ? undefined : next);
    setNotice('');
    setActionError('');
  }

  async function reloadSettings() {
    if ((await confirmDiscard(desktop))?.button === 'discard') {
      setDraft(undefined);
      setActionError('');
      poller.current?.refresh();
    }
  }

  const {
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
  } = useGitHubReviewActions({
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
  });

  const refreshStatus = (
    <IconButton
      icon="refresh"
      label="Refresh review status"
      disabled={!interactive || !!busy}
      onClick={() => {
        poller.current?.refresh();
        setReviewRefresh((previous) => previous + 1);
      }}
    />
  );

  return (
    <div className="github-review-app">
      <Tabs
        label="GitHub Review sections"
        value={tab}
        tabs={[
          { id: 'history', label: 'Pull requests', disabled: !interactive },
          { id: 'settings', label: 'Settings', disabled: !interactive },
        ]}
        onChange={(next) =>
          desktop.updateWindowState(window.id, (state) => ({
            ...state,
            githubReviewTab: next,
          }))
        }
      >
        {readError && (
          <p className="app-error" role="alert">
            {readError} {snapshot && 'Shown results may be stale.'}
          </p>
        )}
        {actionError && (
          <p className="app-error" role="alert">
            {actionError}
          </p>
        )}
        {snapshot?.error && snapshot.error !== snapshot.discovery?.error && (
          <p className="app-error" role="alert">
            {snapshot.error}
          </p>
        )}
        {!snapshot || !settings ? (
          !readError && (
            <p className="app-pad" role="status">
              Loading GitHub Review…
            </p>
          )
        ) : (
          <>
            <ReviewSettings
              active={tab === 'settings'}
              interactive={interactive}
              snapshot={snapshot}
              values={settings}
              navigation={settingsNavigation}
              dirty={Boolean(draft)}
              stale={stale}
              disabled={disabled}
              desktop={desktop}
              onEdit={edit}
              onSave={saveSettings}
              onReload={() => void reloadSettings()}
              onConnect={(provider) => connection('connect', provider)}
              onDisconnect={(provider) => connection('disconnect', provider)}
            />
            <div
              className="app-pad"
              hidden={tab !== 'history'}
              inert={!interactive || tab !== 'history'}
            >
              <ReviewHistory
                inboxControls={(openReview) => (
                  <>
                    <ReviewIntake
                      disabled={disabled}
                      pending={busy === 'Checking the pull request…'}
                      connected={
                        snapshot.github.connected && snapshot.codex.connected
                      }
                      prefill={intakePrefill}
                      onConsumePrefill={consumeIntakePrefill}
                      onRequest={(target, close, onError) => {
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
                      }}
                    >
                      <Button
                        disabled={disabled || !scanEnabled}
                        onClick={triggerScan}
                      >
                        Scan now
                      </Button>
                      {refreshStatus}
                    </ReviewIntake>
                    <ReviewAutomationStatus
                      snapshot={snapshot}
                      onOpenSettings={(section) => {
                        setSettingsNavigation({ section });
                        desktop.updateWindowState(window.id, (state) => ({
                          ...state,
                          githubReviewTab: 'settings',
                        }));
                      }}
                    />
                  </>
                )}
                dailyLimitReached={
                  snapshot.budget.used >= snapshot.config.dailyLimit
                }
                refreshStatus={refreshStatus}
                account={
                  snapshot.reviewAccount ?? snapshot.github.account ?? ''
                }
                hasJobs={hasReviews}
                refreshKey={reviewRefresh}
                assessments={assessments}
                latestDisabled={
                  disabled ||
                  !snapshot.github.connected ||
                  !snapshot.codex.connected
                }
                onLatest={(job, select) => {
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
                }}
                retryDisabled={disabled || !scanEnabled}
                key={snapshot.reviewAccount ?? snapshot.github.account ?? ''}
                interactive={interactive && tab === 'history'}
                savedPolicy={savedPolicy}
                testDisabled={disabled}
                onRetry={retryReview}
                onRetryTest={retryTest}
                onConfirmRecommendation={confirmTestRecommendation}
                onRefreshChecks={refreshChecks}
                checksDisabled={disabled || !snapshot.github.connected}
                requestedTarget={requestedTarget}
                onConsumeRequestedTarget={consumeRequestedTarget}
                clearSelectionKey={clearSelectionKey}
              />
            </div>
          </>
        )}
      </Tabs>
      <StatusBar>{busy || notice}</StatusBar>
    </div>
  );
}
