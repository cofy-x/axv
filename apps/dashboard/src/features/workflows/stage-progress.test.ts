import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { activityText, elapsed, stageProgress } from './stage-progress';
import { CycleStatus, RunTime, StageProgress } from './StageProgress';
import type { Activity, Attempt, Run } from './types';

const startedAt = '2026-03-05T08:05:00Z';
const now = Date.parse(startedAt);
const activity: Activity = {
  attemptId: 'repair',
  kind: 'command',
  commands: 2,
  edits: 1,
  tools: 0,
  lastAt: startedAt,
};

function setup() {
  const failures = [
    { id: 'first', nodeId: 'verify', status: 'failed', error: 'Old error' },
    {
      id: 'second',
      nodeId: 'review',
      status: 'failed',
      error: 'Incorrect behavior',
      result: {
        findings: [
          { action: 'Cover the boundary case.', output: 'Regression' },
        ],
      },
    },
  ];
  const repair = {
    id: 'repair',
    nodeId: 'work',
    status: 'running',
    startedAt,
    kind: 'rework',
  };
  return {
    status: 'running',
    iteration: 1,
    index: 0,
    startedAt,
    updatedAt: '2026-03-05T09:12:31Z',
    activity,
    definition: {
      cycle: true,
      limits: { rework: 3 },
      nodes: [
        { id: 'work', kind: 'work', name: 'Produce', retries: 2 },
        { id: 'verify', kind: 'verify', name: 'Verify' },
        { id: 'review', kind: 'review', name: 'Review independently' },
      ],
    },
    iterations: [
      {
        number: 1,
        reworks: 2,
        attempts: [
          failures[0],
          { nodeId: 'verify', status: 'passed' },
          failures[1],
          repair,
        ],
      },
    ],
  } as Run;
}

describe('Stage activity', () => {
  it('shows allocation across topics and distinguishes a strategy change from a stall', () => {
    const run = setup();
    run.budget = { iterations: 2, seconds: 14400, repairs: 8 };
    run.repairsUsed = 6;
    expect(stageProgress(run).action).toBe('Rework 6 of 8');
    const attempts = run.iterations[0].attempts;
    attempts[2].repair = 'change';
    expect(stageProgress(run).action).toBe('Changing approach');
    attempts.pop();
    attempts[2].repair = 'stalled';
    run.status = 'input';
    expect(stageProgress(run).title).toBe('Needs input');
    expect(stageProgress(run).stalled).toBe(true);
    run.status = 'completed';
    const html = renderToStaticMarkup(createElement(RunTime, { run }));
    const text = html.replace(/<[^>]+>/g, '');
    expect(text).toContain('Elapsed 1h 7m / 4h');
    expect(text).toContain('Repairs 6 / 8');
    expect(html).toContain('data-tone="warn"');
    run.repairsUsed = 0;
    expect(renderToStaticMarkup(createElement(RunTime, { run }))).not.toContain(
      'data-tone="warn"',
    );
  });

  it('shows the latest requested action and keeps the reviewer visible during recheck', () => {
    const run = setup();
    const html = renderToStaticMarkup(createElement(StageProgress, { run }));
    expect(html).toContain('Rework 2 of 3');
    expect(html).toContain('Cover the boundary case.');
    expect(html).toContain('1 requested fix · Review independently');
    expect(html).not.toContain('Old error');
    const attempts = run.iterations[0].attempts;
    attempts.at(-1)!.status = 'passed';
    run.index = 2;
    attempts.push({
      nodeId: 'review',
      status: 'running',
      kind: 'new',
    } as Attempt);
    expect(stageProgress(run).issue?.id).toBe('second');
    expect(stageProgress(run).activity).toBeUndefined();
    attempts.at(-1)!.status = 'passed';
    expect(stageProgress(run).issue).toBeUndefined();
  });

  it('does not mistake a retry, pause or recovery for a new repair', () => {
    const run = setup();
    run.retries = 1;
    run.iterations[0].attempts.at(-1)!.kind = 'retry';
    expect(stageProgress(run).action).toBe('Retry 1 of 2');
    run.stop = 'pause';
    expect(stageProgress(run).action).toBe('');
    run.status = 'recovery';
    expect(stageProgress(run).active).toBeUndefined();
    expect(stageProgress(run).activity).toBeUndefined();
  });

  it('shows only reported counts and check output with their actual age', () => {
    expect(activityText(activity, now + 64000)).toBe(
      '2 commands · 1 edit · Last command 1m 4s ago',
    );
    expect(
      activityText(
        { ...activity, kind: 'check', commands: 0, edits: 0 },
        now + 2000,
      ),
    ).toBe('Check output 2s ago');
    expect(activityText(activity, now)).toContain('Last command just now');
    expect(elapsed(startedAt, now - 1)).toBe('');
    expect(elapsed('invalid', now)).toBe('');
  });

  it('freezes elapsed time on the last update after completion', () => {
    const run = setup();
    run.status = 'completed';
    run.repairOf = 'source';
    expect(renderToStaticMarkup(createElement(RunTime, { run }))).toContain(
      'Repair run · 1h 7m',
    );
  });

  it('uses distinct semantic tones for cancelled, running, and completed status dots', () => {
    expect(
      renderToStaticMarkup(createElement(CycleStatus, { status: 'cancelled' })),
    ).toContain('data-tone="neutral"');
    expect(
      renderToStaticMarkup(createElement(CycleStatus, { status: 'running' })),
    ).toContain('data-tone="running"');
    expect(
      renderToStaticMarkup(createElement(CycleStatus, { status: 'completed' })),
    ).toContain('data-tone="success"');
  });
});
