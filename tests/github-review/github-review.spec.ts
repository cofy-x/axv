import type {
  CandidateDecision,
  CandidateCommentDraft,
  ReviewConfig,
  ReviewSnapshot,
} from '../../apps/dashboard/src/features/github-review/api';
import { expect, menuItem, test } from '../helpers/helpers';
import { answerReviewRead } from '../helpers/github-review-fixtures';
import {
  backToRepositories,
  openPolicySection,
  openRepositorySettings,
} from '../helpers/github-review-helpers';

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

test('supports one-click candidate confirmation and false positive marking at desktop and mobile widths', async ({
  page,
}) => {
  await page.route('**/api/github-review**', async (route) => {
    if (await answerReviewRead(route, snapshot)) return;
    const req = route.request();
    if (
      req.method() === 'POST' &&
      new URL(req.url()).pathname === '/api/github-review/candidate'
    ) {
      const body = req.postDataJSON() as CandidateDecision;
      const candidate = snapshot.jobs[0].candidates!.find(
        (item) => item.id === body.candidateId,
      )!;
      candidate.status = body.status;
      candidate.note = body.note;
      candidate.revision += 1;
      return route.fulfill({ json: snapshot });
    }
    return route.fulfill({ json: snapshot });
  });

  const repository = 'example/quick-review';
  const headSha = 'a'.repeat(40);
  const baseSha = 'b'.repeat(40);
  const snapshot: ReviewSnapshot = {
    config: {
      revision: 1,
      repositories: [repository],
      publishRepositories: [],
      enabled: false,
      dailyLimit: 10,
      intervalMinutes: 10,
      repositoryPolicies: {},
    },
    github: { connected: true, available: true, account: 'octocat' },
    codex: { connected: true, available: true },
    jobs: [
      {
        repository,
        number: 88,
        baseSha,
        headSha,
        mergeBaseSha: baseSha,
        source: 'repository',
        status: 'analyzed',
        updatedAt: '2026-12-06T01:00:00Z',
        title: 'Quick decision test PR',
        findings: [
          {
            title: 'Handle nil response cleanly',
            body: 'Response may be nil on timeout.',
            path: 'client.go',
            line: 24,
            severity: 'medium',
          },
        ],
        candidates: [
          {
            id: 'cand-quick-1',
            trackId: 'track-quick-1',
            index: 0,
            status: 'pending',
            note: '',
            revision: 1,
            evidence: [],
          },
        ],
        evidence: {
          policy: { testCommand: [], rules: '' },
          checks: { status: 'empty', runs: [] },
          tests: [],
        },
      },
    ],
    budget: { used: 0, resetsAt: '2026-12-07T00:00:00Z' },
  };

  await page.goto('/');
  await page
    .getByRole('button', { name: 'Workspace menu', exact: true })
    .click();
  await menuItem(page, 'Applications').click();
  await page
    .getByRole('menu', { name: 'Applications', exact: true })
    .getByRole('menuitem', { name: 'GitHub Review', exact: true })
    .click();

  const panel = page.locator('[data-app-id="github-review"]');
  await panel
    .getByRole('button', {
      name: 'Open example/quick-review #88 at aaaaaaaaaaaa',
    })
    .click();
  const findings = panel.getByRole('region', {
    name: 'Local candidate comments',
  });

  const confirmButton = findings.getByRole('button', {
    name: 'Confirm',
    exact: true,
  });
  const falsePositiveButton = findings.getByRole('button', {
    name: 'Mark false positive',
    exact: true,
  });

  await confirmButton.click();
  await expect(findings.getByText('Confirmed', { exact: true })).toBeVisible();
  await expect(confirmButton).toBeDisabled();
  await expect(
    findings.getByRole('button', { name: 'Edit assessment', exact: true }),
  ).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  await falsePositiveButton.click();
  await expect(
    findings.getByText('False positive', { exact: true }),
  ).toBeVisible();
  await expect(falsePositiveButton).toBeDisabled();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
});
