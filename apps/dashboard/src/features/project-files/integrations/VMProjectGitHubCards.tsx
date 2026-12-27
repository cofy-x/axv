import { Button } from '@cofy-x/axv-nextstep';
import { formatDateTime } from '../../../shared/format/date';
import { githubChecksLabel, githubLink } from './vm-github-api';
import type {
  GitHubAssociation,
  GitHubCheckSet,
  GitHubGitState,
  GitHubObservation,
  GitHubPullRequest,
  GitHubResult,
} from './vm-github-api';

export function GitHubObjectLink({
  url,
  children,
}: {
  url?: string;
  children: React.ReactNode;
}) {
  const href = githubLink(url);
  return href ? (
    <a href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  ) : (
    <>{children}</>
  );
}

export function GitHubChecksCard({
  title,
  checks,
  repositoryId,
  sha,
}: {
  title: string;
  checks?: GitHubCheckSet;
  repositoryId: string;
  sha: string;
}) {
  const matched =
    !!checks && checks.repository.id === repositoryId && checks.sha === sha;
  return (
    <section className="vm-github-checks" aria-label={title}>
      <h4>{title}</h4>
      <p>{githubChecksLabel(checks, repositoryId, sha)}</p>
      {checks && (
        <p>
          <code>{checks.repository.nameWithOwner}</code> · SHA{' '}
          <code>{checks.sha}</code>
        </p>
      )}
      {matched && !!checks.checks.length && (
        <ul>
          {checks.checks.map((check, index) => (
            <li key={`${check.source}:${check.name}:${index}`}>
              <GitHubObjectLink url={check.url}>{check.name}</GitHubObjectLink>{' '}
              · {check.conclusion || check.status || 'Unknown'}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function VMGitHubStateCard({ git }: { git: GitHubGitState }) {
  return (
    <dl className="info-list vm-github-git" aria-label="Observed local Git">
      <dt>Local branch</dt>
      <dd>
        {!git.repository
          ? 'No Git repository at this project root'
          : git.detached
            ? 'Detached HEAD'
            : git.unborn
              ? `${git.branch || 'Unborn branch'} · no commit yet`
              : git.branch || 'Unknown'}
      </dd>
      <dt>Local HEAD</dt>
      <dd>
        <code>{git.headSha || 'No commit'}</code>
      </dd>
    </dl>
  );
}

export function VMGitHubAssociationCard({
  association,
  differentMachine,
  disabled,
  onClear,
}: {
  association?: GitHubAssociation;
  differentMachine: boolean;
  disabled: boolean;
  onClear: () => void;
}) {
  if (!association)
    return <p>No GitHub repository has been associated with this project.</p>;
  return (
    <section aria-label="Reviewed GitHub association">
      <h3>Associated repository</h3>
      <p>
        <GitHubObjectLink url={association.repository.url}>
          {association.repository.nameWithOwner}
        </GitHubObjectLink>
      </p>
      <p>
        Account: {association.account.login} · AXV profile · VM{' '}
        <code>{association.machineId}</code>
      </p>
      {differentMachine && (
        <p role="status">
          This association was reviewed on another VM. Review and associate the
          repository again for this VM.
        </p>
      )}
      <Button disabled={disabled} onClick={onClear}>
        Clear association
      </Button>
    </section>
  );
}

export function VMGitHubObservationCard({
  observation,
  localGit,
  observedStale,
  onOpenInGitHubReview,
  reviewDisabled,
}: {
  observation: GitHubObservation;
  localGit?: GitHubGitState;
  observedStale: boolean;
  onOpenInGitHubReview?: (pr: GitHubPullRequest) => void;
  reviewDisabled?: boolean;
}) {
  return (
    <section aria-label="GitHub observation">
      <h3>
        {observedStale ? 'Stale GitHub observation' : 'GitHub observation'}
      </h3>
      <p>
        Observed {formatDateTime(observation.observedAt)} ·{' '}
        {observation.repository.nameWithOwner}
      </p>
      <p>
        Checks describe only the repository and SHA shown. Merge checks describe
        a synthetic merge commit.
      </p>
      <GitHubChecksCard
        title="Local HEAD checks"
        checks={observation.localChecks}
        repositoryId={observation.repository.id}
        sha={localGit?.headSha || ''}
      />
      {!observation.pullRequestsComplete && (
        <p>Pull request results are incomplete.</p>
      )}
      {!observation.pullRequests.length && (
        <p>No associated pull requests observed for this commit or branch.</p>
      )}
      <ul className="vm-github-prs">
        {observation.pullRequests.map((pr) => {
          const localMatch =
            pr.headRepository.id === observation.repository.id &&
            pr.headSha === localGit?.headSha;
          const baseMatch = pr.baseRepository.id === observation.repository.id;
          return (
            <li key={pr.id}>
              <h4>
                <GitHubObjectLink url={pr.url}>
                  #{pr.number} {pr.title}
                </GitHubObjectLink>{' '}
                · {pr.state}
              </h4>
              <p>
                PR head: <code>{pr.headRepository.nameWithOwner}</code> ·{' '}
                {pr.headBranch} · <code>{pr.headSha}</code>
              </p>
              <p>
                {localMatch
                  ? 'PR head matches local HEAD.'
                  : 'PR head does not match local HEAD in the associated repository.'}
                {!baseMatch &&
                  ' PR base repository differs from the association.'}
              </p>
              {onOpenInGitHubReview && githubLink(pr.url) && (
                <div className="vm-github-actions">
                  <Button
                    disabled={reviewDisabled}
                    onClick={() => onOpenInGitHubReview(pr)}
                  >
                    Open in GitHub Review
                  </Button>
                </div>
              )}
              <GitHubChecksCard
                title={`PR #${pr.number} head checks`}
                checks={pr.headChecks}
                repositoryId={pr.headRepository.id}
                sha={pr.headSha}
              />
              {pr.mergeChecks && (
                <GitHubChecksCard
                  title={`PR #${pr.number} merge checks · separate SHA`}
                  checks={pr.mergeChecks}
                  repositoryId={pr.baseRepository.id}
                  sha={pr.mergeChecks.sha}
                />
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function VMGitHubReviewCard({ review }: { review: GitHubResult }) {
  return (
    <section className="vm-github-review" aria-label="Repository review">
      <p>
        Repository:{' '}
        <GitHubObjectLink url={review.observation.repository.url}>
          {review.observation.repository.nameWithOwner}
        </GitHubObjectLink>{' '}
        · ID <code>{review.observation.repository.id}</code>
      </p>
      <p>
        Account: {review.observation.account.login} · ID{' '}
        <code>{review.observation.account.id}</code>
      </p>
      <p>
        Guest AXV profile · VM <code>{review.binding.machineId}</code>.
        Associate to retain this exact repository and account.
      </p>
    </section>
  );
}

export function VMGitHubSetupGuide() {
  return (
    <details className="vm-github-setup">
      <summary>Set up guest GitHub access</summary>
      <p>
        Install the official GitHub CLI as <code>~/.local/bin/gh</code> in this
        VM. Authenticate explicitly in Guest Terminal using the dedicated guest
        root-disk profile:
      </p>
      <pre>{`umask 077
mkdir -p "$HOME/.config/axv/github"
chmod 700 "$HOME/.config/axv/github"
GH_CONFIG_DIR="$HOME/.config/axv/github" "$HOME/.local/bin/gh" auth login --hostname github.com --git-protocol https --web --insecure-storage
chmod 600 "$HOME/.config/axv/github/hosts.yml"`}</pre>
      <p>
        This profile must store its selected account’s token in the private{' '}
        <code>~/.config/axv/github/hosts.yml</code> file with mode{' '}
        <code>0600</code>. The login command stores that token as plaintext on
        this guest’s root disk. AXV requires this file credential and does not
        use the system credential store.
      </p>
      <p>
        The credential can have broader authority; this panel runs fixed reads
        only. AXV does not copy host credentials or fall back to the guest’s
        default GitHub profile. Select an account with access to the reviewed
        repository, then review the repository and account above.
      </p>
      <p>
        <GitHubObjectLink url="https://github.com/cli/cli#installation">
          Official GitHub CLI installation
        </GitHubObjectLink>
      </p>
    </details>
  );
}
