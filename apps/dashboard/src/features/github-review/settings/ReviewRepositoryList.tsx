import { useEffect, useId, useRef, useState } from 'react';
import { Button, Field, TextArea } from '@cofy-x/axv-nextstep';
import {
  emptyPolicyDraft,
  isWatchedRepositoryName,
  watchedRepositoryLimit,
} from './review-settings';
import type { PolicyDraft } from './review-settings';
import './review-repositories.css';

type AddMode = 'single' | 'batch';

export function candidatesStatus(policy: PolicyDraft) {
  const count = policy.comparisonScenarios.length;
  const scenarios = `${count} ${count === 1 ? 'scenario' : 'scenarios'}`;
  if (policy.autoCandidateValidation && !count) return 'Waiting for a scenario';
  return count
    ? `${policy.autoCandidateValidation ? 'On' : 'Off'} · ${scenarios}`
    : 'Off';
}

function quickTestCount(policy: PolicyDraft) {
  return policy.profiles.length || Number(Boolean(policy.command.trim()));
}

export function ReviewRepositoryList({
  repositories,
  policies,
  disabled,
  returnFocus,
  onAdd,
  onConfigure,
}: {
  repositories: string[];
  policies: Record<string, PolicyDraft>;
  disabled: boolean;
  returnFocus?: string;
  onAdd: (newRepositories: string[]) => void;
  onConfigure: (repository: string) => void;
}) {
  const titleId = useId();
  const errorId = useId();
  const panel = useRef<HTMLElement>(null);
  const addPanel = useRef<HTMLDivElement>(null);
  const addButton = useRef<HTMLDivElement>(null);
  const pendingFocus = useRef('');
  const restoredFocus = useRef('');
  const previousMode = useRef<AddMode>(undefined);
  const [mode, setMode] = useState<AddMode>();
  const [single, setSingle] = useState('');
  const [batch, setBatch] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (mode)
      addPanel.current?.querySelector<HTMLElement>('input, textarea')?.focus();
    else if (previousMode.current && !pendingFocus.current)
      addButton.current?.querySelector('button')?.focus();
    previousMode.current = mode;
  }, [mode]);

  useEffect(() => {
    const repository = pendingFocus.current || returnFocus?.toLowerCase();
    if (
      !repository ||
      (!pendingFocus.current && restoredFocus.current === repository)
    )
      return;
    const trigger = Array.from(
      panel.current?.querySelectorAll<HTMLButtonElement>(
        'button[data-repository]',
      ) ?? [],
    ).find((item) => item.dataset.repository === repository);
    if (!trigger && pendingFocus.current) return;
    (trigger ?? addButton.current?.querySelector('button'))?.focus();
    pendingFocus.current = '';
    restoredFocus.current = repository;
  }, [repositories, returnFocus]);

  function changeMode(next?: AddMode) {
    if (next === 'batch' && !batch) setBatch(single);
    setMode(next);
    setError('');
  }

  function addRepositories() {
    if (disabled) return;
    const requested = (mode === 'batch' ? batch.split(/\r?\n/) : [single])
      .map((name) => name.trim())
      .filter(Boolean);
    if (!requested.length) {
      setError('Enter a repository as owner/repo.');
      return;
    }
    const invalid = requested.find((name) => !isWatchedRepositoryName(name));
    if (invalid) {
      setError(
        mode === 'batch'
          ? `Enter a valid owner/repo on line ${batch.split(/\r?\n/).findIndex((line) => line.trim() === invalid) + 1}.`
          : 'Enter a valid owner/repo.',
      );
      return;
    }
    const names = new Set(repositories.map((name) => name.toLowerCase()));
    const additions = requested.filter((name) => {
      const key = name.toLowerCase();
      if (names.has(key)) return false;
      names.add(key);
      return true;
    });
    if (!additions.length) {
      setError(
        mode === 'batch'
          ? 'These repositories are already in the list.'
          : 'This repository is already in the list.',
      );
      return;
    }
    if (names.size > watchedRepositoryLimit) {
      setError(
        `The watch list can contain up to ${watchedRepositoryLimit} repositories.`,
      );
      return;
    }
    pendingFocus.current = additions[0].toLowerCase();
    onAdd(additions);
    setSingle('');
    setBatch('');
    changeMode();
  }

  function cancelAdd() {
    setSingle('');
    setBatch('');
    changeMode();
  }

  return (
    <section
      aria-labelledby={titleId}
      className="github-review-repository-list"
      ref={panel}
    >
      <header className="github-review-row">
        <h2 id={titleId}>Repositories</h2>
        {!mode && (
          <div ref={addButton}>
            <Button
              primary
              disabled={disabled}
              onClick={() => changeMode('single')}
            >
              Add repository
            </Button>
          </div>
        )}
      </header>
      {mode && (
        <div
          aria-label="Add repositories"
          className="github-review-repository-add"
          ref={addPanel}
          role="group"
        >
          {mode === 'single' ? (
            <Field
              label="Repository name"
              placeholder="owner/repo"
              autoComplete="off"
              spellCheck={false}
              value={single}
              disabled={disabled}
              aria-invalid={!!error || undefined}
              aria-describedby={error ? errorId : undefined}
              onChange={(event) => {
                setSingle(event.target.value);
                setError('');
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  addRepositories();
                }
              }}
            />
          ) : (
            <TextArea
              label="Repository names (one owner/repo per line)"
              rows={4}
              spellCheck={false}
              value={batch}
              disabled={disabled}
              aria-invalid={!!error || undefined}
              aria-describedby={error ? errorId : undefined}
              onChange={(event) => {
                setBatch(event.target.value);
                setError('');
              }}
            />
          )}
          {error && (
            <p className="github-review-problem" id={errorId} role="alert">
              {error}
            </p>
          )}
          <div className="app-actions">
            <Button primary disabled={disabled} onClick={addRepositories}>
              Add to list
            </Button>
            <Button disabled={disabled} onClick={cancelAdd}>
              Cancel
            </Button>
            <Button
              disabled={disabled}
              onClick={() => changeMode(mode === 'single' ? 'batch' : 'single')}
            >
              {mode === 'single'
                ? 'Paste multiple repositories'
                : 'Add one repository'}
            </Button>
          </div>
        </div>
      )}
      {repositories.length ? (
        <ul>
          {repositories.map((repository) => {
            const key = repository.toLowerCase();
            const policy = policies[key] ?? emptyPolicyDraft;
            const quickTests = quickTestCount(policy);
            return (
              <li key={key} className="github-review-row">
                <div className="github-review-repository-description">
                  <strong>{repository}</strong>
                  <div className="github-review-meta">
                    <span>
                      {policy.rules.trim()
                        ? 'Custom review rules'
                        : 'Default review rules'}
                    </span>
                    <span>
                      {quickTests}{' '}
                      {quickTests === 1 ? 'quick test' : 'quick tests'}
                    </span>
                    <span>
                      Automatic verification{' '}
                      {candidatesStatus(policy).toLowerCase()}
                    </span>
                  </div>
                </div>
                <Button
                  aria-label={`Configure ${repository}`}
                  data-repository={key}
                  disabled={disabled}
                  onClick={() => onConfigure(repository)}
                >
                  Configure
                </Button>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="github-review-detail">
          Add repositories to watch for new pull requests.
        </p>
      )}
    </section>
  );
}
