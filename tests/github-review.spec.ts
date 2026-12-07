import type {
  CandidateCommentDraft,
  ReviewConfig,
  ReviewRetry,
  ReviewSnapshot,
} from '../apps/dashboard/src/features/github-review/api';
import { expect, menuItem, test } from './helpers';
import {
  answerReviewRead,
  backToRepositories,
  configureRepository,
  openPolicySection,
  openRepositorySettings,
  showEvidence,
  showStageDetails,
} from './github-review-fixtures';

test('enables automatic candidate verification only for a repository with an approved scenario', async ({
  page,
}) => {
  const firstRepository = 'example/service';
  const approvedRepository = 'example/toolkit';
  const scenario = {
    id: 'approved-scenario',
    name: 'Preserve a stopped operation result',
    path: 'worker.go',
    title: 'Swallows the original operation error',
    side: 'head' as const,
    sourceComparisonId: 'source-comparison',
  };
  const snapshot: ReviewSnapshot = {
    config: {
      repositories: [firstRepository, approvedRepository],
      publishRepositories: [],
      repositoryPolicies: {
        [approvedRepository]: {
          rules: '',
          testCommand: [],
          comparisonScenarios: [scenario],
        },
      },
      intervalMinutes: 10,
      dailyLimit: 10,
      enabled: false,
      revision: 1,
    },
    github: { available: true, connected: true, account: 'fixture-reviewer' },
    codex: { available: true, connected: true },
    comparisonReady: true,
    budget: { used: 0, resetsAt: '2026-11-22T00:00:00Z' },
    jobs: [],
  };
  let saves = 0;
  await page.route('**/api/github-review**', async (route) => {
    if (await answerReviewRead(route, snapshot)) return;
    const request = route.request();
    if (request.method() === 'PUT') {
      expect(new URL(request.url()).pathname).toBe('/api/github-review/config');
      const config = request.postDataJSON() as ReviewConfig;
      expect(config.revision).toBe(snapshot.config.revision);
      const editedPolicy = config.repositoryPolicies?.[approvedRepository];
      expect(editedPolicy).toEqual({
        rules: '',
        testCommand: [],
        ...(saves === 0 ? { autoCandidateValidation: true } : {}),
      });
      snapshot.config = {
        ...config,
        revision: config.revision + 1,
        repositoryPolicies: {
          ...config.repositoryPolicies,
          [approvedRepository]: {
            ...editedPolicy!,
            comparisonScenarios: [scenario],
          },
        },
      };
      saves++;
    } else {
      expect(request.method()).toBe('GET');
    }
    await route.fulfill({ json: snapshot });
  });

  await page
    .getByRole('button', { name: 'Workspace menu', exact: true })
    .click();
  await menuItem(page, 'Applications').click();
  await page
    .getByRole('menu', { name: 'Applications', exact: true })
    .getByRole('menuitem', { name: 'GitHub Review', exact: true })
    .click();
  const panel = page.locator('[data-app-id="github-review"]');
  await panel.getByRole('tab', { name: 'Settings', exact: true }).click();
  await openRepositorySettings(panel, firstRepository);
  const enabled = panel.getByRole('checkbox', {
    name: 'Enable automatic candidate verification',
    exact: true,
  });
  const approved = panel.getByRole('list', {
    name: 'Approved comparison scenarios',
  });
  const save = panel.getByRole('button', {
    name: 'Save settings',
    exact: true,
  });

  await openPolicySection(panel, 'Automatic candidate verification');
  await expect(enabled).toBeDisabled();
  await expect(approved).toHaveCount(0);
  await openRepositorySettings(panel, approvedRepository);
  await openPolicySection(panel, 'Automatic candidate verification');
  await expect(approved).toContainText(scenario.name);
  await expect(approved).toContainText(scenario.path);
  await expect(enabled).not.toBeChecked();
  await enabled.check();
  await save.click();
  await expect(panel.getByRole('status')).toHaveText('Settings saved');
  await expect(enabled).toBeChecked();
  await expect(approved).toContainText(scenario.title);
  await panel.getByRole('tab', { name: 'Pull requests', exact: true }).click();
  const automation = panel.getByRole('region', {
    name: 'Automation status',
    exact: true,
  });
  const automationSummary = panel.locator('.review-automation-summary');
  await expect(automationSummary).toContainText('reviews today');
  await expect(automation).toHaveCount(0);
  await automationSummary.click();
  await expect(automation).toContainText('PR discovery');
  await expect(automation).toContainText('Paused in Settings');
  await expect(automation).toContainText('Candidate verification');
  await expect(automation).toContainText('Enabled for 1 repository');
  snapshot.config.enabled = true;
  snapshot.discovery = {
    scanning: false,
    nextScanAt: new Date(Date.now() + 600_000).toISOString(),
    lastSuccessAt: new Date().toISOString(),
  };
  await panel.getByRole('button', { name: 'Refresh review status' }).click();
  await expect(automation).toContainText('Next scan');
  await expect(automation).toContainText('Last successful scan');
  snapshot.discovery.error = 'GitHub did not answer.';
  await panel.getByRole('button', { name: 'Refresh review status' }).click();
  await expect(automationSummary).toContainText('Scan failed');
  await expect(automation.getByText(snapshot.discovery.error)).toBeVisible();
  await expect(automation).toContainText('Last successful scan');
  delete snapshot.discovery.error;
  snapshot.config.enabled = false;
  await panel.getByRole('button', { name: 'Refresh review status' }).click();
  await expect(automation).toContainText('Paused in Settings');
  await panel.getByRole('tab', { name: 'Settings', exact: true }).click();
  await expect(backToRepositories(panel)).toBeVisible();
  await expect(approved).toContainText(scenario.name);

  await enabled.uncheck();
  await save.click();
  await expect(panel.getByRole('status')).toHaveText('Settings saved');
  await expect(enabled).not.toBeChecked();
  await expect(approved).toContainText(scenario.name);
  expect(saves).toBe(2);
});

test('switches candidates and saves a local draft at its reviewed line', async ({
  page,
}) => {
  const repository = 'example/worker';
  const headSha = 'a'.repeat(40);
  const baseSha = 'b'.repeat(40);
  const updatedAt = '2026-11-19T03:00:00Z';
  const first = 'Do not swallow canceled operations';
  const second = 'Return the original read error';
  const markdown =
    '**Reproduction**\n\n```text\nexpected: error\nobserved: success\n```';
  const snapshot: ReviewSnapshot = {
    config: {
      repositories: [repository],
      publishRepositories: [],
      intervalMinutes: 5,
      dailyLimit: 10,
      enabled: false,
      revision: 1,
    },
    github: { available: true, connected: true, account: 'fixture-reviewer' },
    codex: { available: true, connected: true },
    budget: { used: 1, resetsAt: updatedAt },
    jobs: [
      {
        repository,
        number: 5,
        headSha,
        baseSha,
        status: 'analyzed',
        title: 'Release the canceled worker',
        source: 'repository',
        updatedAt,
        findings: [first, second].map((title, index) => ({
          title,
          path: 'worker.go',
          line: index + 20,
          severity: 'medium',
          body: 'A caller relies on the original result.',
        })),
        candidates: ['first', 'second'].map((id, index) => ({
          id,
          trackId: id,
          status: 'confirmed',
          note: 'Reproduced in the VM.',
          index,
          revision: 2,
        })),
      },
    ],
  };
  const job = snapshot.jobs[0];
  const candidate = job.candidates![1];
  let writes = 0;
  const reviewedWrites: boolean[] = [];
  await page.route('**/api/github-review**', async (route) => {
    if (await answerReviewRead(route, snapshot)) return;
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/api/github-review/candidate-draft-reviewed') {
      expect(request.method()).toBe('POST');
      const { reviewed, ...anchor } = request.postDataJSON();
      expect(anchor).toEqual({
        repository,
        baseSha,
        headSha,
        account: 'fixture-reviewer',
        number: 5,
        candidateId: 'second',
        revision: candidate.commentDraft!.revision,
      });
      reviewedWrites.push(reviewed);
      candidate.commentDraft!.reviewedAt = reviewed ? updatedAt : undefined;
      return route.fulfill({ json: snapshot });
    }
    if (request.method() === 'POST') {
      expect(path).toBe('/api/github-review/candidate-draft');
      expect(request.postDataJSON()).toEqual({
        repository,
        baseSha,
        headSha,
        account: 'fixture-reviewer',
        number: 5,
        candidateId: 'second',
        revision: 0,
        body: markdown,
      });
      writes++;
      candidate.commentDraft = {
        body: markdown,
        revision: 1,
        baseSha,
        headSha,
        anchorSha: headSha,
        path: 'worker.go',
        line: 21,
        side: 'head',
        stale: false,
        updatedAt,
      } satisfies CandidateCommentDraft;
    } else {
      expect(request.method()).toBe('GET');
    }
    await route.fulfill({ json: snapshot });
  });
  await page
    .getByRole('button', { name: 'Workspace menu', exact: true })
    .click();
  await menuItem(page, 'Applications').click();
  await page
    .getByRole('menu', { name: 'Applications', exact: true })
    .getByRole('menuitem', { name: 'GitHub Review', exact: true })
    .click();
  const panel = page.locator('[data-app-id="github-review"]');
  await panel.getByRole('button', { name: 'History', exact: true }).click();
  await panel
    .getByRole('button', { name: 'Open example/worker #5 at aaaaaaaaaaaa' })
    .click();
  const choices = panel.getByRole('list', { name: 'Choose a candidate' });
  const firstChoice = choices.getByRole('button', { name: new RegExp(first) });
  const secondChoice = choices.getByRole('button', {
    name: new RegExp(second),
  });
  const draft = panel.locator('details.github-review-draft');
  await expect(panel.getByRole('heading', { name: first })).toBeVisible();
  await secondChoice.click();
  await expect(panel.getByRole('heading', { name: second })).toBeVisible();
  await expect(panel.getByRole('heading', { name: first })).toHaveCount(0);
  await draft.locator(':scope > summary').click();
  await draft.getByRole('button', { name: 'Create draft' }).click();
  const input = draft.getByRole('textbox', { name: 'Comment Markdown' });
  await expect(input).toBeFocused();
  await input.fill(markdown);
  await firstChoice.click();
  await secondChoice.click();
  await expect(input).toHaveValue(markdown);
  await draft.getByRole('button', { name: 'Save local draft' }).click();
  const summary = draft.getByText('Local comment draft', { exact: true });
  await expect(draft.locator(':scope > summary')).toContainText(
    'Ready to review',
  );
  await summary.click();
  await expect(draft.locator('.github-review-draft-anchor')).toContainText(
    'worker.go:21',
  );
  await expect(draft.locator('.markdown-preview strong')).toHaveText(
    'Reproduction',
  );
  await expect(draft.locator('.markdown-preview pre')).toContainText(
    'observed: success',
  );
  await expect(
    draft.getByRole('button', { name: 'Markdown source' }),
  ).toBeHidden();
  await draft.getByText('Markdown tools', { exact: true }).click();
  await draft.getByRole('button', { name: 'Markdown source' }).click();
  await expect(draft.getByLabel('Markdown source', { exact: true })).toHaveText(
    markdown,
  );
  await draft.getByRole('button', { name: 'Edit draft', exact: true }).click();
  await input.fill('My unsaved revision');
  candidate.commentDraft = {
    ...candidate.commentDraft!,
    body: 'A separate window changed the draft.',
    revision: 2,
  };
  await panel.getByRole('button', { name: 'Refresh review status' }).click();
  await expect(draft.getByRole('alert')).toContainText(
    'The saved draft changed',
  );
  await expect(input).toHaveValue('My unsaved revision');
  await expect(
    draft.getByRole('button', { name: 'Save local draft' }),
  ).toBeDisabled();
  await draft.getByRole('button', { name: 'Keep my edits' }).click();
  await expect(
    draft.getByRole('button', { name: 'Save local draft' }),
  ).toBeEnabled();
  await draft.getByRole('button', { name: 'Cancel draft edit' }).click();
  await expect(draft.locator(':scope > summary')).toBeFocused();
  await summary.click();
  await draft
    .getByRole('button', { name: 'Mark reviewed', exact: true })
    .click();
  await expect(
    draft.getByRole('button', { name: 'Mark as unread', exact: true }),
  ).toBeVisible();
  await panel
    .getByRole('button', { name: '← Pull requests', exact: true })
    .click();
  const row = panel.getByRole('button', {
    name: 'Open example/worker #5 at aaaaaaaaaaaa',
  });
  await panel
    .getByRole('button', { name: 'Needs action', exact: true })
    .click();
  await expect(row).toHaveCount(0);
  await panel.getByRole('button', { name: 'History', exact: true }).click();
  await row.click();
  await secondChoice.click();
  await summary.click();
  await draft
    .getByRole('button', { name: 'Mark as unread', exact: true })
    .click();
  await expect(
    draft.getByRole('button', { name: 'Mark reviewed', exact: true }),
  ).toBeVisible();
  expect(reviewedWrites).toEqual([true, false]);
  job.status = 'stale';
  candidate.commentDraft!.stale = true;
  await panel.getByRole('button', { name: 'Refresh review status' }).click();
  await expect(draft.locator(':scope > summary')).toContainText(
    'Earlier revision',
  );
  await expect(draft.getByRole('button', { name: 'Edit draft' })).toHaveCount(
    0,
  );
  expect(writes).toBe(1);
});

test('configures repository policies and inspects evidence across VM retries and a new PR head', async ({
  page,
}, testInfo) => {
  const repositories = ['example/worker', 'example/agent-api'];
  const workerRepo = 'Example/Worker';
  const baseSha = 'c'.repeat(40);
  const headSha = 'a'.repeat(40);
  const snapshot: ReviewSnapshot = {
    config: {
      repositories: [],
      publishRepositories: [],
      intervalMinutes: 5,
      dailyLimit: 10,
      enabled: false,
      revision: 1,
    },
    github: { available: true, connected: false },
    codex: { available: true, connected: false },
    jobs: [],
    budget: { used: 0, resetsAt: '2026-11-20T00:00:00+08:00' },
  };
  const saved: ReviewConfig[] = [];
  const reviewRetries: ReviewRetry[] = [];
  const testRetries: (ReviewRetry & { attempt: number })[] = [];
  const workerPolicy = {
    rules: 'Review cleanup after cancellation.',
    testCommand: ['go', 'test', './internal/queue'],
  };
  const apiPolicy = {
    rules: 'Check SDK compatibility.',
    testCommand: ['go', 'test', './pkg/api'],
  };
  let scans = 0;
  await page.route('**/api/github-review**', async (route) => {
    if (await answerReviewRead(route, snapshot)) return;
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/api/github-review/connect/github') {
      expect(request.method()).toBe('POST');
      snapshot.github.attempt = {
        status: 'pending',
        url: 'https://github.com/login/device',
        code: 'AAAA-BBBB',
      };
    } else if (path === '/api/github-review/connect/codex') {
      expect(request.method()).toBe('POST');
      snapshot.codex = {
        available: true,
        connected: true,
        account: 'ChatGPT',
      };
    } else if (path === '/api/github-review/config') {
      expect(request.method()).toBe('PUT');
      const data = request.postDataJSON() as ReviewConfig;
      saved.push(data);
      snapshot.config = { ...data, revision: data.revision + 1 };
    } else if (path === '/api/github-review/run') {
      expect(request.method()).toBe('POST');
      scans++;
      const updatedAt = '2026-11-19T03:00:00Z';
      snapshot.lastPollAt = updatedAt;
      snapshot.budget.used = 3;
      snapshot.jobs = [
        {
          repository: 'example/external',
          number: 19,
          source: 'requested',
          baseSha,
          headSha: 'b'.repeat(40),
          status: 'analyzed',
          title: 'Outside review request',
          findings: [
            {
              path: 'runner.go',
              line: 10,
              severity: 'P2',
              title: 'Return the read error',
              body: 'Subsequent work expects valid state.',
            },
          ],
          updatedAt,
        },
        {
          repository: repositories[0],
          number: 5,
          source: 'repository',
          baseSha,
          headSha,
          status: 'analyzed',
          title: 'Release the canceled worker',
          evidence: {
            policy: workerPolicy,
            review: {
              status: 'completed',
              messages: [
                {
                  at: updatedAt,
                  text: 'Checked the candidate locations against the captured diff.',
                },
              ],
              startedAt: '2026-11-19T02:59:00Z',
              updatedAt,
            },
            checks: {
              status: 'passed',
              runs: [
                {
                  name: 'Go unit tests',
                  status: 'completed',
                  conclusion: 'success',
                  url: 'https://github.com/example/worker/actions/runs/5',
                },
                ...Array.from({ length: 5 }, (_, index) => ({
                  name: `Package ${index + 1}`,
                  status: 'completed',
                  conclusion: 'success',
                })),
                {
                  name: 'Privileged E2E',
                  status: 'completed',
                  conclusion: 'skipped',
                },
              ],
              updatedAt,
            },
            tests: [
              {
                attempt: 1,
                status: 'failed',
                taskId: 'vm-task-5',
                attemptId: 'attempt-one',
                vmId: 'review-vm',
                projectId: 'dedicated-project',
                log: 'FAIL TestWorkerRelease',
                updatedAt,
              },
            ],
          },
          updatedAt,
        },
        {
          repository: repositories[1],
          number: 5,
          source: 'repository',
          baseSha,
          headSha,
          status: 'failed',
          error: 'Review timed out',
          updatedAt,
        },
      ];
    } else if (path === '/api/github-review/retry-test') {
      expect(request.method()).toBe('POST');
      const data = request.postDataJSON() as ReviewRetry & { attempt: number };
      testRetries.push(data);
      const command =
        snapshot.config.repositoryPolicies![workerRepo].testCommand;
      snapshot.jobs[1].evidence!.tests.push({
        attempt: data.attempt + 1,
        status: 'queued',
        command: [...command],
      });
    } else if (path === '/api/github-review/retry') {
      expect(request.method()).toBe('POST');
      const data = request.postDataJSON() as ReviewRetry;
      reviewRetries.push(data);
      snapshot.jobs = snapshot.jobs.map((job) =>
        job.repository === data.repository && job.number === data.number
          ? { ...job, status: 'queued', error: undefined }
          : job,
      );
    } else {
      expect(path).toBe('/api/github-review');
      expect(request.method()).toBe('GET');
    }
    await route.fulfill({ json: snapshot });
  });

  await page
    .getByRole('button', { name: 'Workspace menu', exact: true })
    .click();
  await menuItem(page, 'Applications').click();
  await page
    .getByRole('menu', { name: 'Applications', exact: true })
    .getByRole('menuitem', { name: 'GitHub Review', exact: true })
    .click();
  const panel = page.locator('[data-app-id="github-review"]');
  const run = panel.getByRole('button', { name: 'Scan now' });
  const inbox = panel.getByRole('tab', { name: 'Pull requests' });
  const settings = panel.getByRole('tab', { name: 'Settings' });
  await expect(
    panel
      .getByRole('tablist', { name: 'GitHub Review sections' })
      .getByRole('tab'),
  ).toHaveText(['Pull requests', 'Settings']);
  await inbox.click();
  await expect(run).toBeDisabled();
  await settings.click();
  await panel.getByRole('button', { name: 'Connect GitHub' }).click();
  await expect(panel.getByText('AAAA-BBBB')).toBeVisible();
  await expect(
    panel.getByRole('link', { name: 'GitHub authorization' }),
  ).toHaveAttribute('href', 'https://github.com/login/device');
  snapshot.github = {
    available: true,
    connected: true,
    account: 'fixture-reviewer',
  };
  await expect(panel.getByText('fixture-reviewer')).toBeVisible();
  await panel.getByRole('button', { name: 'Connect Codex' }).click();
  await expect(panel.getByText('ChatGPT', { exact: true })).toBeVisible();

  const manage = panel.getByText('Manage connections', { exact: true });
  await expect(
    panel.getByRole('button', { name: 'Disconnect GitHub' }),
  ).toBeHidden();
  await manage.click();
  await expect(
    panel.getByRole('button', { name: 'Disconnect GitHub' }),
  ).toBeVisible();
  await manage.click();

  const editedRepositories = [workerRepo, repositories[1]];
  await panel
    .getByRole('button', { name: 'Add repository', exact: true })
    .click();
  await panel
    .getByRole('button', { name: 'Paste multiple repositories' })
    .click();
  await panel
    .getByLabel('Repository names (one owner/repo per line)')
    .fill([workerRepo, ...repositories].join('\n'));
  await panel.getByRole('button', { name: 'Add to list', exact: true }).click();
  await expect(configureRepository(panel, workerRepo)).toBeVisible();
  await expect(configureRepository(panel, repositories[1])).toBeVisible();
  const rules = panel.getByLabel('Review rules');
  const command = panel.getByLabel('VM test command');

  await openRepositorySettings(panel, workerRepo);
  await openPolicySection(panel, 'Review rules');
  await rules.fill(workerPolicy.rules);
  await openPolicySection(panel, 'VM tests');
  await command.fill(workerPolicy.testCommand.join('\n'));

  await openRepositorySettings(panel, repositories[1]);
  await openPolicySection(panel, 'Review rules');
  await expect(rules).toHaveValue('');
  await rules.fill(apiPolicy.rules);
  await openPolicySection(panel, 'VM tests');
  await command.fill(apiPolicy.testCommand.join('\n'));

  await openRepositorySettings(panel, workerRepo);
  await openPolicySection(panel, 'Review rules');
  await expect(rules).toHaveValue(workerPolicy.rules);
  await openPolicySection(panel, 'VM tests');
  await expect(command).toHaveValue(workerPolicy.testCommand.join('\n'));
  await backToRepositories(panel).click();
  await panel.getByLabel('Poll interval in minutes').fill('8');
  const limit = panel.getByLabel('Daily Codex review limit');
  await limit.fill('0');
  await panel.getByRole('button', { name: 'Save settings' }).click();
  await expect(limit).toBeFocused();
  await expect(limit).toHaveAttribute('aria-invalid', 'true');
  expect(saved).toHaveLength(0);
  await limit.fill('3');
  await panel
    .getByRole('checkbox', { name: 'Scan GitHub automatically' })
    .check();
  const includeRequests = panel.getByRole('checkbox', {
    name: 'Include direct review requests',
  });
  await expect(includeRequests).toBeChecked();
  await includeRequests.uncheck();
  await inbox.click();
  await expect(
    panel.getByRole('heading', { name: 'No reviews yet' }),
  ).toBeVisible();
  await panel.getByRole('tab', { name: 'Settings' }).click();
  for (const repository of editedRepositories)
    await expect(configureRepository(panel, repository)).toBeVisible();
  await panel.getByRole('button', { name: 'Save settings' }).click();
  await expect(panel.getByRole('status')).toHaveText('Settings saved');
  expect(saved).toEqual([
    {
      repositories: editedRepositories,
      publishRepositories: [],
      repositoryPolicies: {
        [workerRepo]: workerPolicy,
        [repositories[1]]: apiPolicy,
      },
      intervalMinutes: 8,
      watchOnly: true,
      dailyLimit: 3,
      enabled: true,
      revision: 1,
    },
  ]);
  await inbox.click();
  await run.click();
  await settings.click();
  await expect(
    panel.getByText('3 of 3 review starts used today.'),
  ).toBeVisible();
  await inbox.click();
  const automationSummary = panel.locator('.review-automation-summary');
  await expect(automationSummary).toContainText('Daily limit reached');
  await automationSummary.click();
  await expect(
    panel.getByRole('region', { name: 'Automation status' }),
  ).toContainText('Daily review limit reached.');
  const goBack = panel.getByRole('button', { name: '← Pull requests' });
  await panel
    .getByRole('button', { name: 'Open example/external #19 at bbbbbbbbbbbb' })
    .click();
  await expect(
    panel
      .getByRole('region', { name: 'Local candidate comments' })
      .getByText('Return the read error'),
  ).toBeVisible();
  await expect(panel.getByText('Requested from you')).toBeVisible();
  await showStageDetails(panel, 'Codex review');
  await expect(
    panel.getByRole('button', { name: 'Run with current rules' }),
  ).toBeEnabled();
  await goBack.click();
  await panel
    .getByRole('button', {
      name: 'Open example/agent-api #5 at aaaaaaaaaaaa',
    })
    .click();
  await showEvidence(panel);
  await panel.getByRole('button', { name: 'Retry review' }).click();
  await expect(
    panel.getByRole('status').getByText('Retry queued'),
  ).toBeVisible();
  await expect(
    panel.getByRole('region', { name: 'Codex review' }).getByText('Queued'),
  ).toBeVisible();
  await goBack.click();
  const sandbox = panel.getByRole('button', {
    name: 'Open example/worker #5 at aaaaaaaaaaaa',
  });
  const inboxShot = testInfo.outputPath('pull-requests.png');
  await panel.screenshot({ path: inboxShot });
  await testInfo.attach('Pull request inbox', {
    path: inboxShot,
    contentType: 'image/png',
  });
  await sandbox.click();
  const checks = panel.getByRole('region', { name: 'Upstream CI' });
  const vmTest = panel.getByRole('region', { name: 'Local quick test' });
  await expect(checks).toBeHidden();
  await expect(panel.getByText('FAIL TestWorkerRelease')).toBeHidden();
  await expect(checks.getByText('6 passed · 1 skipped')).toBeHidden();
  await showStageDetails(panel, 'Upstream CI');
  await expect(checks.getByText('6 passed · 1 skipped')).toBeVisible();
  const showChecks = checks.getByText('Show 7 check runs');
  await expect(checks.getByRole('link', { name: 'Go unit tests' })).toHaveCount(
    0,
  );
  await showChecks.click();
  await expect(
    checks.getByRole('link', { name: 'Go unit tests' }),
  ).toHaveAttribute('href', 'https://github.com/example/worker/actions/runs/5');
  await showChecks.click();
  await expect(vmTest.getByText('Failed', { exact: true })).toBeVisible();
  await expect(vmTest.getByText('FAIL TestWorkerRelease')).toBeVisible();
  const detailsShot = testInfo.outputPath('review-evidence.png');
  await panel.screenshot({ path: detailsShot });
  await testInfo.attach('PR evidence', {
    path: detailsShot,
    contentType: 'image/png',
  });
  await showStageDetails(panel, 'Codex review');
  await panel.getByText('Activity', { exact: true }).click();
  await expect(
    panel.getByText(
      'Checked the candidate locations against the captured diff.',
    ),
  ).toBeVisible();
  await vmTest.getByText('Execution receipt').click();
  await expect(vmTest.getByText('vm-task-5')).toBeVisible();
  await panel.getByText('Commits and review rules').click();
  await expect(
    panel.getByRole('article').getByText(workerPolicy.rules),
  ).toBeVisible();
  // A manual test is independent of automatic scans and the daily Codex budget.
  snapshot.config.enabled = false;
  await panel.getByRole('button', { name: 'Refresh review status' }).click();
  const retryTest = panel.getByRole('button', { name: 'Retry test' });
  await retryTest.click();
  await expect(
    panel.getByRole('status').getByText('Test retry queued'),
  ).toBeVisible();
  await expect(vmTest.getByText('Queued', { exact: true })).toBeVisible();
  await expect(checks.getByText('Passed', { exact: true })).toBeVisible();
  await showStageDetails(panel, 'Local quick test');
  await vmTest.getByText('Attempt 1 · Failed').click();
  await expect(vmTest.getByText('FAIL TestWorkerRelease')).toBeVisible();
  expect(reviewRetries).toEqual([
    { repository: repositories[1], number: 5, headSha, baseSha, revision: 2 },
  ]);
  expect(testRetries).toEqual([
    {
      repository: repositories[0],
      number: 5,
      headSha,
      baseSha,
      revision: 2,
      attempt: 1,
    },
  ]);
  expect(scans).toBe(1);

  const prior = snapshot.jobs[1];
  const updatedCommand = ['go', 'test', './internal/worker'];
  prior.evidence!.tests[1].status = 'passed';
  prior.evidence!.tests[1].checkoutSha = headSha;
  await panel.getByRole('tab', { name: 'Settings' }).click();
  await openRepositorySettings(panel, workerRepo);
  await openPolicySection(panel, 'VM tests');
  await command.fill(updatedCommand.join('\n'));
  await panel.getByRole('button', { name: 'Save settings' }).click();
  await expect(
    panel.getByRole('status').getByText('Settings saved'),
  ).toBeVisible();
  await inbox.click();
  const updated = vmTest.getByRole('button', { name: 'Run updated test' });
  await expect(updated).toBeEnabled();
  await expect(
    vmTest
      .getByRole('group', { name: 'Test command', exact: true })
      .getByText('./internal/queue'),
  ).toBeVisible();
  await expect(
    vmTest
      .getByRole('group', { name: 'Saved command for the next attempt' })
      .getByText('./internal/worker'),
  ).toBeVisible();
  await updated.click();
  await expect(vmTest.getByText('Attempt 3', { exact: true })).toBeVisible();
  await expect(updated).toHaveCount(0);
  await expect(
    vmTest
      .getByRole('group', { name: 'Test command', exact: true })
      .getByText('./internal/worker'),
  ).toBeVisible();
  await vmTest.getByText('Attempt 2 · Passed').click();
  await expect(
    vmTest
      .getByRole('group', { name: 'Command for attempt 2' })
      .getByText('./internal/queue'),
  ).toBeVisible();
  expect(testRetries[1]).toEqual({
    repository: repositories[0],
    number: 5,
    headSha,
    baseSha,
    revision: 3,
    attempt: 2,
  });
  prior.status = 'stale';
  prior.evidence!.checks.runs!.push(
    { name: 'Packaging', status: 'in_progress' },
    { name: 'Acceptance', status: 'completed', conclusion: 'failure' },
  );
  prior.evidence!.checks.status = 'failed';
  prior.evidence!.tests[2] = {
    attempt: 3,
    command: updatedCommand,
    status: 'passed',
    log: 'PASS TestWorkerRelease',
  };
  snapshot.jobs.unshift({
    ...prior,
    headSha: 'd'.repeat(40),
    status: 'queued',
    evidence: undefined,
  });
  await panel.getByRole('button', { name: 'Refresh review status' }).click();
  await expect(
    panel.getByText('This revision is superseded.', { exact: false }),
  ).toBeVisible();
  await showStageDetails(panel, 'Upstream CI');
  await showStageDetails(panel, 'Local quick test');
  await expect(
    checks.getByText('1 failed · 1 pending · 6 passed · 1 skipped'),
  ).toBeVisible();
  await expect(checks.getByText('Acceptance')).toBeVisible();
  await expect(checks.getByText('Packaging')).toBeVisible();
  await expect(checks.getByText('7 more check runs')).toBeVisible();
  await expect(retryTest).toHaveCount(0);
  await expect(vmTest.getByText('PASS TestWorkerRelease')).toBeHidden();
  await vmTest
    .locator('summary')
    .filter({ hasText: 'Test output for attempt 3' })
    .click();
  await expect(vmTest.getByText('PASS TestWorkerRelease')).toBeVisible();
  await goBack.click();
  await panel.getByRole('button', { name: 'History', exact: true }).click();
  await expect(
    panel
      .getByRole('region', { name: 'Superseded', exact: true })
      .getByRole('button', {
        name: 'Open example/worker #5 at aaaaaaaaaaaa',
      }),
  ).toBeVisible();
  await panel.getByRole('button', { name: 'In progress', exact: true }).click();
  await panel
    .getByRole('button', {
      name: 'Open example/worker #5 at dddddddddddd',
    })
    .click();
  await showEvidence(panel);
  await expect(vmTest.getByText('Waiting for review')).toBeVisible();

  await panel.getByRole('tab', { name: 'Settings' }).click();
  await openRepositorySettings(panel, workerRepo);
  await panel
    .getByRole('button', { name: 'Stop watching', exact: true })
    .click();
  await page
    .getByRole('dialog', { name: `Stop watching ${workerRepo}?` })
    .getByRole('button', { name: 'Stop watching', exact: true })
    .click();
  await expect(configureRepository(panel, workerRepo)).toHaveCount(0);
  expect(saved).toHaveLength(2);
  await panel.getByRole('button', { name: 'Save settings' }).click();
  await expect(
    panel.getByRole('status').getByText('Settings saved'),
  ).toBeVisible();
  expect(saved[2].repositoryPolicies).toEqual({
    [repositories[1]]: apiPolicy,
  });
});

test('shows upstream and quick test checkout evidence independently', async ({
  page,
}, testInfo) => {
  const repository = 'example/agent-api';
  const headSha = 'a'.repeat(40);
  const baseSha = 'b'.repeat(40);
  const mergeSha = 'c'.repeat(40);
  const updatedAt = '2026-11-19T07:00:00Z';
  const snapshot: ReviewSnapshot = {
    config: {
      repositories: [repository],
      publishRepositories: [],
      intervalMinutes: 10,
      dailyLimit: 10,
      enabled: false,
      revision: 7,
    },
    github: { available: true, connected: true, account: 'fixture-reviewer' },
    codex: { available: true, connected: false },
    budget: { used: 2, resetsAt: '2026-11-20T00:00:00Z' },
    jobs: [
      {
        repository,
        number: 174,
        title: 'Exercise server startup',
        headSha,
        baseSha,
        status: 'analyzed',
        source: 'repository',
        updatedAt,
        evidence: {
          policy: {
            rules: 'Check deployment compatibility.',
            testCommand: ['python3', 'test_configure.py'],
          },
          checks: {
            status: 'passed',
            runs: [
              {
                name: 'Server smoke test',
                status: 'completed',
                conclusion: 'success',
                executionSha: mergeSha,
                executionRef: 'refs/pull/174/merge',
                scope: 'Start the server and exercise the client',
                provenanceUrl:
                  'https://github.com/example/agent-api/actions/runs/700/job/80#step:3:1',
              },
              { name: 'Lint', status: 'completed', conclusion: 'success' },
            ],
          },
          tests: [
            {
              status: 'passed',
              attempt: 1,
              taskId: 'task-1',
              attemptId: 'attempt-1',
              log: '7 tests passed',
            },
          ],
        },
      },
    ],
  };
  let refreshed = false;
  await page.route('**/api/github-review**', async (route) => {
    if (await answerReviewRead(route, snapshot)) return;
    if (route.request().method() === 'POST') {
      expect(new URL(route.request().url()).pathname).toBe(
        '/api/github-review/refresh-checks',
      );
      expect(route.request().postDataJSON()).toEqual({
        repository,
        number: 174,
        headSha,
        baseSha,
        revision: 7,
      });
      refreshed = true;
    }
    await route.fulfill({ json: snapshot });
  });
  await page
    .getByRole('button', { name: 'Workspace menu', exact: true })
    .click();
  await menuItem(page, 'Applications').click();
  await page
    .getByRole('menu', { name: 'Applications', exact: true })
    .getByRole('menuitem', { name: 'GitHub Review', exact: true })
    .click();
  const panel = page.locator('[data-app-id="github-review"]');
  await panel.getByRole('tab', { name: 'Pull requests' }).click();
  await panel
    .getByRole('button', {
      name: 'Open example/agent-api #174 at aaaaaaaaaaaa',
    })
    .click();
  const overview = panel.getByRole('region', { name: 'Review overview' });
  await expect(
    overview.getByText('Candidate comparisons', { exact: true }),
  ).toHaveCount(0);
  await showEvidence(panel);
  const quick = panel.getByRole('region', { name: 'Local quick test' });
  await expect(
    quick.getByText('Checkout unverified', { exact: true }),
  ).toBeVisible();
  const checkDetails = panel.getByRole('button', {
    name: 'Upstream CI details',
  });
  await expect(checkDetails).toContainText('1 without checkout');
  await expect(checkDetails).toHaveAttribute('aria-expanded', 'false');
  const upstream = await showStageDetails(panel, 'Upstream CI');
  await expect(
    upstream.getByText('Checks associated with PR head'),
  ).toContainText('aaaaaaaaaaaa');
  await expect(
    upstream.getByText('Start the server and exercise the client'),
  ).toBeVisible();
  await expect(
    upstream.getByText('Checkout cccccccccccc · merge commit'),
  ).toBeVisible();
  await expect(upstream.getByText('Checkout unknown')).toBeVisible();
  await expect(
    upstream.getByRole('link', { name: 'Checkout evidence' }),
  ).toHaveAttribute('href', /\/job\/80#step:3:1$/);
  await upstream.getByRole('button', { name: 'Refresh checks' }).click();
  await expect(panel.getByRole('status')).toHaveText('Check refresh requested');
  expect(refreshed).toBe(true);
  await expect(quick.getByText('Target aaaaaaaaaaaa · PR head')).toBeVisible();
  await expect(quick.getByText('Checkout unconfirmed')).toBeVisible();
  snapshot.jobs[0].evidence!.tests[0].checkoutSha = headSha;
  await panel.getByRole('button', { name: 'Refresh review status' }).click();
  await expect(quick.getByText('Passed', { exact: true })).toBeVisible();
  await showStageDetails(panel, 'Local quick test');
  await expect(
    quick.getByText('Checkout aaaaaaaaaaaa · PR head'),
  ).toBeVisible();
  await expect(quick.getByText('7 tests passed')).toBeVisible();
  const screenshot = testInfo.outputPath('review-checkouts.png');
  await panel.screenshot({ path: screenshot });
  await testInfo.attach('Upstream and local checkout provenance', {
    path: screenshot,
    contentType: 'image/png',
  });
});
