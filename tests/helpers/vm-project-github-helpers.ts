import type { Page } from '@playwright/test';
import { expect, menuItem } from './helpers';
import type {
  GitDiffScope,
  GitHubAssociationState,
  GitHubObservation,
  GitHubRepository,
  GitWorkspaceSnapshot,
} from '../../apps/dashboard/src/features/project-files/integrations/vm-github-api';
import type { VMProjectBinding } from '../../apps/dashboard/src/shared/domains/projects/vm-api';

export const project = {
  id: 'github-project',
  hostId: 'github-host',
  kind: 'vm',
  name: 'GitHub repository',
  volumeId: 'github-volume',
  root: 'repo',
  rootIdentity: 'github-root',
  revision: 1,
  createdAt: '2026-11-06T00:00:00Z',
};
export const originalBinding: VMProjectBinding = {
  hostId: project.hostId,
  projectId: project.id,
  projectRevision: 1,
  volumeId: project.volumeId,
  volumeRevision: 2,
  machineId: 'github-machine',
  bootId: 'github-boot',
  instanceId: 'github-instance',
};
export const windowId = `project-files:vm:${project.hostId}:${project.id}`;

export const browser = (page: Page) =>
  page.locator(`[data-window-id="${windowId}"]`);

export const github = (page: Page) =>
  browser(page).getByRole('region', {
    name: 'Project GitHub view',
    exact: true,
  });

export const repository = (name = 'owner/repository'): GitHubRepository => ({
  id: `id:${name}`,
  nameWithOwner: name,
  url: `https://github.com/${name}`,
});

export const account = { id: 'account-id', login: 'reviewed-user' };
export const sha = '1111111111111111111111111111111111111111';

export function observation(repo = repository()): GitHubObservation {
  const check = {
    name: 'Unit tests',
    source: 'check-run',
    status: 'completed',
    conclusion: 'success',
    url: `${repo.url}/actions/runs/1`,
  };
  const checks = {
    repository: repo,
    sha,
    state: 'success',
    complete: true,
    checks: [check],
  };
  return {
    git: {
      repository: true,
      branch: 'feature/review',
      headSha: sha,
      detached: false,
      unborn: false,
      remotes: [{ name: 'origin', repository: repo.nameWithOwner }],
      remotesPartial: false,
    },
    account,
    repository: repo,
    localChecks: checks,
    pullRequests: [
      {
        id: 'pr-one',
        number: 12,
        title: 'Reviewed change',
        url: `${repo.url}/pull/12`,
        state: 'open',
        baseRepository: repo,
        headRepository: repo,
        headBranch: 'feature/review',
        headSha: sha,
        headChecks: checks,
        mergeChecks: {
          ...checks,
          sha: '2222222222222222222222222222222222222222',
        },
      },
      {
        id: 'pr-fork',
        number: 13,
        title: 'Fork candidate',
        url: `${repo.url}/pull/13`,
        state: 'open',
        baseRepository: repo,
        headRepository: repository('fork/repository'),
        headBranch: 'feature/review',
        headSha: '3333333333333333333333333333333333333333',
        headChecks: {
          ...checks,
          repository: repository('fork/repository'),
          sha: '3333333333333333333333333333333333333333',
        },
      },
    ],
    pullRequestsComplete: true,
    observedAt: '2026-11-06T01:00:00Z',
  };
}

export function workspaceSnapshot(repo = repository()): GitWorkspaceSnapshot {
  const obs = observation(repo);
  return {
    git: obs.git,
    changes: [
      {
        path: 'main.ts',
        indexStatus: '.',
        worktreeStatus: 'M',
        staged: false,
        unstaged: true,
        untracked: false,
        conflicted: false,
      },
      {
        path: 'src/staged.ts',
        indexStatus: 'A',
        worktreeStatus: '.',
        staged: true,
        unstaged: false,
        untracked: false,
        conflicted: false,
      },
      {
        path: 'notes.txt',
        indexStatus: '?',
        worktreeStatus: '?',
        staged: false,
        unstaged: false,
        untracked: true,
        conflicted: false,
      },
    ],
    changesTruncated: false,
    branches: [
      {
        name: 'feature/review',
        headSha: sha,
        upstream: 'origin/feature/review',
        ahead: 2,
        behind: 1,
        gone: false,
        current: true,
      },
      {
        name: 'main',
        headSha: '9999999999999999999999999999999999999999',
        ahead: 0,
        behind: 0,
        gone: false,
        current: false,
      },
    ],
    branchesTruncated: false,
    worktrees: [
      {
        path: 'repo',
        branch: 'feature/review',
        headSha: sha,
        detached: false,
        bare: false,
        current: true,
        insideVolume: true,
      },
      {
        path: 'repo-wt',
        branch: 'main',
        headSha: '9999999999999999999999999999999999999999',
        detached: false,
        bare: false,
        current: false,
        insideVolume: true,
      },
    ],
    worktreesTruncated: false,
    observedAt: '2026-11-06T01:05:00Z',
  };
}

export function deferredRequest() {
  let received!: () => void;
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    received = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { received, pending, gate, release };
}

export async function fixture(page: Page, associated = true) {
  let binding = { ...originalBinding };
  let state: GitHubAssociationState = {
    revision: associated ? 1 : 0,
    ...(associated
      ? {
          association: {
            repository: repository(),
            account,
            machineId: binding.machineId,
            profile: 'axv' as const,
            updatedAt: project.createdAt,
          },
        }
      : {}),
  };
  const requests: {
    action: string;
    binding: VMProjectBinding;
    revision: number;
    repository?: string;
    repositoryId?: string;
    accountId?: string;
  }[] = [];
  let taskRequests = 0;
  let bindingRequests = 0;
  let authentication = true;
  let failure = '';
  let next = observation();
  let delayed: ReturnType<typeof deferredRequest> | undefined;
  let delayedBinding: ReturnType<typeof deferredRequest> | undefined;
  let delayedAssociation: ReturnType<typeof deferredRequest> | undefined;
  await page.route('**/api/compute/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    const json = (value: unknown, status = 200) =>
      route.fulfill({ status, json: value });
    if (path === '/api/compute/info')
      return json({
        configured: true,
        hostId: project.hostId,
        providers: [],
        images: [],
      });
    if (path === '/api/compute/machines') return json({ machines: [] });
    if (path === '/api/compute/volumes') return json({ volumes: [] });
    if (path === '/api/compute/projects') return json({ projects: [project] });
    if (!path.startsWith(`/api/compute/projects/${project.id}/`))
      return route.continue();
    expect(route.request().headers()['x-axv-host-id']).toBe(project.hostId);
    if (path.endsWith('/binding')) {
      bindingRequests++;
      if (delayedBinding) {
        const wait = delayedBinding;
        delayedBinding = undefined;
        wait.received();
        await wait.gate;
      }
      return json({ project, binding });
    }
    if (path.endsWith('/files/list'))
      return json({
        project,
        binding,
        entries: [
          {
            name: 'main.ts',
            path: 'main.ts',
            kind: 'file',
            size: 10,
            modifiedAt: project.createdAt,
          },
        ],
      });
    if (path.endsWith('/files/read'))
      return json({
        project,
        binding,
        path: 'main.ts',
        content: 'Saved code\n',
        sha256: 'file-sha',
        size: 11,
        modifiedAt: project.createdAt,
      });
    if (path.includes('/tasks') || path.includes('/task-requests')) {
      taskRequests++;
      return json(
        {
          code: 'task_capacity',
          error: 'All retained task receipts are occupied.',
        },
        409,
      );
    }
    if (path.endsWith('/github')) {
      if (delayedAssociation) {
        const wait = delayedAssociation;
        delayedAssociation = undefined;
        wait.received();
        await wait.gate;
      }
      return json(structuredClone(state));
    }
    const action = path.split('/').at(-1)!;
    const input = route.request().postDataJSON();
    requests.push({ action, ...input });
    if (JSON.stringify(input.binding) !== JSON.stringify(binding))
      return json(
        {
          code: 'binding_changed',
          error: 'The original VM binding changed. Reconnect explicitly.',
        },
        409,
      );
    if (input.revision !== state.revision)
      return json(
        {
          code: 'github_association_changed',
          error: 'The GitHub association changed.',
        },
        409,
      );
    if (
      (action === 'review' || action === 'associate' || action === 'refresh') &&
      !authentication
    )
      return json(
        {
          code: 'github_authentication_required',
          error: 'Authenticate the dedicated guest AXV GitHub profile.',
        },
        401,
      );
    if (action === 'associate') {
      expect(input.repositoryId).toBe(repository(input.repository).id);
      expect(input.accountId).toBe(account.id);
      state = {
        revision: state.revision + 1,
        association: {
          repository: repository(input.repository),
          account,
          machineId: binding.machineId,
          profile: 'axv',
          updatedAt: project.createdAt,
        },
      };
      next = observation(state.association!.repository);
      return json(state);
    }
    if (action === 'clear') {
      state = { revision: state.revision + 1 };
      return json(state);
    }
    if (action === 'refresh') {
      expect(Object.keys(input).sort()).toEqual(['binding', 'revision']);
      if (failure)
        return json({ code: 'github_rate_limited', error: failure }, 429);
    }
    if (action === 'workspace') {
      expect(Object.keys(input).sort()).toEqual(['binding', 'revision']);
      return json({
        binding: { ...binding },
        revision: state.revision,
        workspace: workspaceSnapshot(),
      });
    }
    if (action === 'diff') {
      const targetPath = String(input.path || '');
      const scope = (input.diffScope || 'unstaged') as GitDiffScope;
      const diffBody =
        scope === 'untracked'
          ? '--- /dev/null\n+++ b/notes.txt\n@@ -0,0 +1,1 @@\n+draft note\n'
          : `--- a/${targetPath}\n+++ b/${targetPath}\n@@ -1,1 +1,2 @@\n+updated in VM (${scope})\n`;
      return json({
        binding: { ...binding },
        revision: state.revision,
        diff: {
          path: targetPath,
          scope,
          headSha: sha,
          diff: diffBody,
          binary: false,
          truncated: false,
          byteLength: diffBody.length,
          observedAt: '2026-11-06T01:06:00Z',
        },
      });
    }
    const result = {
      binding: { ...binding },
      revision: state.revision,
      observation:
        action === 'review'
          ? observation(repository(input.repository))
          : structuredClone(next),
    };
    if (action === 'refresh' && delayed) {
      const wait = delayed;
      delayed = undefined;
      wait.received();
      await wait.gate;
    }
    return json(result);
  });
  return {
    requests,
    get tasks() {
      return taskRequests;
    },
    get bindings() {
      return bindingRequests;
    },
    setAuthentication(value: boolean) {
      authentication = value;
    },
    setFailure(value: string) {
      failure = value;
    },
    setObservation(value: GitHubObservation) {
      next = value;
    },
    replaceVM() {
      binding = {
        ...originalBinding,
        machineId: 'replacement-vm',
        bootId: 'replacement-boot',
        instanceId: 'replacement-instance',
        volumeRevision: 3,
      };
    },
    delayBinding() {
      delayedBinding = deferredRequest();
      return delayedBinding;
    },
    delayAssociation() {
      delayedAssociation = deferredRequest();
      return delayedAssociation;
    },
    delayRefresh() {
      delayed = deferredRequest();
      return delayed;
    },
  };
}

export async function open(page: Page) {
  await page
    .getByRole('button', { name: 'Workspace menu', exact: true })
    .click();
  await menuItem(page, 'Applications').click();
  await menuItem(page, 'Project Files').click();
  const launcher = page.locator('[data-window-id="project-files:projects"]');
  await launcher.getByRole('tab', { name: 'VM', exact: true }).click();
  await launcher.getByRole('button', { name: /^GitHub repository ·/ }).click();
  await browser(page).getByRole('tab', { name: 'GitHub', exact: true }).click();
  await expect(
    github(page).getByRole('button', {
      name: 'Read Git metadata',
      exact: true,
    }),
  ).toBeEnabled();
}

export async function associate(page: Page, name = 'owner/repository') {
  await github(page)
    .getByRole('textbox', { name: 'GitHub repository', exact: true })
    .fill(name);
  await github(page)
    .getByRole('button', { name: 'Review repository and account', exact: true })
    .click();
  await expect(
    github(page).getByRole('region', {
      name: 'Repository review',
      exact: true,
    }),
  ).toContainText('reviewed-user');
  await github(page)
    .getByRole('button', { name: 'Associate reviewed repository', exact: true })
    .click();
  await expect(
    github(page)
      .getByRole('status')
      .filter({ hasText: 'Repository associated.' }),
  ).toBeVisible();
}
