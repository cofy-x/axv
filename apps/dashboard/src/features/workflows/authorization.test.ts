import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import * as desktop from '../../shared/api/desktop';
import { workflowsAPI } from './api';
import { RunAuthorization } from './authorization';
import { createNode, manualDefinition } from './model';
import type { Attempt, Definition, Run, Workflow } from './types';

function workflow(definition: Definition): Workflow {
  return {
    id: 'flow',
    version: 2,
    projectId: 'project',
    enabled: true,
    archived: false,
    definition,
  };
}

function render(definition: Definition, repair?: Run) {
  return renderToStaticMarkup(
    createElement(RunAuthorization, {
      workflow: workflow(definition),
      repair,
      root: '/project',
      capabilities: ['Host projects only'],
    }),
  );
}

it('separates read-only agent review from automated host tests', () => {
  const definition = manualDefinition('Review a release.');
  definition.limits.seconds = 3662;
  const html = render(definition);
  expect(html).toContain('1 iteration · 1 hour 1 minute 2 seconds total');
  expect(html.match(/Codex default/g)).toHaveLength(1);
  expect(html).toContain('No host commands');
  expect(html).not.toContain('Auto-approve checks');
  expect(html).toContain('Read-only review');
  expect(html).toContain('No commits or pushes');
  expect(html).toContain('Codex may send project data to your provider.');
  expect(html).not.toContain('Approval required');
});

it('keeps agent approvals visible and only lists enabled writers', () => {
  const definition = manualDefinition('Review a guide.');
  const review = createNode('review', 0, []);
  const refine = createNode('improve', 1, [review]);
  definition.nodes = [
    { ...review, name: 'Sign off', approval: true },
    { ...refine, name: 'Refine rules' },
  ];
  const html = render(definition);
  expect(html).toContain('<dt>Approval required</dt><dd>Sign off</dd>');
  expect(html).toContain('<dt>Agent edits</dt><dd>Read-only</dd>');
  expect(html).not.toContain('Refine rules');
  expect(render({ ...definition, engineering: ['P0'] })).toContain(
    'Refine rules (P0)',
  );
});

it('shows one command with both approval points and keeps the full goal available', () => {
  const goal =
    'A long project goal. '.repeat(160) + 'Preserve existing examples.';
  const definition = manualDefinition(goal);
  const test = createNode('command', 1, definition.nodes);
  test.name = 'Check implementation';
  test.command = ['pnpm', 'verify'];
  const html = render({
    ...definition,
    cycle: true,
    localCommit: true,
    model: 'custom-model',
    reasoningEffort: 'high',
    scope: 'Update only the manual.',
    nodes: [
      ...definition.nodes,
      test,
      { ...test, id: 'retest', name: 'Check refinement' },
    ],
    limits: { ...definition.limits, iterations: 2, seconds: 10800 },
  });
  expect(html).toContain('/project');
  expect(html).toContain('custom-model');
  expect(html).toContain('high');
  expect(html).toContain('aria-label="Run budget"');
  expect(html).toContain('Max iterations');
  expect(html).toContain('<option value="2" selected="">2</option>');
  expect(html).toMatch(/<option value="10800" selected="">3h/);
  expect(html).toContain('Shared repairs');
  expect(html).toContain('Verified local commits · No push');
  expect(html).toContain('Check implementation, Check refinement');
  expect(html).toContain('After implementation and refinement');
  expect(html).not.toContain('Runs without approval');
  expect(html).toContain('Auto-approve checks for this run');
  expect(html).not.toMatch(/<input[^>]*\schecked/);
  expect(html).toContain('network and files outside this project');
  expect(html.match(/<pre>/g)).toHaveLength(1);
  expect(html).toContain('[&quot;pnpm&quot;,&quot;verify&quot;]');
  expect(html).toContain('<p>' + goal + '</p>');
  expect(html).toContain('Update only the manual.');
  expect(html).not.toMatch(/<details[^>]*\sopen/);
});

it('preserves distinct arguments and identifies commands allowed without further approval', () => {
  const definition = manualDefinition('Run local checks.');
  const node = createNode('command', 0, []);
  definition.nodes = [
    { ...node, name: 'First', command: ['check', 'two words'] },
    {
      ...node,
      id: 'next',
      name: 'Second',
      command: ['check', 'two', 'words'],
      approval: false,
    },
  ];
  const html = render(definition);
  expect(html).not.toContain('<dt>Model</dt>');
  expect(html).not.toContain('Codex may send');
  expect(html).not.toContain('Auto-approve checks');
  expect(html.match(/<pre>/g)).toHaveLength(2);
  expect(html).toContain('<dt>Approval required</dt><dd>First</dd>');
  expect(html).toContain('Runs without approval · Second');
});

it('explains the repair, counts only remaining topics and requests fresh permission', () => {
  const definition = manualDefinition('Create one example per iteration.');
  definition.cycle = true;
  definition.limits.iterations = 3;
  definition.limits.seconds = 7200;
  const check = createNode('command', 1, definition.nodes);
  check.command = ['test', '-s', 'guide.md'];
  definition.nodes.push(check);
  const repair = {
    id: 'failed-run',
    status: 'failed',
    node: 'Review independently',
    iteration: 2,
    definition,
    iterations: [
      { number: 1, objective: 'Completed topic', attempts: [] },
      {
        number: 2,
        objective: 'Extend the guide',
        attempts: [
          { status: 'failed', error: 'Old issue' } as Attempt,
          {
            status: 'failed',
            result: {
              summary: 'The example skips a required step.',
              findings: [
                { output: 'guide.md', action: 'Show the setup.' },
                { output: 'examples.ts', action: 'Cover both inputs.' },
              ],
            },
          },
        ],
      },
    ],
  } as Run;
  repair.autoChecks = true;
  const html = render(definition, repair);
  expect(html).toContain('Continue iteration 2 · Extend the guide');
  expect(html).toContain('Source run · failed-run');
  expect(html).toContain('must match the failed run');
  expect(html).toContain('Repair and recheck this topic');
  expect(html).toContain('Failed check · 2 findings');
  expect(html).toContain('The example skips a required step.');
  expect(html).toContain('Show the setup.');
  expect(html).toContain('Cover both inputs.');
  expect(html).not.toContain('Old issue');
  expect(html).not.toContain('Completed topic');
  expect(html).toContain('<option value="3" selected="">2</option>');
  expect(html).toContain('<option value="7200" selected="">2h');
  expect(html).not.toContain('<option value="3" selected="">3</option>');
  expect(html).not.toContain('>None</option>');
  expect(html).toContain('Auto-approve checks for this run');
  expect(html).not.toMatch(/<input[^>]*\schecked/);
  expect(html).not.toMatch(/<details[^>]*\sopen/);

  const ordinary = render(definition);
  expect(ordinary).toContain('<option value="3" selected="">3</option>');
  expect(ordinary).not.toContain('Source run');
});

it('uses the prior authorized topic range for renewal and requires a new repair allowance', () => {
  const definition = manualDefinition('Review examples');
  definition.cycle = true;
  definition.limits.rework = 0;
  const html = render(definition, {
    iteration: 3,
    iterations: [],
    definition,
    budget: { iterations: 4, seconds: 60, repairs: 0 },
  } as unknown as Run);
  expect(html).toContain('<option value="3">1</option>');
  expect(html).toContain('<option value="4" selected="">2</option>');
  expect(html).toContain('<option value="1" selected="">1</option>');
  expect(render(definition)).toContain('Stop on the first failed check.');
});

it('links only the explicitly requested repair to the failed run', async () => {
  const request = vi.spyOn(desktop, 'requestDesktop').mockResolvedValue({});
  try {
    const flow = workflow(manualDefinition('Keep examples compatible.'));
    await workflowsAPI.start(flow, 'repair-request', false, 'source-id');
    await workflowsAPI.start(flow, 'ordinary-request', true);
    const bodies = request.mock.calls.map(([, init]) =>
      JSON.parse(String(init?.body)),
    );
    expect(bodies[0]).toEqual({
      id: flow.id,
      version: flow.version,
      requestId: 'repair-request',
      authorize: true,
      autoChecks: false,
      repairOf: 'source-id',
    });
    expect(bodies[1]).not.toHaveProperty('repairOf');
    expect(bodies[1].autoChecks).toBe(true);
  } finally {
    request.mockRestore();
  }
});
