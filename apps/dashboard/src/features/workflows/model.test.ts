import { describe, expect, it } from 'vitest';
import {
  createNode,
  elapsed,
  isTerminal,
  manualDefinition,
  moveNode,
  nodeMode,
  quantity,
  writers,
} from './model';
import { changes } from './Versions';

describe('Workflow drafts', () => {
  it('orders manual work and keeps stable rework identities across moves', () => {
    const { nodes } = manualDefinition('Produce one small improvement.');
    expect(nodes.map((n) => n.kind)).toEqual(['work', 'verify', 'handoff']);
    expect(nodes[1].reworkTo).toBe(nodes[0].id);
    const review = createNode('review', 1, nodes);
    expect(review.context).toBe('independent');
    const result = moveNode([nodes[0], review, ...nodes.slice(1)], 1, 1);
    expect(result.map((n) => n.kind)).toEqual([
      'work',
      'verify',
      'review',
      'handoff',
    ]);
    expect(result[2].reworkTo).toBe(nodes[0].id);
    expect(nodes).toHaveLength(3);
  });
  it('does not suggest rework across the engineering retrospective', () => {
    const prior = manualDefinition('Review').nodes.slice(0, -1);
    prior.push(createNode('retrospective', prior.length, prior));
    expect(writers(prior)).toEqual([]);
    const command = createNode('command', prior.length, prior);
    expect(command.approval).toBe(true);
    expect(command.command).toEqual([]);
    expect(command.reworkTo).toBe('');
    expect(nodeMode(command)).toBe('Host command');
    prior.push(createNode('improve', prior.length, prior));
    expect(writers(prior).map((n) => n.kind)).toEqual(['improve']);
  });
  it('compares edits to just the selected prompt and checks', () => {
    const first = createNode('work', 0, []);
    const second = {
      ...first,
      prompt: 'Revised prompt',
      criteria: 'Preserve public behavior.',
    };
    expect(changes(first, second).map((c) => c.key)).toEqual([
      'prompt',
      'criteria',
    ]);
  });
});

it('reports terminal runs separately from reserved projects', () => {
  for (const status of [
    'recovery',
    'approval',
    'blocked',
    'paused',
    'input',
    'cancelling',
    'running',
  ])
    expect(isTerminal(status)).toBe(false);
  for (const status of ['stopped', 'completed', 'cancelled', 'failed'])
    expect(isTerminal(status)).toBe(true);
});

it('formats measured durations and counts without inventing timing', () => {
  expect(elapsed('2026-01-02T00:00:00Z', '2026-01-02T00:01:06Z')).toBe(
    '1 min 6 s',
  );
  expect(elapsed('2026-01-02T00:00:00Z', '')).toBe('Unavailable');
  expect(quantity(1, 'iteration')).toBe('1 iteration');
  expect(quantity(2, 'retry', 'retries')).toBe('2 retries');
});
