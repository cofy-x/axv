import type { Context, Definition, NodeKind, WorkflowNode } from './types';

export const responsibilities: Record<NodeKind, string> = {
  select: 'Select objective',
  work: 'Produce work',
  command: 'Trusted command',
  verify: 'Verify outputs',
  review: 'Independent review',
  retrospective: 'Engineering retrospective',
  improve: 'Improve engineering',
  commit: 'Local commit',
  next: 'Choose next topic',
  handoff: 'Prepare handoff',
};

export const contexts: Record<NodeKind, Context[]> = {
  select: ['fresh'],
  work: ['fresh', 'continue'],
  command: ['fresh'],
  verify: ['verification'],
  review: ['independent', 'blind'],
  retrospective: ['independent', 'fresh'],
  improve: ['fresh'],
  commit: ['continue'],
  next: ['continue'],
  handoff: ['fresh'],
};

const instructions: Record<NodeKind, string> = {
  select:
    'Choose the next useful objective within scope. Check prior work and explain the choice. Stop if there is no suitable work.',
  work: 'Complete the chosen objective while preserving existing interfaces. Report changes and evidence.',
  verify:
    'Check the actual deliverables against the objective, declared criteria and existing behavior. Report any failed checks.',
  review:
    'Assess correctness and compatibility independently. Report findings with evidence, uncertainty and recommended action.',
  retrospective:
    'Prioritize evidence-backed engineering opportunities. Identify workflow friction and propose a concrete prompt change only when justified.',
  improve:
    'Implement only authorized engineering findings. Preserve existing behavior and record the resulting checks.',
  commit: 'Prepare a short commit message for the verified local changes.',
  next: 'Choose the next useful topic or stop when the goal is complete.',
  handoff:
    'Summarize verified outcomes, conventions, compatibility constraints, limitations and the next useful objective for a fresh context.',
  command: '',
};

export function createNode(
  kind: NodeKind,
  index: number,
  nodes: WorkflowNode[],
): WorkflowNode {
  const prior = nodes.slice(0, index);
  let n = 1;
  while (nodes.some((node) => node.id === `${kind}-${n}`)) n++;
  return {
    id: `${kind}-${n}`,
    kind,
    name: responsibilities[kind],
    context: contexts[kind][0],
    from: '',
    prompt: instructions[kind],
    inputs: [],
    outputs: [],
    tools: [],
    criteria: '',
    command: [],
    approval: kind === 'command',
    timeout: 600,
    retries: 0,
    reworkTo: ['verify', 'review', 'command'].includes(kind)
      ? (writers(prior).at(-1)?.id ?? '')
      : '',
  };
}

export function writers(prior: WorkflowNode[]) {
  const last = prior.map((node) => node.kind).lastIndexOf('retrospective');
  return prior
    .slice(last + 1)
    .filter((node) => node.kind === 'work' || node.kind === 'improve');
}

export function manualDefinition(objective: string): Definition {
  const nodes: WorkflowNode[] = [];
  for (const kind of ['work', 'verify', 'handoff'] as const)
    nodes.push(createNode(kind, nodes.length, nodes));
  return {
    name: 'Project development',
    description: '',
    objective,
    scope: '',
    tasks: [],
    nodes,
    limits: {
      iterations: 1,
      seconds: 3600,
      failures: 3,
      consecutive: 2,
      rework: 1,
    },
    engineering: [],
    autoImprove: false,
  };
}

export function moveNode(nodes: WorkflowNode[], index: number, delta: number) {
  const result = nodes.slice();
  const [node] = result.splice(index, 1);
  result.splice(index + delta, 0, node);
  return result;
}

export function isTerminal(status: string) {
  return ['completed', 'cancelled', 'failed', 'stopped'].includes(status);
}

export function label(status: string) {
  return status[0]?.toUpperCase() + status.slice(1).replaceAll('_', ' ');
}

export function statusTone(status: string) {
  if (['completed', 'passed', 'verified'].includes(status)) return 'success';
  if (
    [
      'failed',
      'interrupted',
      'recovery',
      'blocked',
      'changed',
      'missing',
    ].includes(status)
  )
    return 'error';
  if (['approval', 'paused', 'input'].includes(status)) return 'waiting';
  return 'neutral';
}

export function nodeMode(node: WorkflowNode) {
  if (node.kind === 'command') return 'Host command';
  return ['work', 'improve'].includes(node.kind)
    ? 'Project write'
    : 'Read only';
}

export function download(filename: string, contents: string) {
  const link = document.createElement('a');
  const url = URL.createObjectURL(
    new Blob([contents], { type: 'text/plain;charset=utf-8' }),
  );
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function elapsed(start: string, end: string) {
  const ms = Date.parse(end) - Date.parse(start);
  if (!Number.isFinite(ms) || ms < 0) return 'Unavailable';
  if (ms < 1000) return `${ms} ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)} s`;
  return `${Math.floor(ms / 60000)} min ${Math.floor((ms % 60000) / 1000)} s`;
}

export function quantity(value: number, unit: string, plural = unit + 's') {
  return `${value} ${value === 1 ? unit : plural}`;
}
