import { describe, expect, it } from 'vitest';
import { createNode, manualDefinition } from './model';
import {
  currentStep,
  cycleWithDesign,
  handoffLabel,
  cycleSteps,
  nodeDisplayName,
  projectCycle,
  projectCycles,
  sameDefinition,
  shouldShowHandoff,
  stepIndex,
  updateTrustedCheck,
  withPrompt,
  withTrustedCheck,
} from './cycle-model';
import type {
  Definition,
  Iteration,
  NodeKind,
  Workflow,
  WorkflowNode,
} from './types';

function cycle(): Definition {
  const kinds: NodeKind[] = [
    'select',
    'work',
    'verify',
    'review',
    'retrospective',
    'improve',
    'verify',
    'commit',
    'next',
    'handoff',
  ];
  const nodes: WorkflowNode[] = [];
  for (const [index, kind] of kinds.entries()) {
    const node = createNode(kind, index, nodes);
    node.id = kind === 'verify' && index > 2 ? 'recheck' : kind;
    if (['improve', 'commit', 'next', 'handoff'].includes(kind)) {
      node.context = 'continue';
      node.from = 'work';
    }
    nodes.push(node);
  }
  return {
    ...manualDefinition('Improve project quality.'),
    cycle: true,
    nodes,
  };
}

function iteration(): Iteration {
  const start = { revision: '', digest: '' };
  return {
    number: 1,
    version: 1,
    objective: 'Improve the example',
    rationale: '',
    start,
    end: start,
    attempts: [],
    handoff: '',
    decision: '',
    reworks: 0,
  };
}

describe('Project cycle', () => {
  it('resets stale AI instructions on a goal change without losing the model or host check', () => {
    const template = cycle();
    const current = {
      ...template,
      model: 'example',
      reasoningEffort: 'high',
      localCommit: true,
      nodes: withTrustedCheck(template.nodes, true),
    };
    const design = withPrompt(template, 'work', 'Improve the old goal.');
    const proposed = cycleWithDesign(current, design, 'First goal');
    expect(proposed.nodes[1].prompt).toBe('Improve the old goal.');
    expect(cycleWithDesign(proposed, template, 'New goal')).toEqual({
      ...current,
      objective: 'New goal',
    });
  });
  it('keeps optional checks grouped in the same six steps', () => {
    const definition = cycle();
    expect(cycleSteps(false)[3].name).toBe('Checkpoint');
    expect(cycleSteps(true)[3].name).toBe('Local commit');
    expect(definition.nodes.map((n) => stepIndex(n.id))).toEqual([
      0, 0, 1, 1, 2, 2, 2, 3, 4, 5,
    ]);
    const checked = withTrustedCheck(definition.nodes, true);
    expect(checked.map((n) => stepIndex(n.id))).toEqual([
      0, 0, 1, 1, 1, 2, 2, 2, 2, 3, 4, 5,
    ]);
    expect(checked[2]).toMatchObject({
      id: 'test',
      approval: true,
      context: 'fresh',
      reworkTo: 'work',
    });
    expect(checked[7]).toMatchObject({
      id: 'retest',
      approval: true,
      context: 'fresh',
      reworkTo: 'improve',
    });
    const patch = {
      command: ['python3', '-B', 'test_examples.py'],
      criteria: 'Compare all examples.',
    };
    const updated = updateTrustedCheck(checked, patch);
    expect(updated[2]).toMatchObject(patch);
    expect(updated[7]).toMatchObject(patch);
    expect(withTrustedCheck(updated, false)).toEqual(definition.nodes);
  });

  it('applies only the reviewed prompt and preserves existing checks and permissions', () => {
    const definition = cycle();
    definition.localCommit = true;
    definition.nodes = withTrustedCheck(definition.nodes, true);
    const updated = withPrompt(
      definition,
      'recheck',
      'Recheck the actual data formats.',
    );
    expect(updated.nodes[8]).toEqual({
      ...definition.nodes[8],
      prompt: 'Recheck the actual data formats.',
    });
    expect(updated.nodes[8].prompt).not.toBe(definition.nodes[8].prompt);
    expect(withPrompt(updated, 'recheck', definition.nodes[8].prompt)).toEqual(
      definition,
    );
  });

  it('selects active runs for the registered project before other saved cycles', () => {
    const idle: Workflow = {
      id: 'idle',
      definition: cycle(),
      projectId: 'host',
      enabled: true,
      archived: false,
      version: 1,
    };
    const running: Workflow = {
      ...idle,
      id: 'running',
      latest: {
        id: 'run',
        workflowId: 'running',
        iteration: 1,
        node: 'work',
        reason: '',
        version: 1,
        status: 'running',
        startedAt: '',
        updatedAt: '',
      },
    };
    const list = [
      { ...idle, id: 'old', archived: true },
      { ...idle, id: 'custom', definition: manualDefinition('Audit') },
      idle,
      running,
    ];
    expect(projectCycle(list, 'idle', 'host')).toBe(running);
    expect(projectCycle(list, 'running', 'other')).toBeUndefined();
    expect(projectCycle(list.slice(0, -1), 'old', 'host')).toBe(idle);
    expect(projectCycle(list.slice(0, 2), 'custom', 'host')).toBeUndefined();
  });

  it('distinguishes the final proposal from an authorized next iteration', () => {
    const definition = cycle();
    definition.limits.iterations = 2;
    const run = { definition, status: 'running', iteration: 2 };
    const first = {
      ...iteration(),
      handoff: 'Continue',
      nextObjective: 'Second',
    };
    const second = { ...iteration(), number: 2 };
    expect(handoffLabel(run, first)).toBe('Iteration 2 · Fresh context');
    expect(handoffLabel(run, second)).toBe('Proposed topic · No further run');
    expect(
      handoffLabel(
        { ...run, budget: { iterations: 3, seconds: 3600, repairs: 4 } },
        second,
      ),
    ).toBe('Iteration 3 · Fresh context');
    expect(handoffLabel(run, { ...first, deferred: true })).toBe(
      'Next topic · Deferred',
    );
    run.status = 'completed';
    expect(handoffLabel(run, first)).toBe('Iteration 2 · Fresh context');
    expect(handoffLabel(run, { ...second, handoff: 'Done' })).toBe(
      'Cycle complete',
    );
    expect(handoffLabel({ ...run, iteration: 1 }, first)).toBe(
      'Proposed topic · No further run',
    );
  });

  it('shows the handoff through the boundary and returns to implementation in a fresh context', () => {
    const definition = cycle();
    const run = {
      definition,
      status: 'running',
      index: 7,
      iterations: [iteration()],
    };
    expect(currentStep(run)).toBe(3);
    expect(shouldShowHandoff(run)).toBe(false);
    run.index++;
    expect(shouldShowHandoff(run)).toBe(true);
    run.index++;
    expect(shouldShowHandoff(run)).toBe(true);
    run.index++;
    run.status = 'completed';
    run.iterations[0].handoff =
      'Read the prior examples before choosing a format.';
    expect(shouldShowHandoff(run)).toBe(true);
    run.iterations.push({ ...iteration(), number: 2 });
    run.index = 1;
    run.status = 'running';
    expect(currentStep(run)).toBe(0);
    expect(shouldShowHandoff(run)).toBe(false);
  });

  it('normalizes commit label, compares definitions by value, and lists project cycles', () => {
    const def = cycle();
    const commitNode = def.nodes.find((n) => n.kind === 'commit')!;
    expect(nodeDisplayName(def, commitNode)).toBe('Checkpoint');
    expect(nodeDisplayName({ ...def, localCommit: true }, commitNode)).toBe(
      'Local commit',
    );
    expect(sameDefinition(def, { ...def, nodes: def.nodes.slice() })).toBe(
      true,
    );
    expect(sameDefinition(def, { ...def, objective: 'Different' })).toBe(false);
    const list: Workflow[] = [
      {
        id: 'c1',
        definition: def,
        projectId: 'p1',
        enabled: true,
        archived: false,
        version: 1,
      },
      {
        id: 'c2',
        definition: def,
        projectId: 'p1',
        enabled: true,
        archived: false,
        version: 1,
      },
      {
        id: 'c3',
        definition: def,
        projectId: 'p1',
        enabled: true,
        archived: true,
        version: 1,
      },
    ];
    expect(projectCycles(list, 'p1').map((w) => w.id)).toEqual(['c1', 'c2']);
  });
});
