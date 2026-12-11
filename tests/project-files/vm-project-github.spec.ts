import {
  actionMenu,
  activate,
  expect,
  persistedLayout,
  test,
} from '../helpers/helpers';
import {
  codeEditor,
  editVMFile,
  expectEditorText,
  replaceEditorText,
} from '../helpers/code-editor-helpers';
import {
  associate,
  browser,
  fixture,
  github,
  observation,
  open,
  originalBinding,
  project,
  sha,
  windowId,
} from '../helpers/vm-project-github-helpers';

test('GitHub requires explicit reviewed association and distinguishes local, PR and merge checks', async ({
  page,
  request,
}) => {
  const state = await fixture(page, false);
  await open(page);
  expect(state.requests).toHaveLength(0);
  await expect(
    github(page).getByRole('button', { name: 'Refresh GitHub', exact: true }),
  ).toBeDisabled();
  await github(page)
    .getByRole('button', { name: 'Read Git metadata', exact: true })
    .click();
  await github(page)
    .getByRole('button', { name: 'origin · owner/repository', exact: true })
    .click();
  await associate(page);
  expect(
    state.requests.filter((item) => item.action === 'refresh'),
  ).toHaveLength(0);
  await github(page)
    .getByRole('button', { name: 'Refresh GitHub', exact: true })
    .click();
  await expect(
    github(page).getByRole('link', {
      name: '#12 Reviewed change',
      exact: true,
    }),
  ).toHaveAttribute('href', 'https://github.com/owner/repository/pull/12');
  await expect(
    github(page).getByRole('link', { name: '#13 Fork candidate', exact: true }),
  ).toBeVisible();
  await expect(
    github(page).getByRole('region', {
      name: 'Local HEAD checks',
      exact: true,
    }),
  ).toContainText(sha);
  await expect(
    github(page).getByRole('region', {
      name: 'PR #12 merge checks · separate SHA',
      exact: true,
    }),
  ).toContainText('2222222222222222222222222222222222222222');
  await expect(github(page)).toContainText('PR head does not match local HEAD');
  expect(state.tasks).toBe(0);
  await expect
    .poll(
      async () =>
        (await persistedLayout(page, request))?.windows.find(
          (item: { id: string }) => item.id === windowId,
        )?.viewState.projectSection,
    )
    .toBe('github');
  await page.reload();
  await expect(
    github(page).getByRole('region', {
      name: 'Reviewed GitHub association',
      exact: true,
    }),
  ).toContainText('owner/repository');
  await expect(
    github(page).getByRole('region', {
      name: 'GitHub observation',
      exact: true,
    }),
  ).toHaveCount(0);
  expect(
    state.requests.filter((item) => item.action === 'refresh'),
  ).toHaveLength(1);
});

test('GitHub surfaces dedicated-profile authentication and retains stale results on rate limits', async ({
  page,
}) => {
  const state = await fixture(page, false);
  state.setAuthentication(false);
  await open(page);
  await github(page)
    .getByRole('textbox', { name: 'GitHub repository', exact: true })
    .fill('owner/repository');
  await github(page)
    .getByRole('button', { name: 'Review repository and account', exact: true })
    .click();
  await expect(github(page).getByRole('alert')).toContainText(
    'dedicated guest AXV GitHub profile',
  );
  await github(page)
    .getByText('Set up guest GitHub access', { exact: true })
    .click();
  await expect(github(page)).toContainText(
    'GH_CONFIG_DIR="$HOME/.config/axv/github"',
  );
  await expect(github(page)).toContainText('--insecure-storage');
  await expect(github(page)).toContainText('stores that token as plaintext');
  state.setAuthentication(true);
  await associate(page);
  await github(page)
    .getByRole('button', { name: 'Refresh GitHub', exact: true })
    .click();
  await expect(
    github(page).getByRole('link', {
      name: '#12 Reviewed change',
      exact: true,
    }),
  ).toBeVisible();
  state.setFailure('GitHub API rate limit reached. Try again after the reset.');
  await github(page)
    .getByRole('button', { name: 'Refresh GitHub', exact: true })
    .click();
  await expect(github(page).getByRole('alert')).toContainText('rate limit');
  await expect(
    github(page).getByRole('heading', {
      name: 'Stale GitHub observation',
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    github(page).getByRole('link', {
      name: '#12 Reviewed change',
      exact: true,
    }),
  ).toBeVisible();
  expect(state.tasks).toBe(0);
});

test('a restored GitHub tab reloads its association when binding arrives during the settings read', async ({
  page,
  request,
}) => {
  const state = await fixture(page);
  await open(page);
  await expect
    .poll(
      async () =>
        (await persistedLayout(page, request))?.windows.find(
          (item: { id: string }) => item.id === windowId,
        )?.viewState.projectSection,
    )
    .toBe('github');
  const binding = state.delayBinding();
  const association = state.delayAssociation();
  try {
    await page.reload();
    await Promise.all([binding.pending, association.pending]);
    binding.release();
    await expect(browser(page).locator('.project-location')).toContainText(
      originalBinding.machineId,
    );
    association.release();
    await expect(
      github(page).getByRole('region', {
        name: 'Reviewed GitHub association',
        exact: true,
      }),
    ).toContainText('owner/repository');
    await expect(
      github(page).getByRole('button', {
        name: 'Read Git metadata',
        exact: true,
      }),
    ).toBeEnabled();
    await expect(
      github(page).getByRole('button', {
        name: 'Refresh GitHub',
        exact: true,
      }),
    ).toBeEnabled();
    expect(state.requests).toHaveLength(0);
    expect(state.tasks).toBe(0);
  } finally {
    binding.release();
    association.release();
  }
});

test('a delayed GitHub response cannot replace a newly reviewed repository', async ({
  page,
}) => {
  const state = await fixture(page);
  await open(page);
  const delayed = state.delayRefresh();
  await github(page)
    .getByRole('button', { name: 'Refresh GitHub', exact: true })
    .click();
  await delayed.pending;
  await browser(page).getByRole('tab', { name: 'Files', exact: true }).click();
  await expect(
    browser(page).getByRole('button', { name: 'GitHub Status', exact: true }),
  ).toHaveCount(0);
  await browser(page).getByRole('tab', { name: 'GitHub', exact: true }).click();
  await expect(
    github(page).getByRole('button', {
      name: 'Read Git metadata',
      exact: true,
    }),
  ).toBeEnabled();
  await associate(page, 'other/repository');
  delayed.release();
  await expect(
    github(page).getByRole('region', {
      name: 'Reviewed GitHub association',
      exact: true,
    }),
  ).toContainText('other/repository');
  await expect(
    github(page).getByRole('region', {
      name: 'GitHub observation',
      exact: true,
    }),
  ).toHaveCount(0);
  await github(page)
    .getByRole('button', { name: 'Refresh GitHub', exact: true })
    .click();
  await expect(
    github(page).getByRole('region', {
      name: 'GitHub observation',
      exact: true,
    }),
  ).toContainText('other/repository');
  expect(state.tasks).toBe(0);
});

test('replacement VM requires explicit reconnect and association review', async ({
  page,
}) => {
  const state = await fixture(page);
  await open(page);
  state.replaceVM();
  await github(page)
    .getByRole('button', { name: 'Refresh GitHub', exact: true })
    .click();
  await expect(github(page).getByRole('alert')).toContainText(
    'original VM binding changed',
  );
  expect(state.bindings).toBe(1);
  await browser(page).getByRole('tab', { name: 'Files', exact: true }).click();
  await actionMenu(page, browser(page), 'More VM project actions', 'Reconnect');
  await expect.poll(() => state.bindings).toBe(2);
  await browser(page).getByRole('tab', { name: 'GitHub', exact: true }).click();
  await expect(github(page)).toContainText('reviewed on another VM');
  await expect(
    github(page).getByRole('button', { name: 'Refresh GitHub', exact: true }),
  ).toBeDisabled();
  await associate(page);
  await github(page)
    .getByRole('button', { name: 'Refresh GitHub', exact: true })
    .click();
  await expect(
    github(page).getByRole('region', {
      name: 'GitHub observation',
      exact: true,
    }),
  ).toBeVisible();
  expect(state.requests.at(-1)?.binding.machineId).toBe('replacement-vm');
});

test('GitHub stays bounded on narrow screens and preserves mounted dirty code', async ({
  page,
  isMobile,
}, testInfo) => {
  const state = await fixture(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page);
  await browser(page).getByRole('tab', { name: 'Files', exact: true }).click();
  await browser(page)
    .getByRole('button', { name: 'main.ts', exact: true })
    .click();
  const editor = await editVMFile(browser(page));
  await replaceEditorText(editor, 'Unsaved code remains here\n');
  const associationReload = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname ===
        `/api/compute/projects/${project.id}/github` &&
      response.request().method() === 'GET' &&
      response.ok(),
  );
  await browser(page).getByRole('tab', { name: 'GitHub', exact: true }).click();
  await associationReload;
  await expect(codeEditor(browser(page))).not.toBeEditable();
  const value = observation();
  value.git.detached = true;
  value.git.branch = '';
  value.localChecks = { ...value.localChecks!, sha: 'obsolete-sha' };
  state.setObservation(value);
  const refreshButton = github(page).getByRole('button', {
    name: 'Refresh GitHub',
    exact: true,
  });
  await expect(refreshButton).toBeEnabled();
  if (isMobile) await refreshButton.tap();
  else {
    await refreshButton.focus();
    await expect(refreshButton).toBeFocused();
    await refreshButton.press('Enter');
  }
  await expect(github(page)).toContainText('Detached HEAD');
  await expect(
    github(page).getByRole('region', {
      name: 'Local HEAD checks',
      exact: true,
    }),
  ).toContainText('Unmatched repository or commit');
  expect(
    await github(page).evaluate(
      (element) => element.scrollWidth <= element.clientWidth + 1,
    ),
  ).toBe(true);
  const screenshot = testInfo.outputPath('vm-project-github-narrow.png');
  await browser(page).screenshot({ path: screenshot });
  await testInfo.attach('Narrow GitHub panel', {
    path: screenshot,
    contentType: 'image/png',
  });
  await browser(page).getByRole('tab', { name: 'Files', exact: true }).click();
  await expectEditorText(editor, 'Unsaved code remains here\n');
  await expect(editor).toBeEditable();
  expect(state.tasks).toBe(0);
});

test('advancing PR heads and unborn branches never inherit another commit’s completed checks', async ({
  page,
}) => {
  const state = await fixture(page);
  await open(page);
  await github(page)
    .getByRole('button', { name: 'Refresh GitHub', exact: true })
    .click();
  await expect(github(page)).toContainText('PR head matches local HEAD.');
  const advanced = observation();
  advanced.pullRequests[0].headSha = '4444444444444444444444444444444444444444';
  advanced.localChecks = { ...advanced.localChecks!, complete: false };
  state.setObservation(advanced);
  await github(page)
    .getByRole('button', { name: 'Refresh GitHub', exact: true })
    .click();
  await expect(
    github(page).getByRole('region', {
      name: 'PR #12 head checks',
      exact: true,
    }),
  ).toContainText('Unmatched repository or commit');
  await expect(
    github(page).getByRole('region', {
      name: 'Local HEAD checks',
      exact: true,
    }),
  ).toContainText('Incomplete checks');
  await expect(
    github(page).getByText('PR head matches local HEAD.', { exact: true }),
  ).toHaveCount(0);
  const unborn = observation();
  unborn.git.unborn = true;
  delete unborn.git.headSha;
  unborn.localChecks = undefined;
  unborn.pullRequests = [];
  state.setObservation(unborn);
  await github(page)
    .getByRole('button', { name: 'Refresh GitHub', exact: true })
    .click();
  await expect(github(page)).toContainText('no commit yet');
  await expect(
    github(page).getByRole('region', {
      name: 'Local HEAD checks',
      exact: true,
    }),
  ).toContainText('No checks observed');
  await expect(
    github(page).getByText('Checks completed', { exact: true }),
  ).toHaveCount(0);
  expect(state.tasks).toBe(0);
});

test('inspects Git working-tree changes, unified diffs, branches, worktrees, and jumps to VM file editor', async ({
  page,
}) => {
  const state = await fixture(page);
  await open(page);

  await github(page)
    .getByRole('button', { name: 'Inspect Git workspace', exact: true })
    .click();

  const changesRegion = github(page).getByRole('region', {
    name: 'Working tree changes',
    exact: true,
  });
  await expect(changesRegion).toContainText(
    '1 staged, 1 unstaged, 1 untracked',
  );
  await expect(changesRegion).toContainText('main.ts');
  await expect(changesRegion).toContainText('src/staged.ts');
  await expect(changesRegion).toContainText('notes.txt');

  const branchesRegion = github(page).getByRole('region', {
    name: 'Branches and worktrees',
    exact: true,
  });
  await expect(branchesRegion).toContainText('feature/review');
  await expect(branchesRegion).toContainText('origin/feature/review (+2 / -1)');
  await expect(branchesRegion).toContainText('repo-wt');

  // View unstaged diff for main.ts
  await changesRegion
    .locator('li', { hasText: 'main.ts' })
    .getByRole('button', { name: 'Diff', exact: true })
    .click();
  const diffRegion = github(page).getByRole('region', {
    name: 'File diff',
    exact: true,
  });
  await expect(diffRegion).toContainText('main.ts (unstaged)');
  await expect(diffRegion).toContainText('+updated in VM (unstaged)');

  // View untracked diff for notes.txt
  await changesRegion
    .locator('li', { hasText: 'notes.txt' })
    .getByRole('button', { name: 'Diff', exact: true })
    .click();
  await expect(diffRegion).toContainText('notes.txt (untracked)');
  await expect(diffRegion).toContainText('+draft note');

  // Open changed tracked file directly in Files editor tab
  await changesRegion
    .locator('li', { hasText: 'main.ts' })
    .getByRole('button', { name: 'Open in Files', exact: true })
    .click();
  await expect(
    browser(page).getByRole('tab', { name: 'Files', exact: true }),
  ).toHaveAttribute('aria-selected', 'true');
  await expectEditorText(codeEditor(browser(page)), 'Saved code\n');
  expect(state.tasks).toBe(0);
});

test('links observed VM PRs into GitHub Review by pre-filling intake or opening existing review', async ({
  page,
}, info) => {
  const touch = info.project.use.hasTouch === true;
  await fixture(page);
  let reviewedJobs: unknown[] = [];
  await page.route('**/api/github-review**', async (route) => {
    const reqUrl = new URL(route.request().url());
    const pathname = reqUrl.pathname;
    if (pathname === '/api/github-review') {
      return route.fulfill({
        json: {
          github: { connected: true, account: 'reviewed-user' },
          codex: { connected: true },
          config: {
            revision: 1,
            enabled: true,
            intervalMinutes: 10,
            dailyLimit: 20,
            watchOnly: false,
            repositories: ['owner/repository'],
            policies: {},
            vmTargets: [],
          },
          discovery: { running: false, nextRunAt: '', error: '' },
          budget: { used: 0, limit: 20, resetsAt: '' },
          jobs: reviewedJobs,
          hasJobs: reviewedJobs.length > 0,
        },
      });
    }
    if (pathname === '/api/github-review/inbox') {
      return route.fulfill({
        json: {
          account: 'reviewed-user',
          jobs: reviewedJobs,
          hasMore: false,
          nextCursor: '',
        },
      });
    }
    if (pathname === '/api/github-review/job') {
      return route.fulfill({
        json: {
          account: 'reviewed-user',
          job: reviewedJobs[0],
        },
      });
    }
    return route.continue();
  });

  await open(page);
  await github(page)
    .getByRole('button', { name: 'Refresh GitHub', exact: true })
    .click();

  // Case 1: PR #12 is not yet in GitHub Review -> pre-fills intake form without auto-submitting
  const firstPR = github(page).locator('.vm-github-prs > li', {
    hasText: '#12 Reviewed change',
  });
  await firstPR
    .getByRole('button', { name: 'Open in GitHub Review', exact: true })
    .click();

  const reviewWindow = page.locator('[data-window-id="github-review:main"]');
  await expect(reviewWindow).toBeVisible();
  await expect(reviewWindow.getByLabel('GitHub pull request URL')).toHaveValue(
    'https://github.com/owner/repository/pull/12',
  );

  // Case 2: PR #13 already has a review job -> jumps directly to PR detail
  reviewedJobs = [
    {
      id: 'owner/repository#13',
      repository: 'owner/repository',
      number: 13,
      title: 'Fork candidate',
      url: 'https://github.com/owner/repository/pull/13',
      baseSha: '0000000000000000000000000000000000000000',
      headSha: '3333333333333333333333333333333333333333',
      status: 'reviewed',
      verdict: 'clean',
      summary: 'Existing automated review summary.',
      updatedAt: '2026-11-06T01:00:00Z',
    },
  ];
  await activate(page, browser(page), touch);
  const secondPR = github(page).locator('.vm-github-prs > li', {
    hasText: '#13 Fork candidate',
  });
  await secondPR
    .getByRole('button', { name: 'Open in GitHub Review', exact: true })
    .click();

  await expect(reviewWindow).toContainText('owner/repository #13');
  await expect(reviewWindow).toContainText('Fork candidate');
  await expect(reviewWindow).toContainText(
    '3333333333333333333333333333333333333333',
  );
});
