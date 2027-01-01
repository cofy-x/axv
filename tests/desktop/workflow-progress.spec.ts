import { createHash } from 'node:crypto';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Catalog } from '../../apps/dashboard/src/features/workflows/types';
import { bounds, choose, expect, routePath, test } from '../helpers/helpers';

test('Cycle reports rework and opens a verified image from the previous handoff', async ({
  page,
  request,
  hasTouch,
}) => {
  // Use a real project download, with a controlled history so the short
  // rework stage cannot finish between opening the window and inspecting it.
  const rootPath = await mkdtemp(join(process.env.TMPDIR!, 'workflow-art-'));
  const image = await readFile('apps/dashboard/public/icons/axv-192.png');
  const path = 'first cover.png';
  await writeFile(join(rootPath, path), image);
  const response = await request.post('/api/projects', {
    headers: { Origin: process.env.E2E_BASE_URL! },
    data: { rootPath },
  });
  expect(response.ok()).toBeTruthy();
  const { project } = await response.json();
  const catalog = (await (
    await request.get('/api/workflows')
  ).json()) as Catalog;
  const definition = catalog.templates.find((item) => item.cycle)!;
  const startedAt = new Date(Date.now() - 20_000).toISOString();
  const latest = {
    id: 'progress',
    status: 'running',
    iteration: 2,
    startedAt,
    updatedAt: startedAt,
  };
  const workflow = {
    id: 'art',
    projectId: project.id,
    enabled: true,
    definition,
    latest,
  };
  const artifact = {
    path,
    size: image.length,
    sha256: createHash('sha256').update(image).digest('hex'),
  };
  const objective = 'Illustrate the second chapter';
  const iterations = [
    {
      number: 1,
      objective: 'Draw the cover',
      nextObjective: objective,
      handoff: 'Continue with the next chapter.',
      attempts: [
        {
          nodeId: 'work',
          status: 'passed',
          artifacts: [artifact],
          result: { summary: 'Created the cover.' },
        },
        { nodeId: 'test', status: 'passed', thread: 'command' },
        { nodeId: 'review', status: 'failed' },
        {
          nodeId: 'work',
          kind: 'rework',
          status: 'passed',
          result: { summary: 'Updated the caption.' },
        },
        { nodeId: 'test', status: 'passed', thread: 'command' },
        {
          nodeId: 'verify',
          status: 'passed',
          result: { summary: 'Verified the revised cover.' },
        },
        { nodeId: 'retest', status: 'passed', thread: 'command' },
        {
          nodeId: 'commit',
          status: 'passed',
          result: { summary: 'Add the illustrated cover' },
        },
      ],
    },
    {
      number: 2,
      objective,
      reworks: 1,
      attempts: [
        {
          nodeId: 'verify',
          status: 'failed',
          result: {
            summary: 'The caption obscures the drawing.',
            findings: [
              {
                output: 'chapter.md',
                action: 'Move the caption below the drawing.',
              },
            ],
          },
        },
        {
          id: 'repair',
          nodeId: 'work',
          status: 'running',
          kind: 'rework',
          startedAt,
        },
      ],
    },
  ];
  await routePath(page, '/api/workflows', (route) =>
    route.fulfill({ json: { ...catalog, workflows: [workflow] } }),
  );
  await routePath(page, '/api/workflows/runs/progress', (route) =>
    route.fulfill({
      json: {
        ...latest,
        projectId: project.id,
        definition,
        iterations,
        index: definition.nodes.findIndex((node) => node.id === 'work'),
      },
    }),
  );
  // A summary-only update must reach the active attempt without a new run revision.
  await routePath(page, '/api/workflows/runs/progress/summary', (route) =>
    route.fulfill({
      json: {
        ...latest,
        activity: {
          attemptId: 'repair',
          kind: 'edit',
          edits: 2,
          commands: 1,
          tools: 0,
          lastAt: startedAt,
        },
      },
    }),
  );

  await choose(
    page
      .locator('[data-app-id="welcome"]')
      .getByRole('button', { name: 'Workflows', exact: true }),
    hasTouch,
  );
  const cycle = page.locator('[data-window-id="workflows:main"]');
  await expect(cycle.locator('.wf-stage-title')).toContainText('Rework 1 of');
  await expect(cycle.locator('.wf-stage-meta')).toContainText('2 edits');
  await choose(cycle.getByText(/1 requested fix ·/), hasTouch);
  await expect(cycle.getByText('chapter.md', { exact: true })).toBeVisible();
  await choose(cycle.getByRole('button', { name: 'View handoff' }), hasTouch);
  const handoff = cycle.getByRole('group', { name: 'Handoff' });
  await expect(handoff).toContainText('3 host checks passed · 1 repair');
  await expect(handoff).toContainText('Add the illustrated cover');
  const preview = handoff.getByRole('button', { name: 'Preview ' + path });
  const thumb = await bounds(preview.locator('img'));
  await choose(preview, hasTouch);
  const dialog = page.getByRole('dialog', { name: 'Artifact preview' });
  const full = dialog.getByRole('img', { name: path });
  await expect(full).toHaveJSProperty('naturalWidth', 192);
  expect((await bounds(full)).width).toBeGreaterThan(thumb.width);
  await choose(dialog.getByRole('button', { name: 'Close' }), hasTouch);
  await expect(dialog).toHaveCount(0);
  await expect(preview).toBeVisible();

  // Leaving the first handoff must not suppress the second when it arrives.
  await choose(cycle.getByRole('button', { name: 'Back to cycle' }), hasTouch);
  await expect(handoff).toHaveCount(0);
  latest.status = 'completed';
  latest.updatedAt = new Date().toISOString();
  Object.assign(iterations[1], {
    handoff: 'The second chapter is ready.',
    nextObjective: 'Draft the index',
    attempts: [
      {
        nodeId: 'handoff',
        status: 'passed',
        result: { summary: 'Published locally.' },
      },
    ],
  });
  await expect(handoff).toContainText('Draft the index');
  await expect(
    handoff.getByRole('combobox', { name: 'Handoff iteration' }),
  ).toHaveValue('2');
});
