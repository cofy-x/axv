import { createNode, isTerminal } from './model';
import type {
  Definition,
  Iteration,
  Run,
  Workflow,
  WorkflowNode,
} from './types';

// The visible steps group the fixed server stages. Retaining stage IDs keeps
// individual prompts addressable even when a trusted check is inserted.
export const steps = [
  {
    name: 'Implement',
    caption: 'Current topic',
    icon: 'work',
    main: 'work',
    ids: ['select', 'work'],
    description: 'Implementing the selected topic in a fresh context.',
  },
  {
    name: 'Verify & review',
    caption: 'Independent check',
    icon: 'verify',
    main: 'verify',
    ids: ['test', 'verify', 'review'],
    description: 'Check the actual results and review them independently.',
  },
  {
    name: 'Refine rules',
    caption: 'Project knowledge',
    icon: 'rules',
    main: 'improve',
    ids: ['retrospective', 'improve', 'retest', 'recheck'],
    description:
      'Merge useful lessons into existing project rules, then recheck the changes.',
  },
  {
    name: 'Local commit',
    caption: 'Verified changes',
    icon: 'commit',
    main: 'commit',
    ids: ['commit'],
    description: 'Record verified changes locally without pushing.',
  },
  {
    name: 'Next topic',
    caption: 'Same context',
    icon: 'next',
    main: 'next',
    ids: ['next'],
    description:
      'Use this context to choose the next topic and explain why it matters.',
  },
  {
    name: 'Write prompt',
    caption: 'Same context',
    icon: 'prompt',
    main: 'handoff',
    ids: ['handoff'],
    description:
      'Prepare a complete prompt for the next agent in a fresh context.',
  },
] as const;

export function stepIndex(id: string) {
  return steps.findIndex((step) => step.ids.some((key) => key === id));
}

export function cycleSteps(localCommit?: boolean) {
  return steps.map((step) =>
    step.main === 'commit' && !localCommit
      ? {
          ...step,
          name: 'Checkpoint',
          description:
            'Record the verified state and leave changes in the project without committing.',
        }
      : step,
  );
}

export function currentStep(run?: Pick<Run, 'index' | 'definition'>) {
  if (!run) return -1;
  const node = run.definition.nodes[run.index];
  return node ? stepIndex(node.id) : steps.length - 1;
}

export function cycleMode(definition?: Definition, autoChecks = false) {
  const mode = definition?.nodes.some(
    (node) => node.approval && !(autoChecks && node.kind === 'command'),
  )
    ? 'With approvals'
    : 'Automatic';
  return (
    mode + (definition?.localCommit ? ' · Local commits only' : ' · No commits')
  );
}

export function cycleActivity(run: Run) {
  if (
    run.status !== 'running' ||
    run.stop ||
    ['rework', 'retry'].includes(run.nextKind)
  )
    return run.reason;
  const node = run.definition.nodes[run.index];
  if (node?.kind === 'command') return 'Running the host check.';
  if (node?.id === 'select')
    return 'Selecting the first topic for this project.';
  if (node?.id === 'work' && run.iteration > 1)
    return `Using the handoff from iteration ${run.iteration - 1} in a fresh context.`;
  return (
    cycleSteps(run.definition.localCommit)[currentStep(run)]?.description ||
    run.reason
  );
}

export function handoffLabel(
  run: Pick<Run, 'definition' | 'iteration' | 'status' | 'budget'>,
  iteration: Iteration,
) {
  if (iteration.handoff && !iteration.nextObjective) return 'Cycle complete';
  if (iteration.deferred) return 'Next topic · Deferred';
  if (
    iteration.number >=
      (run.budget?.iterations ?? run.definition.limits.iterations) ||
    (isTerminal(run.status) && iteration.number === run.iteration)
  )
    return 'Proposed topic · No further run';
  return `Iteration ${iteration.number + 1} · Fresh context`;
}

export function nodeDisplayName(definition: Definition, node?: WorkflowNode) {
  if (!node) return '';
  if (definition.cycle && !definition.localCommit && node.kind === 'commit')
    return 'Checkpoint';
  return node.name;
}

export function sameDefinition(a?: Definition, b?: Definition) {
  return a === b || (!!a && !!b && JSON.stringify(a) === JSON.stringify(b));
}

export function projectCycles(workflows: Workflow[], projectId: string) {
  return workflows.filter(
    (w) => w.projectId === projectId && w.definition.cycle && !w.archived,
  );
}

export function projectCycle(
  workflows: Workflow[],
  selected: string,
  projectId: string,
) {
  const cycles = projectCycles(workflows, projectId);
  return (
    cycles.find((w) => w.latest && !isTerminal(w.latest.status)) ??
    cycles.find((w) => w.id === selected) ??
    cycles.find((w) => w.enabled) ??
    cycles[0]
  );
}

export function withPrompt(definition: Definition, id: string, prompt: string) {
  return {
    ...definition,
    nodes: definition.nodes.map((n) => (n.id === id ? { ...n, prompt } : n)),
  };
}

// An AI design changes the name and instructions, never the owner's settings.
export function cycleWithDesign(
  current: Definition,
  design: Definition,
  objective: string,
): Definition {
  return {
    ...current,
    name: design.name,
    objective,
    nodes: current.nodes.map((node) => {
      const proposed = design.nodes.find((entry) => entry.id === node.id);
      return node.kind !== 'command' && proposed
        ? { ...node, prompt: proposed.prompt }
        : node;
    }),
  };
}

export function passedAttempt(iteration: Iteration, id: string) {
  return iteration.attempts
    ?.filter((a) => a.nodeId === id && a.status === 'passed')
    .at(-1);
}

export function shouldShowHandoff(
  run: Pick<Run, 'index' | 'definition' | 'status' | 'iterations'>,
) {
  const current = run.iterations.at(-1);
  return (
    !!current &&
    (!!current.handoff ||
      !!current.nextObjective ||
      (!isTerminal(run.status) && currentStep(run) >= 4))
  );
}

export function withTrustedCheck(nodes: WorkflowNode[], enabled: boolean) {
  const stages = nodes.filter((n) => n.kind !== 'command');
  if (!enabled) return stages;
  return stages.flatMap((node, index) => {
    if (node.id !== 'work' && node.id !== 'improve') return [node];
    const id = node.id === 'work' ? 'test' : 'retest';
    const check = nodes.find((n) => n.id === id);
    return [
      node,
      check ?? {
        ...createNode('command', index + 1, stages),
        id,
        name: id === 'test' ? 'Check implementation' : 'Check refinement',
        reworkTo: node.id,
      },
    ];
  });
}

export function updateTrustedCheck(
  nodes: WorkflowNode[],
  patch: Partial<Pick<WorkflowNode, 'command' | 'criteria'>>,
) {
  return nodes.map((n) => (n.kind === 'command' ? { ...n, ...patch } : n));
}
