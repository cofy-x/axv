import { useEffect, useId, useRef, useState } from 'react';
import { Button, Checkbox, TextArea } from '@cofy-x/axv-nextstep';
import { ComparisonRuntimes } from '../candidates/ComparisonRuntimes';
import { QuickTestProfiles } from './QuickTestProfiles';
import { ReviewVMTargetSelector } from './ReviewVMTargetSelector';
import { candidatesStatus } from './ReviewRepositoryList';
import type { PolicyDraft, RepositorySettingsIssue } from './review-settings';
import { githubReviewAPI, reviewError } from '../api';
import type {
  RepositoryReviewEnvironment,
  ReviewVMReadiness,
  ReviewVMTarget,
} from '../api';
import './review-repositories.css';

export function ReviewRepositoryEditor({
  repository,
  policy,
  vmTarget,
  disabled,
  environment,
  issue,
  onBack,
  onChange,
  onChangeVMTarget,
  onStopWatching,
}: {
  repository: string;
  policy: PolicyDraft;
  vmTarget?: ReviewVMTarget;
  disabled: boolean;
  environment: RepositoryReviewEnvironment;
  issue?: RepositorySettingsIssue;
  onBack: () => void;
  onChange: (patch: Partial<PolicyDraft>) => void;
  onChangeVMTarget: (target?: ReviewVMTarget) => void;
  onStopWatching: () => void;
}) {
  const titleId = useId();
  const errorId = useId();
  const title = useRef<HTMLHeadingElement>(null);
  const rules = useRef<HTMLDetailsElement>(null);
  const vmTests = useRef<HTMLDetailsElement>(null);
  const verification = useRef<HTMLDetailsElement>(null);
  const readinessRequest = useRef<AbortController>(null);
  const [readiness, setReadiness] = useState<ReviewVMReadiness>();
  const [checkingVM, setCheckingVM] = useState(false);
  const [vmSectionOpen, setVmSectionOpen] = useState(false);

  useEffect(() => {
    title.current?.focus();
  }, [repository]);

  useEffect(() => () => readinessRequest.current?.abort(), []);

  async function checkVM() {
    if (readinessRequest.current) return;
    const controller = new AbortController();
    readinessRequest.current = controller;
    setCheckingVM(true);
    setReadiness(undefined);
    try {
      const result = await githubReviewAPI.vmReadiness(
        repository,
        AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]),
      );
      if (!controller.signal.aborted) setReadiness(result);
    } catch (error) {
      if (!controller.signal.aborted)
        setReadiness({ status: 'error', message: reviewError(error) });
    } finally {
      readinessRequest.current = null;
      if (!controller.signal.aborted) setCheckingVM(false);
    }
  }

  useEffect(() => {
    if (!issue) return;
    const section =
      issue.kind === 'rules'
        ? rules.current
        : issue.kind === 'verification'
          ? verification.current
          : vmTests.current;
    if (!section) return;
    section.open = true;
    const runtimeGroup =
      issue.kind === 'runtime'
        ? section.querySelector<HTMLDetailsElement>('[data-review-runtimes]')
        : null;
    if (runtimeGroup) runtimeGroup.open = true;
    const id = issue.kind === 'quick-test' ? issue.profileId : issue.runtimeId;
    const editor = id
      ? Array.from(
          (runtimeGroup ?? section).querySelectorAll<HTMLElement>(
            '[data-review-settings-item]',
          ),
        ).find((item) => item.dataset.reviewSettingsItem === id)
      : section;
    const field =
      issue.kind === 'quick-test' && !issue.profileId
        ? section.querySelector<HTMLElement>('[data-review-legacy-command]')
        : editor?.querySelector<HTMLElement>('[aria-invalid="true"]');
    if (field) {
      const group = field.closest('details');
      if (group) group.open = true;
    }
    (field ?? section.querySelector('summary'))?.focus();
  }, [issue]);

  return (
    <section
      aria-labelledby={titleId}
      className="github-review-repository-editor"
    >
      <Button className="github-review-repository-back" onClick={onBack}>
        Back to repositories
      </Button>
      <h2 id={titleId} ref={title} tabIndex={-1}>
        {repository}
      </h2>
      <fieldset disabled={disabled} aria-label="Repository policy">
        <details ref={rules} className="github-review-repository-group">
          <summary>
            Review rules{' '}
            <span>{policy.rules.trim() ? 'Custom' : 'Defaults'}</span>
          </summary>
          <div className="github-review-repository-fields">
            {issue?.kind === 'rules' && (
              <p id={errorId} className="github-review-problem" role="alert">
                {issue.message}
              </p>
            )}
            <TextArea
              label="Review rules"
              placeholder="What should Codex check in this repository?"
              rows={4}
              value={policy.rules}
              aria-invalid={issue?.kind === 'rules' || undefined}
              aria-describedby={issue?.kind === 'rules' ? errorId : undefined}
              onChange={(event) => onChange({ rules: event.target.value })}
            />
          </div>
        </details>
        <details
          ref={vmTests}
          className="github-review-repository-group"
          onToggle={(event) => {
            setVmSectionOpen(event.currentTarget.open);
            if (
              event.currentTarget.open &&
              environment.configured &&
              !readiness
            )
              void checkVM();
          }}
        >
          <summary>
            VM tests{' '}
            <span>
              {vmTarget
                ? vmTarget.name
                : environment.configured
                  ? environment.name
                  : 'Review VM needs setup'}
            </span>
          </summary>
          <div className="github-review-repository-fields">
            {(issue?.kind === 'quick-test' || issue?.kind === 'runtime') && (
              <p id={errorId} className="github-review-problem" role="alert">
                {issue.message}
              </p>
            )}
            <ReviewVMTargetSelector
              active={vmSectionOpen}
              disabled={disabled}
              environment={environment}
              target={vmTarget}
              onChange={onChangeVMTarget}
            />
            {environment.configured ? (
              <div>
                {(checkingVM || readiness) && (
                  <p
                    role="status"
                    className={
                      !readiness || readiness.status === 'reachable'
                        ? 'github-review-detail'
                        : 'github-review-problem'
                    }
                  >
                    {checkingVM
                      ? 'Checking the review VM…'
                      : readiness?.message}
                  </p>
                )}
                {!checkingVM && (
                  <Button onClick={() => void checkVM()}>
                    {readiness ? 'Recheck VM' : 'Check VM'}
                  </Button>
                )}
              </div>
            ) : (
              <p className="github-review-detail">
                Set up the review VM on this host before running local tests or
                candidate comparisons.
              </p>
            )}
            <QuickTestProfiles
              profiles={policy.profiles}
              singleCommand={policy.command}
              onProfiles={(profiles) => onChange({ profiles })}
              onCommand={(command) => onChange({ command })}
              issue={issue?.kind === 'quick-test' ? issue : undefined}
              errorId={errorId}
            />
            <ComparisonRuntimes
              runtimes={policy.runtimes}
              onChange={(runtimes) => onChange({ runtimes })}
              issue={issue?.kind === 'runtime' ? issue : undefined}
              errorId={errorId}
            />
          </div>
        </details>
        <details ref={verification} className="github-review-repository-group">
          <summary>
            Automatic candidate verification{' '}
            <span>{candidatesStatus(policy)}</span>
          </summary>
          <div className="github-review-repository-fields">
            {issue?.kind === 'verification' && (
              <p id={errorId} className="github-review-problem" role="alert">
                {issue.message}
              </p>
            )}
            <Checkbox
              label="Enable automatic candidate verification"
              checked={policy.autoCandidateValidation}
              disabled={
                !policy.autoCandidateValidation &&
                !policy.comparisonScenarios.length
              }
              aria-invalid={issue?.kind === 'verification' || undefined}
              aria-describedby={
                issue?.kind === 'verification' ? errorId : undefined
              }
              onChange={(event) =>
                onChange({ autoCandidateValidation: event.target.checked })
              }
            />
            <p className="github-review-detail">
              {policy.comparisonScenarios.length
                ? 'AXV runs approved comparisons in the review VM. Candidates without a match still need manual verification.'
                : 'Confirm a reproduced regression and approve its comparison to enable verification for this repository.'}
            </p>
            {policy.comparisonScenarios.length > 0 && (
              <ul
                aria-label="Approved comparison scenarios"
                className="github-review-repository-scenarios"
              >
                {policy.comparisonScenarios.map((scenario) => (
                  <li key={scenario.id}>
                    <strong>{scenario.name}</strong>
                    <span className="github-review-detail">
                      <code>{scenario.path}</code> ·{' '}
                      {scenario.side === 'base' ? 'Diff base' : 'PR head'}
                      {scenario.title !== scenario.name &&
                        ` · ${scenario.title}`}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </details>
      </fieldset>
      <div className="github-review-repository-stop">
        <Button disabled={disabled} onClick={onStopWatching}>
          Stop watching
        </Button>
      </div>
    </section>
  );
}
