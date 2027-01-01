import type {
  CandidateDecision,
  CandidateOccurrence,
  EvidenceItem,
  ReviewConfig,
  ReviewRetry,
  ReviewSnapshot,
} from '../../apps/dashboard/src/features/github-review/api';
import { expect, menuItem, test } from '../helpers/helpers';
import { answerReviewRead } from '../helpers/github-review-fixtures';
import {
  openPolicySection,
  openRepositorySettings,
  showEvidence,
  showStageDetails,
} from '../helpers/github-review-helpers';

test('assesses a candidate against selected evidence and tracks the issue on a later head', async ({
  page,
}, testInfo) => {
  const repository = 'example/agent-api';
  const headSha = 'a'.repeat(40),
    baseSha = 'b'.repeat(40),
    nextHead = 'c'.repeat(40);
  const account = 'workstation-user';
  const recorded = '2026-11-19T10:00:00Z';
  const candidate = {
    id: 'candidate-174',
    trackId: 'issue-pr174',
    index: 0,
    status: 'pending' as 'pending' | 'confirmed' | 'false_positive',
    note: '',
    revision: 1,
    evidence: [] as EvidenceItem[],
    history: [] as CandidateOccurrence[],
  };
  const previous: CandidateOccurrence = {
    id: 'older-174',
    headSha: '8'.repeat(40),
    baseSha,
    title: 'Check existing configuration',
    path: 'deploy/service/config.yaml',
    status: 'pending',
    revision: 1,
    note: '',
    evidence: [],
  };
  const localFailure: EvidenceItem = {
    id: 'test-compatibility',
    kind: 'test',
    status: 'failed',
    sha: headSha,
    label: 'Configuration compatibility',
    detail:
      'Existing configuration failed to load.\nexit 1 · required boolean missing',
  };
  const checkSuccess: EvidenceItem = {
    id: 'check-smoke',
    kind: 'check',
    status: 'passed',
    sha: headSha,
    label: 'Server smoke tests',
    detail: 'The server started with the default configuration.',
  };
  const snapshot: ReviewSnapshot = {
    config: {
      revision: 4,
      repositories: [repository],
      publishRepositories: [],
      enabled: false,
      dailyLimit: 10,
      intervalMinutes: 10,
      repositoryPolicies: {},
    },
    github: { connected: true, available: true, account },
    codex: { connected: true, available: true },
    jobs: [
      {
        repository,
        number: 174,
        headSha,
        baseSha,
        mergeBaseSha: '7'.repeat(40),
        source: 'repository',
        status: 'analyzed',
        updatedAt: recorded,
        title: 'Extend the server configuration',
        findings: [
          {
            title: 'Existing configuration can fail to load',
            body: 'Load settings written by a previous release.',
            path: 'deploy/service/config.yaml',
            line: 80,
            severity: 'medium',
          },
        ],
        candidates: [candidate],
        evidenceOptions: [localFailure, checkSuccess],
        previousCandidates: [previous],
        evidence: {
          policy: { testCommand: [], rules: 'Verify upgrades.' },
          checks: {
            status: 'passed',
            updatedAt: recorded,
            error: 'Provider timed out.',
            refreshErrorAt: '2026-11-19T10:30:00Z',
            runs: [
              {
                name: 'Upstream smoke tests',
                status: 'completed',
                conclusion: 'success',
              },
            ],
          },
          tests: [],
        },
      },
    ],
    budget: { used: 2, resetsAt: '2026-11-20T00:00:00Z' },
  };
  let conflict = true;
  let payload: CandidateDecision | undefined;
  await page.route('**/api/github-review**', async (route) => {
    if (await answerReviewRead(route, snapshot)) return;
    const req = route.request();
    if (req.method() === 'POST' && req.url().endsWith('/review-latest')) {
      const { repository, number, baseSha, headSha, revision } =
        req.postDataJSON();
      expect({ repository, number, baseSha, headSha, revision }).toEqual({
        repository: snapshot.jobs[0].repository,
        number: 174,
        baseSha: snapshot.jobs[0].baseSha,
        headSha: nextHead,
        revision: 4,
      });
      const previousJob = snapshot.jobs[0];
      previousJob.status = 'stale';
      const origin = previousJob.candidates![0].history![0];
      const newHead = 'd'.repeat(40);
      snapshot.jobs.unshift({
        ...previousJob,
        headSha: newHead,
        candidates: [],
        findings: [],
        previousCandidates: [origin],
        status: 'clean',
        evidenceOptions: [
          {
            ...localFailure,
            id: 'test-compatibility-fixed',
            sha: newHead,
            status: 'passed',
            detail: 'Compatibility test passed.',
          },
        ],
      });
      return route.fulfill({
        json: {
          ...snapshot,
          jobs: [],
          selectedReview: {
            repository,
            number,
            baseSha,
            headSha: newHead,
            status: 'clean',
          },
        },
      });
    }
    if (req.method() === 'POST' && req.url().endsWith('/candidate-followup')) {
      const latest = snapshot.jobs[0],
        origin = latest.previousCandidates![0];
      expect(req.postDataJSON()).toEqual({
        repository,
        number: 174,
        baseSha,
        headSha: latest.headSha,
        previousCandidateId: origin.id,
        account,
      });
      latest.followups = [
        {
          ...snapshot.jobs[2].findings![0],
          id: 'follow-174',
          trackId: candidate.trackId,
          index: -1,
          status: 'pending',
          note: '',
          revision: 1,
          evidence: [],
          history: [origin],
          originId: origin.id,
          originHeadSha: origin.headSha,
          originBaseSha: origin.baseSha,
        },
      ];
      return route.fulfill({ json: snapshot });
    }
    if (req.method() === 'POST') {
      expect(new URL(req.url()).pathname).toBe('/api/github-review/candidate');
      const body = req.postDataJSON() as CandidateDecision;
      if (conflict) {
        conflict = false;
        candidate.revision++;
        candidate.note = 'Someone else checked the default values.';
        return route.fulfill({
          status: 409,
          json: { error: 'The candidate decision changed.' },
        });
      }
      payload = body;
      const job = snapshot.jobs.find((j) => j.headSha === body.headSha)!;
      const active = [...(job.candidates ?? []), ...(job.followups ?? [])].find(
        (c) => c.id === body.candidateId,
      )!;
      expect(body.revision).toBe(active.revision);
      Object.assign(active, {
        status: body.status,
        note: body.note,
        revision: active.revision + 1,
        evidence: job.evidenceOptions!.filter((item) =>
          body.evidenceIds.includes(item.id),
        ),
      });
      if (body.previousCandidateId === previous.id) active.history = [previous];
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
  const open = panel.getByRole('button', {
    name: 'Open example/agent-api #174 at aaaaaaaaaaaa',
  });
  await expect(
    panel.getByRole('region', { name: 'Needs action', exact: true }),
  ).toContainText('1 to assess');
  await open.click();
  const findings = panel.getByRole('region', {
    name: 'Local candidate comments',
  });
  const ci = panel.getByRole('region', { name: 'Upstream CI' });
  await showEvidence(panel);
  await expect(ci).toContainText('Showing the last recorded observation.');
  await expect(
    ci.getByText('Upstream smoke tests', { exact: true }),
  ).toBeVisible();
  await panel.getByText('Commits and review rules', { exact: true }).click();
  await expect(panel.getByText('7'.repeat(40), { exact: true })).toBeVisible();
  await findings.getByRole('button', { name: 'Assess candidate' }).click();
  await findings
    .getByRole('combobox', { name: 'Decision', exact: true })
    .selectOption('confirmed');
  await findings
    .getByLabel('Reason or next check')
    .fill(
      'Reproduced with the previous configuration. The defaults still work.',
    );
  await findings
    .getByLabel('Link evidence from this revision')
    .selectOption(localFailure.id);
  await findings
    .getByLabel('Link evidence from this revision')
    .selectOption(checkSuccess.id);
  await findings
    .getByLabel('Track the same issue across revisions')
    .selectOption(previous.id);
  await panel.getByRole('button', { name: '← Pull requests' }).click();
  await open.click();
  await expect(
    findings.getByRole('combobox', { name: 'Decision', exact: true }),
  ).toHaveValue('confirmed');
  await findings.getByRole('button', { name: 'Save assessment' }).click();
  await expect(
    findings.getByText('The saved assessment changed.', { exact: false }),
  ).toBeVisible();
  await expect(
    findings.getByRole('button', { name: 'Save assessment' }),
  ).toBeDisabled();
  await findings
    .getByRole('button', { name: 'Keep my edits on this revision' })
    .click();
  await findings.getByRole('button', { name: 'Save assessment' }).click();
  await expect(
    findings.locator(
      '.github-review-finding-title .github-review-decision-state',
    ),
  ).toHaveText('Confirmed');
  expect(payload).toEqual({
    repository,
    number: 174,
    headSha,
    baseSha,
    account,
    candidateId: candidate.id,
    revision: 2,
    status: 'confirmed',
    note: candidate.note,
    evidenceIds: [localFailure.id, checkSuccess.id],
    previousCandidateId: previous.id,
  });
  await findings.getByText('Candidate evidence', { exact: true }).click();
  await findings.getByText(localFailure.label, { exact: true }).click();
  await expect(
    findings.getByText('required boolean missing', { exact: false }),
  ).toBeVisible();
  await findings.getByText(/Issue history/).click();
  await expect(
    findings.getByText(previous.title, { exact: true }),
  ).toBeVisible();
  await findings.getByText(/Issue history/).click();
  await findings.evaluate((el) => el.scrollIntoView({ block: 'start' }));
  const shot = testInfo.outputPath('candidate-assessment.png');
  await panel.screenshot({ path: shot });
  await testInfo.attach('Local assessment and linked evidence', {
    path: shot,
    contentType: 'image/png',
  });

  const first = snapshot.jobs[0];
  first.status = 'stale';
  const newer = {
    ...candidate,
    id: 'new-candidate-174',
    revision: 1,
    status: 'pending' as const,
    note: '',
    evidence: [],
    history: [
      {
        id: candidate.id,
        title: first.findings![0].title,
        path: first.findings![0].path,
        baseSha,
        headSha,
        status: candidate.status,
        note: candidate.note,
        revision: candidate.revision,
        evidence: candidate.evidence,
      },
    ],
  };
  snapshot.jobs.unshift({
    ...first,
    headSha: nextHead,
    status: 'analyzed',
    candidates: [newer],
    evidenceOptions: [],
    previousCandidates: [],
  });
  await panel.getByRole('button', { name: 'Refresh review status' }).click();
  await expect(
    panel.getByText('This revision is superseded.', { exact: false }),
  ).toBeVisible();
  await expect(
    findings.getByRole('button', { name: 'Edit assessment' }),
  ).toHaveCount(0);
  await panel.getByRole('button', { name: '← Pull requests' }).click();
  await panel
    .getByRole('button', {
      name: 'Open example/agent-api #174 at cccccccccccc',
    })
    .click();
  await expect(
    findings.getByText('Needs verification', { exact: true }),
  ).toBeVisible();
  await findings.getByText('Candidate evidence', { exact: true }).click();
  await findings.getByText(/Issue history/).click();
  await expect(
    findings.getByText(candidate.note, { exact: true }),
  ).toBeVisible();
  await findings.getByRole('button', { name: 'Assess candidate' }).click();
  await findings
    .getByRole('combobox', { name: 'Decision', exact: true })
    .selectOption('false_positive');
  await findings.getByRole('button', { name: 'Save assessment' }).click();
  await expect(
    findings.getByText('False positive', { exact: true }),
  ).toBeVisible();
  await showStageDetails(panel, 'Codex review');
  await panel
    .getByRole('button', { name: 'Review latest commit', exact: true })
    .click();
  await expect(panel.locator('.github-review-pr-header')).toContainText(
    'dddddddddddd',
  );
  await findings.getByText(/Earlier findings on this PR/).click();
  await expect(findings.getByText('Confirmed', { exact: true })).toBeVisible();
  await findings
    .getByRole('button', { name: 'Follow up on this revision' })
    .click();
  await expect(findings).toContainText('Reviewer follow-up');
  await expect(findings).toContainText(
    'Location on original head aaaaaaaaaaaa',
  );
  await findings.getByRole('button', { name: 'Assess candidate' }).click();
  await findings
    .getByRole('combobox', { name: 'Decision', exact: true })
    .selectOption('resolved');
  await findings
    .getByLabel('Link evidence from this revision')
    .selectOption('test-compatibility-fixed');
  await findings.getByRole('button', { name: 'Save assessment' }).click();
  await expect(
    findings.getByText('Resolved on this revision', { exact: true }),
  ).toBeVisible();
  await findings.getByText('Candidate evidence', { exact: true }).click();
  await expect(
    findings.getByRole('group', { name: 'Linked evidence' }),
  ).toContainText('Compatibility test passed.');
  expect(candidate.status).toBe('confirmed');
  expect(snapshot.budget.used).toBe(2);
});

test('orders repository tests and reruns one PR with an auditable selection', async ({
  page,
}, testInfo) => {
  const repository = 'example/agent-api';
  const otherRepository = 'example/docs';
  const headSha = 'a'.repeat(40);
  const baseSha = 'b'.repeat(40);
  const policy = { rules: '', testCommand: ['go', 'test', './sdk/...'] };
  const snapshot: ReviewSnapshot = {
    config: {
      repositoryPolicies: { [repository]: policy },
      repositories: [repository, otherRepository],
      publishRepositories: [],
      enabled: true,
      intervalMinutes: 5,
      dailyLimit: 10,
      revision: 2,
    },
    github: { available: true, connected: true, account: 'reviewer' },
    codex: { available: true, connected: true },
    budget: { used: 1, resetsAt: '2026-11-20T00:00:00Z' },
    jobs: [
      {
        repository,
        number: 174,
        baseSha,
        headSha,
        source: 'repository',
        status: 'analyzed',
        updatedAt: '2026-11-19T12:00:00Z',
        evidence: {
          policy,
          checks: { status: 'passed' },
          tests: [],
          review: {
            status: 'completed',
            authorContext: {
              title: 'Document server deployment',
              description: 'Verify <gateway> readiness.\nThe SDK is unchanged.',
              descriptionTruncated: true,
            },
          },
        },
      },
      {
        repository,
        number: 175,
        baseSha,
        headSha: 'c'.repeat(40),
        source: 'repository',
        status: 'analyzed',
        title: 'Update the server configuration',
        updatedAt: '2026-11-19T13:00:00Z',
        evidence: {
          policy,
          review: { status: 'completed' },
          checks: { status: 'passed' },
          tests: [
            {
              attempt: 1,
              status: 'passed',
              selection: 'automatic',
              selectionBaseSha: 'd'.repeat(40),
              testName: 'SDK',
              selectionReason: 'Matched sdk in the previous comparison.',
              command: policy.testCommand,
              taskId: 'earlier-task',
              attemptId: 'earlier-attempt',
            },
          ],
        },
      },
    ],
  };
  const saves: ReviewConfig[] = [];
  const retries: (ReviewRetry & { attempt: number; testId?: string })[] = [];
  await page.route('**/api/github-review**', async (route) => {
    if (await answerReviewRead(route, snapshot)) return;
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/api/github-review/config') {
      const data = request.postDataJSON() as ReviewConfig;
      saves.push(data);
      snapshot.config = { ...data, revision: data.revision + 1 };
    } else if (path === '/api/github-review/retry-test') {
      const data = request.postDataJSON() as (typeof retries)[number];
      retries.push(data);
      const profiles =
        snapshot.config.repositoryPolicies![repository].testProfiles!;
      const chosen =
        profiles.find((profile) => data.testId === profile.id) ?? profiles[0];
      const skipped = data.number === 174 && !data.testId;
      const job = snapshot.jobs.find((item) => item.number === data.number)!;
      job.evidence!.tests.push({
        attempt: data.attempt + 1,
        status: skipped ? 'not_applicable' : 'passed',
        selection: data.testId ? 'manual' : 'automatic',
        selectionBaseSha: data.baseSha,
        selectionReason: skipped
          ? 'No changed path matches the test profiles.'
          : data.testId
            ? 'Selected for this request; entry file exists in the PR head.'
            : 'Matched deploy/config and found the entry file in the PR head.',
        ...(!skipped
          ? {
              testName: chosen.name,
              testId: chosen.id,
              entryPath: chosen.entryPath,
              command: chosen.command,
              taskId: 'quick-vm-task',
              attemptId: 'vm-attempt',
              checkoutSha: data.headSha,
            }
          : {}),
      });
    } else {
      expect(request.method()).toBe('GET');
    }
    return route.fulfill({ json: snapshot });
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
  await panel.getByRole('tab', { name: 'Settings' }).click();
  await openRepositorySettings(panel, repository);
  await openPolicySection(panel, 'VM tests');
  const setup = panel.getByRole('region', { name: 'Quick tests' });
  const add = setup.getByRole('button', { name: 'Add test profile' });
  const entry = setup.getByLabel('Required entry file');
  const save = panel.getByRole('button', {
    name: 'Save settings',
    exact: true,
  });
  const command = setup.getByRole('textbox', {
    name: 'Test command (one argument per line)',
    exact: true,
  });
  await add.click();
  await setup.getByLabel('Test name').fill('SDK');
  await setup
    .getByLabel('Changed files or directories (one per line)')
    .fill('sdk');
  await expect(command).toHaveValue(policy.testCommand.join('\n'));
  await openRepositorySettings(panel, otherRepository);
  await expect(
    panel.getByRole('heading', { name: otherRepository }),
  ).toBeVisible();
  await save.click();
  await expect(panel.getByRole('heading', { name: repository })).toBeVisible();
  await expect(entry).toBeFocused();
  await expect(setup.getByLabel('Test name')).toHaveValue('SDK');
  await expect(save).toBeInViewport();
  expect(saves).toHaveLength(0);
  await entry.fill('sdk/go.mod');
  await add.click();
  await setup.getByLabel('Test name').fill('Configuration checks');
  await setup
    .getByLabel('Required entry file')
    .fill('deploy/scripts/test_configure.py');
  await setup
    .getByLabel('Changed files or directories (one per line)')
    .fill('deploy/config\ndeploy/scripts');
  await command.fill('python3\ndeploy/scripts/test_configure.py');
  await setup.getByRole('button', { name: 'Move earlier' }).click();
  await expect(setup.getByLabel('Test order').locator('option')).toHaveText([
    '1. Configuration checks',
    '2. SDK',
  ]);
  await setup.evaluate((element) => element.scrollIntoView({ block: 'start' }));
  const settingsShot = testInfo.outputPath('repository-quick-tests.png');
  await panel.screenshot({ path: settingsShot });
  await testInfo.attach('Repository quick tests', {
    path: settingsShot,
    contentType: 'image/png',
  });
  await panel.getByText('Comparison runtimes', { exact: true }).click();
  await panel.getByRole('button', { name: 'Add runtime' }).click();
  await panel.getByLabel('Runtime name', { exact: true }).fill('Guest Python');
  await panel
    .getByLabel('Launcher (one argument per line)')
    .fill('python3\n-c');
  await panel.getByRole('button', { name: 'Save settings' }).click();
  await expect(
    panel.getByText('Settings saved', { exact: true }),
  ).toBeVisible();
  const saved = saves[0].repositoryPolicies![repository];
  expect(saved.comparisonRuntimes).toEqual([
    {
      id: expect.any(String),
      name: 'Guest Python',
      command: ['python3', '-c'],
    },
  ]);
  expect(saved.testCommand).toEqual(policy.testCommand);
  expect(saved.testProfiles).toMatchObject([
    {
      name: 'Configuration checks',
      entryPath: 'deploy/scripts/test_configure.py',
      appliesTo: ['deploy/config', 'deploy/scripts'],
      command: ['python3', 'deploy/scripts/test_configure.py'],
    },
    {
      name: 'SDK',
      entryPath: 'sdk/go.mod',
      appliesTo: ['sdk'],
      command: policy.testCommand,
    },
  ]);
  await panel.getByRole('tab', { name: 'Pull requests' }).click();
  await panel
    .getByRole('button', {
      name: 'Open example/agent-api #174 at aaaaaaaaaaaa',
    })
    .click();
  await showStageDetails(panel, 'Codex review');
  await panel
    .getByText('Author context used for review', { exact: true })
    .click();
  await expect(
    panel.getByText('Verify <gateway> readiness.', { exact: false }),
  ).toBeVisible();
  await expect(
    panel.getByText('The review used an excerpt of the author’s description.'),
  ).toBeVisible();
  const stage = await showStageDetails(panel, 'Local quick test');
  const select = stage.getByLabel('Next test for this PR');
  const auto = stage.getByRole('button', { name: 'Run automatic selection' });
  await auto.click();
  await expect(
    stage.getByText('Not applicable', { exact: true }),
  ).toBeVisible();
  await showStageDetails(panel, 'Local quick test');
  await expect(
    stage.getByText('No changed path matches the test profiles.'),
  ).toBeVisible();
  await expect(stage.getByText('Target aaaaaaaaaaaa · PR head')).toBeVisible();
  await select.selectOption({ label: 'SDK' });
  await stage.getByRole('button', { name: 'Run selected test' }).click();
  await expect(
    stage.getByText('Selected for this PR', { exact: false }),
  ).toContainText('sdk/go.mod');
  await expect(
    stage.getByText('Checkout aaaaaaaaaaaa · PR head'),
  ).toBeVisible();
  await stage.getByText('Test command', { exact: true }).click();
  await expect(
    stage
      .getByRole('group', { name: 'Test command', exact: true })
      .locator('code'),
  ).toHaveText(policy.testCommand);
  await stage.getByText('Attempt 1 · Not applicable').click();
  await expect(
    stage.getByText('No changed path matches the test profiles.'),
  ).toBeVisible();
  await panel.getByRole('button', { name: '← Pull requests' }).click();
  const staleQuickTest = panel.getByRole('button', {
    name: 'Open example/agent-api #175 at cccccccccccc',
  });
  await expect(staleQuickTest).toContainText('Earlier comparison');
  await expect(staleQuickTest).not.toContainText('Quick test: Passed');
  await staleQuickTest.click();
  await showStageDetails(panel, 'Local quick test');
  await expect(select).toHaveValue('');
  await expect(
    stage.getByText('Earlier comparison', { exact: true }),
  ).toBeVisible();
  await expect(
    stage.getByText(
      'Selected against dddddddddddd. Current review base bbbbbbbbbbbb.',
    ),
  ).toBeVisible();
  await auto.click();
  await expect(stage.getByText('Passed', { exact: true })).toBeVisible();
  await showStageDetails(panel, 'Local quick test');
  await expect(
    stage.getByText(
      'Matched deploy/config and found the entry file in the PR head.',
    ),
  ).toBeVisible();
  await expect(stage.getByText('Selection base bbbbbbbbbbbb')).toBeVisible();
  await expect(
    stage.getByText('Attempt 1 · Passed · SDK · Earlier comparison'),
  ).toBeVisible();
  await stage.evaluate((element) => element.scrollIntoView({ block: 'start' }));
  const selectionShot = testInfo.outputPath('quick-test-selection.png');
  await panel.screenshot({ path: selectionShot });
  await testInfo.attach('Quick test selection', {
    path: selectionShot,
    contentType: 'image/png',
  });
  const identity = { repository, number: 174, baseSha, headSha, revision: 3 };
  expect(retries).toEqual([
    { ...identity, attempt: 0 },
    { ...identity, attempt: 1, testId: saved.testProfiles![1].id },
    { ...identity, number: 175, headSha: 'c'.repeat(40), attempt: 1 },
  ]);
  expect(saves).toHaveLength(1);
});
