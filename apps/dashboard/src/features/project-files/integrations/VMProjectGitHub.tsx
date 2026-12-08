import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Field } from '@cofy-x/axv-nextstep';
import type { DesktopAPI } from '@cofy-x/axv-nextstep';
import { openGitHubReviewPullRequest } from '../../../shared/desktop/app-launchers';
import type { VMProjectBinding } from '../../../shared/domains/projects/vm-api';
import { vmFileBindingKey } from '../vm-files/vm-file-observer';
import {
  githubLink,
  githubRepositoryAllowed,
  verifyGitDiffResult,
  verifyGitHubResult,
  verifyGitWorkspaceResult,
  vmGitHubAPI,
} from './vm-github-api';
import type {
  GitDiffScope,
  GitDiffSnapshot,
  GitHubAssociationState,
  GitHubGitState,
  GitHubRequest,
  GitHubResult,
  GitWorkspaceSnapshot,
} from './vm-github-api';
import {
  VMGitHubAssociationCard,
  VMGitHubObservationCard,
  VMGitHubReviewCard,
  VMGitHubSetupGuide,
  VMGitHubStateCard,
} from './VMProjectGitHubCards';
import { VMProjectGitWorkspace } from './VMProjectGitWorkspace';

const describe = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

export function VMProjectGitHub({
  desktop,
  projectId,
  hostId,
  binding,
  active,
  interactive,
  onOpenFile,
  onNoticeChange,
}: {
  desktop: DesktopAPI;
  projectId: string;
  hostId: string;
  binding: VMProjectBinding | null;
  active: boolean;
  interactive: boolean;
  onOpenFile?: (path: string) => void;
  onNoticeChange: (notice: '' | 'error' | 'working') => void;
}) {
  const [state, setState] = useState<GitHubAssociationState | null>(null);
  const [repository, setRepository] = useState('');
  const [git, setGit] = useState<GitHubGitState | null>(null);
  const [workspaceResult, setWorkspaceResult] = useState<{
    bindingKey: string;
    revision: number;
    snapshot: GitWorkspaceSnapshot;
  } | null>(null);
  const [selectedChange, setSelectedChange] = useState<{
    path: string;
    scope: GitDiffScope;
  } | null>(null);
  const [diff, setDiff] = useState<GitDiffSnapshot | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffError, setDiffError] = useState('');
  const [review, setReview] = useState<GitHubResult | null>(null);
  const [snapshot, setSnapshot] = useState<GitHubResult | null>(null);
  const [stale, setStale] = useState(false);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');
  const [working, setWorking] = useState('');
  const mounted = useRef(false);
  const generation = useRef(0);
  const diffGeneration = useRef(0);
  const pending = useRef<AbortController | null>(null);
  const diffPending = useRef<AbortController | null>(null);
  const context = JSON.stringify([
    hostId,
    projectId,
    binding ? vmFileBindingKey(binding) : '',
  ]);
  const latest = useRef({ context, active, interactive, state });
  latest.current = { context, active, interactive, state };
  const association = state?.association;
  const notice = error ? 'error' : working ? 'working' : '';

  useEffect(() => {
    onNoticeChange(notice);
  }, [notice, onNoticeChange]);

  const cancelDiff = useCallback(() => {
    diffGeneration.current++;
    diffPending.current?.abort();
    diffPending.current = null;
    setDiffLoading(false);
  }, []);

  const invalidate = useCallback(() => {
    generation.current++;
    pending.current?.abort();
    pending.current = null;
    setWorking('');
    cancelDiff();
  }, [cancelDiff]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      pending.current?.abort();
      diffPending.current?.abort();
    };
  }, []);

  useEffect(() => {
    invalidate();
    setReview(null);
    setGit(null);
    setWorkspaceResult(null);
    setSelectedChange(null);
    setDiff(null);
    setDiffError('');
    setStale(true);
  }, [context, invalidate]);

  useEffect(() => {
    if (!active) invalidate();
  }, [active, invalidate]);

  const loadAssociation = useCallback(async () => {
    invalidate();
    const currentGeneration = generation.current;
    const controller = new AbortController();
    pending.current = controller;
    setWorking('Loading association…');
    try {
      const result = await vmGitHubAPI.get(
        projectId,
        hostId,
        controller.signal,
      );
      if (
        !mounted.current ||
        controller.signal.aborted ||
        generation.current !== currentGeneration
      )
        return;
      if (!Number.isSafeInteger(result.revision) || result.revision < 0)
        throw new Error('GitHub returned an invalid association revision.');
      if (latest.current.state?.revision !== result.revision) {
        setReview(null);
        setStale(true);
      }
      setState(result);
      setError('');
    } catch (error) {
      if (mounted.current && generation.current === currentGeneration)
        setError(describe(error));
    } finally {
      if (mounted.current && generation.current === currentGeneration) {
        pending.current = null;
        setWorking('');
      }
    }
  }, [hostId, projectId, invalidate]);

  useEffect(() => {
    // Binding changes cancel in-flight work. Restart saved-settings reads;
    // provider observations still require an explicit action.
    if (active) void loadAssociation();
  }, [active, context, loadAssociation]);

  async function run(
    action: 'git' | 'workspace' | 'review' | 'associate' | 'clear' | 'refresh',
  ) {
    if (pending.current || !binding || !state || !latest.current.interactive)
      return;
    const captured: GitHubRequest = {
      binding: { ...binding },
      revision: state.revision,
    };
    if (action === 'review') captured.repository = repository;
    if (action === 'associate') {
      if (!review) return;
      captured.repository = review.observation.repository.nameWithOwner;
      captured.repositoryId = review.observation.repository.id;
      captured.accountId = review.observation.account.id;
    }
    if (action === 'refresh') {
      if (!association) return;
      captured.repositoryId = association.repository.id;
      captured.accountId = association.account.id;
    }
    const capturedContext = context;
    const currentGeneration = ++generation.current;
    const controller = new AbortController();
    pending.current = controller;
    const current = () =>
      mounted.current &&
      !controller.signal.aborted &&
      generation.current === currentGeneration &&
      latest.current.context === capturedContext &&
      latest.current.active &&
      latest.current.state?.revision === captured.revision;
    setWorking(
      action === 'refresh'
        ? 'Refreshing GitHub…'
        : action === 'git'
          ? 'Reading Git metadata…'
          : action === 'workspace'
            ? 'Inspecting Git workspace…'
            : action === 'review'
              ? 'Reviewing repository…'
              : 'Saving association…',
    );
    setError('');
    setFeedback('');
    if (action === 'review') setReview(null);
    if (action === 'refresh') setStale(true);
    try {
      if (action === 'associate' || action === 'clear') {
        const result = await vmGitHubAPI[action](
          projectId,
          captured,
          controller.signal,
        );
        if (!current()) return;
        if (
          result.revision !== captured.revision + 1 ||
          (action === 'clear' && result.association) ||
          (action === 'associate' &&
            (result.association?.repository.id !== captured.repositoryId ||
              result.association?.account.id !== captured.accountId ||
              result.association?.machineId !== captured.binding.machineId ||
              result.association?.profile !== 'axv'))
        )
          throw new Error(
            'The association receipt does not match the reviewed target. Reload the association before continuing.',
          );
        setState(result);
        setReview(null);
        setSnapshot(null);
        setFeedback(
          action === 'associate'
            ? 'Repository associated. Refresh to read PRs and checks.'
            : 'Repository association cleared.',
        );
      } else if (action === 'workspace') {
        cancelDiff();
        setSelectedChange(null);
        setDiff(null);
        setDiffError('');
        const result = await vmGitHubAPI.workspace(
          projectId,
          captured,
          controller.signal,
        );
        if (!current()) return;
        verifyGitWorkspaceResult(result, captured);
        setGit(result.workspace.git);
        setWorkspaceResult({
          bindingKey: vmFileBindingKey(result.binding),
          revision: result.revision,
          snapshot: result.workspace,
        });
      } else {
        const result = await vmGitHubAPI[action](
          projectId,
          captured,
          controller.signal,
        );
        if (!current()) return;
        verifyGitHubResult(result, captured);
        setGit(result.observation.git);
        if (
          action !== 'refresh' &&
          snapshot &&
          (snapshot.observation.git.headSha !==
            result.observation.git.headSha ||
            snapshot.observation.git.branch !== result.observation.git.branch)
        )
          setStale(true);
        if (action === 'review') {
          if (
            !result.observation.repository.id ||
            !result.observation.account.id ||
            !githubRepositoryAllowed(
              result.observation.repository.nameWithOwner,
            ) ||
            !githubLink(result.observation.repository.url)
          )
            throw new Error(
              'GitHub did not return a reviewable repository and account.',
            );
          setReview(result);
        }
        if (action === 'refresh') {
          setSnapshot(result);
          setStale(false);
        }
      }
    } catch (error) {
      if (current()) {
        setError(describe(error));
        setStale(true);
      }
    } finally {
      if (mounted.current && generation.current === currentGeneration) {
        pending.current = null;
        setWorking('');
      }
    }
  }

  async function inspectDiff(path: string, scope: GitDiffScope) {
    if (!binding || !state || !latest.current.interactive) return;
    cancelDiff();
    const capturedContext = context;
    const currentGeneration = ++diffGeneration.current;
    const controller = new AbortController();
    diffPending.current = controller;
    const captured: GitHubRequest = {
      binding: { ...binding },
      revision: state.revision,
      path,
      diffScope: scope,
    };
    setSelectedChange({ path, scope });
    setDiff(null);
    setDiffError('');
    setDiffLoading(true);
    try {
      const result = await vmGitHubAPI.diff(
        projectId,
        captured,
        controller.signal,
      );
      if (
        !mounted.current ||
        controller.signal.aborted ||
        diffGeneration.current !== currentGeneration ||
        latest.current.context !== capturedContext ||
        !latest.current.active ||
        latest.current.state?.revision !== captured.revision
      )
        return;
      verifyGitDiffResult(result, captured);
      setDiff(result.diff);
    } catch (err) {
      if (
        mounted.current &&
        !controller.signal.aborted &&
        diffGeneration.current === currentGeneration &&
        latest.current.context === capturedContext
      )
        setDiffError(describe(err));
    } finally {
      if (mounted.current && diffGeneration.current === currentGeneration) {
        diffPending.current = null;
        setDiffLoading(false);
      }
    }
  }

  const disabled = !interactive || !!working || !binding || !state;
  const observation = snapshot?.observation;
  const localGit = git || observation?.git;
  const workspaceStale =
    !!workspaceResult &&
    (!binding ||
      workspaceResult.revision !== state?.revision ||
      workspaceResult.bindingKey !== vmFileBindingKey(binding));
  const differentMachine =
    !!association && association.machineId !== binding?.machineId;
  const observedStale =
    stale ||
    snapshot?.revision !== state?.revision ||
    (!!snapshot &&
      (!binding ||
        vmFileBindingKey(snapshot.binding) !== vmFileBindingKey(binding)));

  return (
    <div className="vm-project-github">
      <h2 className="vm-project-workflow-title">GitHub project review</h2>
      <p>
        Review this project’s repository and account explicitly. Reads use the
        dedicated AXV profile in this VM; refresh never creates a project task.
      </p>
      {error && (
        <p className="project-error" role="alert">
          {error}
        </p>
      )}
      {!binding && (
        <p role="status">
          The VM project is unavailable. Reconnect the project explicitly.
        </p>
      )}
      <div className="app-actions vm-github-actions">
        <Button
          disabled={!interactive || !!working}
          onClick={() => void loadAssociation()}
        >
          Reload association
        </Button>
        <Button disabled={disabled} onClick={() => void run('git')}>
          Read Git metadata
        </Button>
        <Button disabled={disabled} onClick={() => void run('workspace')}>
          Inspect Git workspace
        </Button>
        <Button
          primary
          disabled={disabled || !association || differentMachine}
          onClick={() => void run('refresh')}
        >
          Refresh GitHub
        </Button>
      </div>
      {(working || feedback) && <p role="status">{working || feedback}</p>}
      <VMGitHubAssociationCard
        association={association}
        differentMachine={differentMachine}
        disabled={disabled}
        onClear={() => void run('clear')}
      />
      {localGit && <VMGitHubStateCard git={localGit} />}
      {workspaceResult && (
        <VMProjectGitWorkspace
          workspace={workspaceResult.snapshot}
          stale={workspaceStale}
          selectedChange={selectedChange}
          diff={diff}
          diffLoading={diffLoading}
          diffError={diffError}
          disabled={disabled}
          onSelectDiff={(targetPath, scope) =>
            void inspectDiff(targetPath, scope)
          }
          onOpenFile={onOpenFile}
        />
      )}
      {observation && (
        <VMGitHubObservationCard
          observation={observation}
          localGit={localGit}
          observedStale={observedStale}
          reviewDisabled={!interactive}
          onOpenInGitHubReview={(pr) =>
            openGitHubReviewPullRequest(desktop, {
              repository: pr.baseRepository.nameWithOwner,
              number: pr.number,
              url: pr.url,
              headSha: pr.headSha,
            })
          }
        />
      )}
      <section aria-label="GitHub repository association">
        <h3>Review repository</h3>
        <Field
          label="GitHub repository"
          value={repository}
          placeholder="owner/repository"
          disabled={!interactive || !!working}
          onChange={(event) => {
            invalidate();
            setRepository(event.target.value);
            setReview(null);
          }}
        />
        <div className="app-actions vm-github-actions">
          <Button
            disabled={disabled || !githubRepositoryAllowed(repository)}
            onClick={() => void run('review')}
          >
            Review repository and account
          </Button>
          <Button
            primary
            disabled={disabled || !review}
            onClick={() => void run('associate')}
          >
            Associate reviewed repository
          </Button>
        </div>
        {git?.remotes.length ? (
          <div aria-label="Repository candidates">
            <p>Remote candidates require review:</p>
            <ul>
              {git.remotes.map((remote, index) => (
                <li key={`${remote.name}:${index}`}>
                  <Button
                    disabled={disabled}
                    onClick={() => {
                      invalidate();
                      setRepository(remote.repository);
                      setReview(null);
                    }}
                  >
                    {remote.name} · {remote.repository}
                  </Button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {git?.remotesPartial && <p>Remote candidates are incomplete.</p>}
        {review && <VMGitHubReviewCard review={review} />}
      </section>
      <VMGitHubSetupGuide />
    </div>
  );
}
