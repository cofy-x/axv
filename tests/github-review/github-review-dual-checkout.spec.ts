import type { ReviewSnapshot } from '../../apps/dashboard/src/features/github-review/api';
import { expect, menuItem, test } from '../helpers/helpers';
import { answerReviewRead } from '../helpers/github-review-fixtures';
import { configureRepository } from '../helpers/github-review-helpers';

test('keeps unsaved settings when a newer saved revision is observed', async ({
  page,
}) => {
  const snapshot: ReviewSnapshot = {
    config: {
      repositories: ['example/current'],
      publishRepositories: [],
      intervalMinutes: 10,
      dailyLimit: 10,
      enabled: false,
      revision: 1,
    },
    github: { available: true, connected: true, account: 'fixture-reviewer' },
    codex: { available: true, connected: true },
    budget: { used: 0, resetsAt: '2026-11-22T00:00:00Z' },
    jobs: [],
  };
  await page.route('**/api/github-review**', async (route) => {
    if (await answerReviewRead(route, snapshot)) return;
    expect(route.request().method()).toBe('GET');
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
  const interval = panel.getByLabel('Poll interval in minutes');
  const save = panel.getByRole('button', {
    name: 'Save settings',
    exact: true,
  });
  await expect(interval).toHaveValue('10');
  await expect(save).toHaveCount(0);
  await panel
    .getByRole('button', { name: 'Add repository', exact: true })
    .click();
  const repositoryName = panel.getByLabel('Repository name', { exact: true });
  await repositoryName.fill('missing-owner');
  await repositoryName.press('Enter');
  await expect(repositoryName).toHaveAttribute('aria-invalid', 'true');
  await expect(save).toHaveCount(0);
  await repositoryName.fill('example/staged');
  await repositoryName.press('Enter');
  await expect(configureRepository(panel, 'example/staged')).toBeFocused();
  await interval.fill('25');
  await expect(save).toBeEnabled();
  expect(snapshot.config.repositories).toEqual(['example/current']);

  snapshot.config = {
    ...snapshot.config,
    repositories: ['example/current', 'example/remote'],
    intervalMinutes: 15,
    revision: 2,
  };
  const reload = panel.getByRole('button', {
    name: 'Reload settings',
    exact: true,
  });
  await expect(reload).toBeVisible();
  await expect(save).toHaveCount(0);
  await expect(interval).toHaveValue('25');
  await expect(configureRepository(panel, 'example/staged')).toBeVisible();
  await reload.click();
  const confirmation = page.getByRole('dialog', {
    name: 'Discard review settings?',
  });
  await confirmation
    .getByRole('button', { name: 'Cancel', exact: true })
    .click();
  await expect(interval).toHaveValue('25');
  await reload.click();
  await confirmation
    .getByRole('button', { name: 'Discard settings', exact: true })
    .click();
  await expect(interval).toHaveValue('15');
  await expect(configureRepository(panel, 'example/staged')).toHaveCount(0);
  await expect(configureRepository(panel, 'example/remote')).toBeVisible();
  await expect(save).toHaveCount(0);
});

test('compares a candidate on both recorded checkouts with one assertion and one request ID', async ({
  page,
}, testInfo) => {
  const repository = 'demo/library';
  const headSha = 'a'.repeat(40);
  const baseSha = 'b'.repeat(40);
  const mergeBaseSha = 'c'.repeat(40);
  const now = '2026-11-19T09:00:00Z';
  const runtime = {
    id: 'py311',
    name: 'Python 3.11',
    command: ['/opt/deps/py311', '-c'],
  };
  const snapshot: ReviewSnapshot = {
    github: { available: true, connected: true, account: 'reviewer' },
    codex: { available: true, connected: true },
    comparisonReady: true,
    budget: { used: 2, resetsAt: now },
    config: {
      enabled: false,
      revision: 3,
      repositories: [repository],
      publishRepositories: [],
      intervalMinutes: 10,
      dailyLimit: 5,
      repositoryPolicies: {
        [repository]: {
          rules: '',
          testCommand: [],
          comparisonRuntimes: [
            { id: 'sh', name: 'Shell', command: ['sh', '-ec'] },
            runtime,
          ],
        },
      },
    },
    jobs: [
      {
        repository,
        number: 2,
        headSha,
        baseSha,
        mergeBaseSha,
        title: 'Maintain an initializer',
        updatedAt: now,
        status: 'analyzed',
        source: 'repository',
        findings: [
          {
            path: 'lib.py',
            line: 10,
            title: 'Review first construction',
            severity: 'medium',
            body: 'Check the initialization path.',
          },
        ],
        candidates: [
          {
            id: 'candidate-two',
            trackId: 'tracking',
            index: 0,
            status: 'pending',
            note: '',
            revision: 1,
          },
        ],
      },
    ],
  };
  const job = snapshot.jobs[0],
    candidate = job.candidates![0];
  const assertion = 'import sys\nassert sys.version_info.major == 3';
  const ids: string[] = [];
  const detailReads: string[] = [];
  let failRead = true;
  await page.route('**/api/github-review**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (
      req.method() === 'GET' &&
      url.pathname.includes('/candidate-comparison/')
    ) {
      const id = url.pathname.split('/').at(-1)!;
      detailReads.push(id);
      const result = candidate.comparisons?.find((run) => run.id === id);
      if (!result)
        return route.fulfill({ status: 404, json: { error: 'Unknown run' } });
      if (failRead) {
        return route.fulfill({
          status: 503,
          json: { error: 'Logs temporarily unavailable.' },
        });
      }
      return route.fulfill({ json: result });
    }
    if (req.method() === 'POST') {
      expect(new URL(req.url()).pathname).toBe(
        '/api/github-review/candidate-comparison',
      );
      const body = req.postDataJSON();
      ids.push(body.requestId);
      expect(body).toEqual({
        account: 'reviewer',
        repository,
        number: 2,
        baseSha,
        headSha,
        candidateId: candidate.id,
        revision: 3,
        requestId: expect.stringMatching(/^[\da-f-]{36}$/),
        runtimeId: runtime.id,
        assertion,
      });
      if (ids.length === 1)
        return route.fulfill({
          status: 503,
          json: { error: 'Comparison response unavailable.' },
        });
      candidate.comparisons = [
        {
          id: body.requestId,
          candidateId: candidate.id,
          repository,
          number: 2,
          baseSha,
          headSha,
          mergeBaseSha,
          runtime,
          assertion,
          status: 'running',
          createdAt: now,
          updatedAt: now,
          baseline: {
            status: 'running',
            targetSha: mergeBaseSha,
            checkoutSha: mergeBaseSha,
            log: 'Baseline started',
          },
          head: { status: 'queued', targetSha: headSha },
        },
      ];
    }
    const summary = structuredClone(snapshot);
    for (const entry of summary.jobs[0].candidates![0].comparisons ?? []) {
      delete entry.assertion;
      delete entry.baseline.log;
      delete entry.head.log;
    }
    if (await answerReviewRead(route, summary)) return;
    return route.fulfill({ json: summary });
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
  await panel
    .getByRole('button', {
      name: 'Open demo/library #2 at ' + headSha.slice(0, 12),
    })
    .click();
  const finding = panel.getByRole('region', {
    name: 'Local candidate comments',
  });
  const candidateEvidence = finding.getByText('Candidate evidence', {
    exact: true,
  });
  await candidateEvidence.click();
  await finding
    .getByRole('button', { name: 'Compare revisions', exact: true })
    .click();
  const form = finding.getByRole('form', { name: 'Compare revisions' });
  const run = form.getByRole('button', { name: 'Run comparison', exact: true });
  await expect(run).toBeDisabled();
  await form.getByLabel('Runtime', { exact: true }).selectOption(runtime.id);
  await form.getByLabel('Assertion', { exact: true }).fill(assertion);
  await run.click();
  await expect(
    panel.getByText('Comparison response unavailable.'),
  ).toBeVisible();
  await expect(form.getByLabel('Assertion', { exact: true })).toHaveValue(
    assertion,
  );
  await run.click();
  await expect(form).toHaveCount(0);
  expect(ids).toEqual([ids[0], ids[0]]);
  const evidence = finding.getByRole('region', { name: 'Comparison evidence' });
  const ancestor = evidence.getByRole('region', {
    name: 'Common ancestor',
    exact: true,
  });
  const head = evidence.getByRole('region', { name: 'PR head', exact: true });
  const details = evidence.locator(
    ':scope > .github-review-comparison-details',
  );
  const logs = details.getByText('Logs and execution details', { exact: true });
  const ancestorDetails = details.getByRole('region', {
    name: 'Common ancestor execution details',
  });
  const headDetails = details.getByRole('region', {
    name: 'PR head execution details',
  });
  await expect(head).toContainText('Checkout pending');
  await expect(evidence.getByText('Comparing revisions')).toBeVisible();
  await expect.poll(() => detailReads.length).toBeGreaterThan(0);
  await expect(details).not.toHaveAttribute('open', '');
  await logs.click();
  await expect(
    evidence.getByText('Logs temporarily unavailable.'),
  ).toBeVisible();
  failRead = false;
  await evidence.getByRole('button', { name: 'Retry evidence' }).click();
  await expect(ancestorDetails).toContainText('Baseline started');
  await expect(
    finding.getByRole('button', { name: 'Compare revisions', exact: true }),
  ).toHaveCount(0);
  const result = candidate.comparisons![0];
  Object.assign(result, {
    updatedAt: '2026-11-19T09:01:00Z',
    status: 'completed',
    outcome: 'head_only_failed',
  });
  Object.assign(result.baseline, {
    status: 'passed',
    assertionExitCode: 0,
    log: 'baseline OK',
    taskId: 'ancestor-task',
  });
  Object.assign(result.head, {
    status: 'failed',
    checkoutSha: headSha,
    assertionExitCode: 1,
    exitCode: 10,
    log: 'first construction raised TypeError',
    taskId: 'head-task',
  });
  candidate.comparisons!.push({
    ...structuredClone(result),
    id: 'earlier-run',
    createdAt: '2026-11-19T08:00:00Z',
    updatedAt: '2026-11-19T08:01:00Z',
    outcome: 'inconclusive',
  });
  await expect(
    evidence.getByText('Assertion failed only on PR head'),
  ).toBeVisible();
  await expect(ancestor).toContainText(mergeBaseSha.slice(0, 12));
  await expect(ancestor).toContainText('Assertion exit 0');
  await expect(head).toContainText(headSha.slice(0, 12));
  await expect(head).toContainText('Assertion exit 1');
  await expect(ancestorDetails.locator('dd')).toContainText([
    mergeBaseSha,
    mergeBaseSha,
    '0',
  ]);
  await expect(headDetails.locator('dd')).toContainText([
    headSha,
    headSha,
    '1',
  ]);
  await expect(ancestorDetails.getByLabel('Common ancestor output')).toHaveText(
    'baseline OK',
  );
  await expect(headDetails.getByLabel('PR head output')).toHaveText(
    'first construction raised TypeError',
  );
  const panes = await Promise.all([ancestor.boundingBox(), head.boundingBox()]);
  const available = await evidence.evaluate((el) => el.clientWidth);
  if (available > 490) expect(panes[1]!.x).toBeGreaterThan(panes[0]!.x + 10);
  else expect(panes[1]!.y).toBeGreaterThan(panes[0]!.y + 10);
  await evidence.getByText('Recorded assertion and runtime').click();
  await expect(evidence.getByText(assertion, { exact: true })).toBeVisible();
  await logs.click();
  await evidence.scrollIntoViewIfNeeded();
  await expect(evidence).toBeInViewport({ ratio: 0 });
  await evidence.screenshot({
    path: testInfo.outputPath('candidate-comparison.png'),
  });
  await expect(finding.locator('span[data-decision="pending"]')).toBeVisible();
  await expect(
    finding.getByText('Needs assessment', { exact: true }),
  ).toBeVisible();
  await finding
    .getByRole('button', { name: 'Compare revisions', exact: true })
    .click();
  await expect(form.getByLabel('Assertion', { exact: true })).toHaveValue(
    assertion,
  );
  await expect(form.getByLabel('Runtime', { exact: true })).toHaveValue(
    runtime.id,
  );
  await form.getByRole('button', { name: 'Cancel' }).click();
  expect(new Set(detailReads)).toEqual(new Set([ids[0]]));
  const readsBeforeReopen = detailReads.length;
  await panel.getByRole('button', { name: '← Pull requests' }).click();
  await panel
    .getByRole('button', {
      name: 'Open demo/library #2 at ' + headSha.slice(0, 12),
    })
    .click();
  await expect(candidateEvidence.locator('..')).not.toHaveAttribute('open', '');
  const resultSummary = finding.locator('.github-review-candidate-result');
  await expect(resultSummary).toContainText('Assertion failed only on PR head');
  await resultSummary.getByRole('button', { name: 'View comparison' }).click();
  await expect(
    evidence.getByText('Assertion failed only on PR head'),
  ).toBeVisible();
  await expect(evidence).toBeFocused();
  await expect(resultSummary).toBeHidden();
  await expect(details).not.toHaveAttribute('open', '');
  await expect(headDetails.getByLabel('PR head output')).toHaveCount(0);
  expect(detailReads).toHaveLength(readsBeforeReopen);
  await evidence.getByText('Earlier comparisons · 1').click();
  const earlier = evidence.getByText(/Python 3.11 · Comparison inconclusive/);
  await earlier.click();
  const earlierLogs = earlier
    .locator('..')
    .getByText('Logs and execution details', { exact: true });
  await expect(earlierLogs).toBeVisible();
  expect(detailReads).toHaveLength(readsBeforeReopen);
  await earlierLogs.click();
  await expect.poll(() => detailReads.at(-1)).toBe('earlier-run');
  expect(detailReads).toHaveLength(readsBeforeReopen + 1);
  await earlier.click();
  await logs.click();
  job.status = 'stale';
  await expect(resultSummary).toHaveCount(0);
  await expect(
    finding.getByRole('button', { name: 'Compare revisions', exact: true }),
  ).toHaveCount(0);
  await expect(headDetails.getByLabel('PR head output')).toBeVisible();
});
