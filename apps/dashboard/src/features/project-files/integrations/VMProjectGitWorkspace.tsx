import { Button } from '@cofy-x/axv-nextstep';
import { formatDateTime } from '../../../shared/format/date';
import type {
  GitBranchInfo,
  GitDiffScope,
  GitDiffSnapshot,
  GitWorkspaceChange,
  GitWorkspaceSnapshot,
} from './vm-github-api';

function changeBadges(change: GitWorkspaceChange): string[] {
  const badges: string[] = [];
  if (change.conflicted) badges.push('Conflict');
  if (change.untracked) badges.push('Untracked');
  if (change.staged)
    badges.push(
      change.indexStatus === 'A'
        ? 'Staged (Added)'
        : change.indexStatus === 'D'
          ? 'Staged (Deleted)'
          : change.indexStatus === 'R'
            ? 'Staged (Renamed)'
            : 'Staged',
    );
  if (change.unstaged && !change.untracked)
    badges.push(
      change.worktreeStatus === 'D' ? 'Unstaged (Deleted)' : 'Modified',
    );
  return badges;
}

function diffScopesForChange(change: GitWorkspaceChange): GitDiffScope[] {
  if (change.untracked) return ['untracked'];
  const scopes: GitDiffScope[] = [];
  if (change.unstaged) scopes.push('unstaged');
  if (change.staged) scopes.push('staged');
  return scopes;
}

function diffScopeLabel(scope: GitDiffScope, multiple: boolean) {
  if (!multiple) return 'Diff';
  if (scope === 'staged') return 'Staged diff';
  if (scope === 'unstaged') return 'Unstaged diff';
  return 'Untracked diff';
}

function branchTrackingText(branch: GitBranchInfo) {
  if (!branch.upstream) return '';
  if (branch.gone) return `${branch.upstream} (gone)`;
  const parts: string[] = [];
  if (branch.ahead > 0) parts.push(`+${branch.ahead}`);
  if (branch.behind > 0) parts.push(`-${branch.behind}`);
  return parts.length
    ? `${branch.upstream} (${parts.join(' / ')})`
    : branch.upstream;
}

function diffLineClass(line: string) {
  if (line.startsWith('+++') || line.startsWith('---'))
    return 'vm-git-diff-line is-meta';
  if (line.startsWith('@@')) return 'vm-git-diff-line is-hunk';
  if (line.startsWith('+')) return 'vm-git-diff-line is-add';
  if (line.startsWith('-')) return 'vm-git-diff-line is-del';
  return 'vm-git-diff-line';
}

export function VMProjectGitWorkspace({
  workspace,
  stale,
  selectedChange,
  diff,
  diffLoading,
  diffError,
  disabled,
  onSelectDiff,
  onOpenFile,
}: {
  workspace: GitWorkspaceSnapshot;
  stale: boolean;
  selectedChange: { path: string; scope: GitDiffScope } | null;
  diff: GitDiffSnapshot | null;
  diffLoading: boolean;
  diffError: string;
  disabled: boolean;
  onSelectDiff: (path: string, scope: GitDiffScope) => void;
  onOpenFile?: (path: string) => void;
}) {
  if (!workspace.git.repository) {
    return (
      <section className="vm-git-workspace" aria-label="Git workspace">
        <h3>Git workspace</h3>
        <p>No Git repository at this project root.</p>
      </section>
    );
  }

  const stagedCount = workspace.changes.filter((c) => c.staged).length;
  const unstagedCount = workspace.changes.filter((c) => c.unstaged).length;
  const untrackedCount = workspace.changes.filter((c) => c.untracked).length;
  const diffLines = diff?.diff ? diff.diff.split('\n') : [];

  return (
    <div className="vm-git-workspace">
      <section aria-label="Working tree changes">
        <h3>{stale ? 'Stale working tree changes' : 'Working tree changes'}</h3>
        <p>
          Inspected {formatDateTime(workspace.observedAt)} ·{' '}
          {workspace.changes.length
            ? `${stagedCount} staged, ${unstagedCount} unstaged, ${untrackedCount} untracked`
            : 'Clean working tree'}
        </p>
        {workspace.changesTruncated && (
          <p role="status">
            Working tree list truncated at {workspace.changes.length} files.
          </p>
        )}
        {!!workspace.changes.length && (
          <ul className="vm-git-changes">
            {workspace.changes.map((change) => {
              const badges = changeBadges(change);
              const scopes = diffScopesForChange(change);
              const canOpen =
                !!onOpenFile &&
                change.worktreeStatus !== 'D' &&
                change.indexStatus !== 'D' &&
                !change.conflicted;
              return (
                <li key={change.path} className="vm-git-change-row">
                  <div className="vm-git-change-info">
                    <code>
                      {change.originalPath
                        ? `${change.originalPath} -> ${change.path}`
                        : change.path}
                    </code>
                    <span className="vm-git-badges">
                      {badges.map((badge) => (
                        <span key={badge} className="vm-git-badge">
                          {badge}
                        </span>
                      ))}
                    </span>
                  </div>
                  <div className="vm-git-change-actions">
                    {scopes.map((scope) => {
                      const activeDiff =
                        selectedChange?.path === change.path &&
                        selectedChange?.scope === scope;
                      return (
                        <Button
                          key={scope}
                          primary={activeDiff}
                          disabled={disabled || diffLoading}
                          onClick={() => onSelectDiff(change.path, scope)}
                        >
                          {diffScopeLabel(scope, scopes.length > 1)}
                        </Button>
                      );
                    })}
                    {canOpen && (
                      <Button
                        disabled={disabled}
                        onClick={() => onOpenFile(change.path)}
                      >
                        Open in Files
                      </Button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {selectedChange && (
        <section className="vm-git-diff-section" aria-label="File diff">
          <h4>
            Unified diff · <code>{selectedChange.path}</code> (
            {selectedChange.scope})
          </h4>
          {diffLoading && <p role="status">Loading diff…</p>}
          {diffError && (
            <p className="project-error" role="alert">
              {diffError}
            </p>
          )}
          {diff && !diffLoading && !diffError && (
            <>
              {diff.binary && (
                <p>Binary file differs; text diff unavailable.</p>
              )}
              {diff.truncated && (
                <p role="status">
                  Diff truncated to {diff.byteLength.toLocaleString()} bytes.
                </p>
              )}
              {!diff.binary && !diff.diff && (
                <p>No textual diff in this scope.</p>
              )}
              {!diff.binary && !!diff.diff && (
                <pre className="vm-git-diff">
                  {diffLines.map((line, index) => (
                    <span key={index} className={diffLineClass(line)}>
                      {line}
                      {'\n'}
                    </span>
                  ))}
                </pre>
              )}
            </>
          )}
        </section>
      )}

      <section aria-label="Branches and worktrees">
        <h3>Branches &amp; worktrees</h3>
        {workspace.branchesTruncated && (
          <p role="status">
            Branch list truncated at {workspace.branches.length} branches.
          </p>
        )}
        {workspace.branches.length ? (
          <ul className="vm-git-branches">
            {workspace.branches.map((branch) => {
              const tracking = branchTrackingText(branch);
              return (
                <li key={branch.name}>
                  {branch.current && (
                    <span className="vm-git-badge">Current</span>
                  )}{' '}
                  <code>{branch.name}</code>
                  {branch.headSha && (
                    <>
                      {' '}
                      · <code>{branch.headSha.slice(0, 12)}</code>
                    </>
                  )}
                  {tracking && <> · {tracking}</>}
                </li>
              );
            })}
          </ul>
        ) : (
          <p>No local branches recorded yet.</p>
        )}

        {workspace.worktreesTruncated && (
          <p role="status">
            Worktree list truncated at {workspace.worktrees.length} entries.
          </p>
        )}
        {!!workspace.worktrees.length && (
          <ul className="vm-git-worktrees">
            {workspace.worktrees.map((wt, index) => (
              <li key={`${wt.path}:${index}`}>
                {wt.current && <span className="vm-git-badge">Current</span>}{' '}
                <code>{wt.path}</code>
                {wt.branch ? (
                  <>
                    {' '}
                    · branch <code>{wt.branch}</code>
                  </>
                ) : wt.detached ? (
                  ' · Detached HEAD'
                ) : wt.bare ? (
                  ' · Bare'
                ) : null}
                {!wt.insideVolume && ' · Outside volume'}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
