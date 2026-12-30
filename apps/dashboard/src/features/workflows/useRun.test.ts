import { describe, expect, it, vi } from 'vitest';
import { parseSSEFrames } from './api';
import { createSummarySync, mergeHydratedIterations } from './useRun';
import type { Attempt, Iteration, Run, Summary } from './types';

function makeIteration(number: number, compacted = false): Iteration {
  const base = { revision: 'abc', digest: 'def' };
  return {
    number,
    version: 1,
    start: base,
    end: base,
    objective: `Topic ${number}`,
    rationale: '',
    attempts: compacted ? [] : ([{ id: `a-${number}` }] as Attempt[]),
    handoff: compacted ? '' : `Handoff ${number}`,
    decision: '',
    reworks: 0,
    compacted,
    attemptCount: compacted ? 1 : undefined,
    hasHandoff: compacted ? true : undefined,
  };
}

describe('Workflows SSE and iteration pagination helpers', () => {
  it('parses SSE frames across chunk boundaries and ignores keepalives', () => {
    const first = parseSSEFrames(': keepalive\n\nevent: summary\nda');
    expect(first.frames).toEqual([]);
    const second = parseSSEFrames(
      `${first.rest}ta: {"id":"r1","status":"running"}\r\n\r\nevent: summary\ndata: {"id":"r1","status":"completed"}\n\n`,
    );
    expect(second.frames).toEqual([
      { event: 'summary', data: '{"id":"r1","status":"running"}' },
      { event: 'summary', data: '{"id":"r1","status":"completed"}' },
    ]);
    expect(second.rest).toBe('');
  });

  it('preserves hydrated historical iterations across runLatest refreshes', () => {
    const run = {
      id: 'r1',
      iterations: [makeIteration(1, true), makeIteration(2, false)],
    } as Run;
    const hydrated = new Map<number, Iteration>([[1, makeIteration(1, false)]]);
    const merged = mergeHydratedIterations(run, hydrated);
    expect(merged.iterations[0].compacted).toBe(false);
    expect(merged.iterations[0].handoff).toBe('Handoff 1');
    expect(merged.iterations[0].attempts).toHaveLength(1);
    expect(merged.iterations[1]).toBe(run.iterations[1]);
  });

  it('updates activity in place for matching updatedAt and coalesces concurrent runLatest fetches', async () => {
    let retained: Run = {
      id: 'r1',
      updatedAt: 't1',
      status: 'running',
      iterations: [makeIteration(1)],
    } as Run;
    const resolvers: ((run: Run) => void)[] = [];
    const fetchLatest = vi.fn(
      () =>
        new Promise<Run>((resolve) => {
          resolvers.push(resolve);
        }),
    );
    const onAccept = vi.fn((next: Run) => {
      retained = next;
    });

    const sync = createSummarySync({
      runId: 'r1',
      getRetained: () => retained,
      fetchLatest,
      onAccept,
      isCancelled: () => false,
    });

    const activity = {
      attemptId: 'a1',
      lastAt: '2026-12-29T00:00:01Z',
      kind: 'command' as const,
      commands: 1,
      edits: 0,
      tools: 0,
    };
    sync.handleSummary({ id: 'r1', updatedAt: 't1', activity } as Summary);
    expect(fetchLatest).not.toHaveBeenCalled();
    expect(onAccept).toHaveBeenCalledTimes(1);
    expect(retained.activity).toEqual(activity);

    sync.handleSummary({ id: 'r1', updatedAt: 't2' } as Summary);
    sync.handleSummary({ id: 'r1', updatedAt: 't3' } as Summary);
    expect(fetchLatest).toHaveBeenCalledTimes(1);

    const waitPromise = sync.waitForInFlight();
    resolvers[0]({
      ...retained,
      updatedAt: 't2',
      iterations: [makeIteration(1)],
    });
    await waitPromise;
    await Promise.resolve();
    expect(fetchLatest).toHaveBeenCalledTimes(2);
    resolvers[1]({
      ...retained,
      updatedAt: 't3',
      status: 'completed',
      iterations: [makeIteration(1)],
    });
    await sync.waitForInFlight();
    expect(retained.updatedAt).toBe('t3');
    expect(retained.status).toBe('completed');

    sync.handleSummary({ id: 'r1', updatedAt: 't3' } as Summary);
    expect(fetchLatest).toHaveBeenCalledTimes(2);
  });
});
