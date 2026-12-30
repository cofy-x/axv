export interface ModelSettings {
  model?: string;
  reasoningEffort?: string;
}

export interface Definition extends ModelSettings {
  name: string;
  description: string;
  objective: string;
  scope: string;
  tasks: string[];
  nodes: WorkflowNode[];
  limits: Limits;
  engineering: string[];
  autoImprove: boolean;
  cycle?: boolean;
  localCommit?: boolean;
}

export interface Limits {
  iterations: number;
  seconds: number;
  failures: number;
  consecutive: number;
  rework: number;
}

export interface RunBudget {
  iterations: number;
  seconds: number;
  repairs: number;
}

export type NodeKind =
  | 'select'
  | 'work'
  | 'verify'
  | 'review'
  | 'retrospective'
  | 'improve'
  | 'commit'
  | 'next'
  | 'handoff'
  | 'command';

export type Context =
  'fresh' | 'continue' | 'independent' | 'blind' | 'verification';

export interface WorkflowNode {
  id: string;
  name: string;
  kind: NodeKind;
  context: Context;
  from: string;
  prompt: string;
  inputs: string[];
  outputs: string[];
  criteria: string;
  command: string[];
  tools: string[];
  approval: boolean;
  timeout: number;
  retries: number;
  reworkTo: string;
}

export interface Workflow {
  id: string;
  projectId: string;
  enabled: boolean;
  archived: boolean;
  version: number;
  definition: Definition;
  latest?: Summary;
}

export interface Version {
  version: number;
  definition: Definition;
  reason: string;
  createdAt: string;
}

export interface Activity {
  attemptId: string;
  lastAt: string;
  kind: 'turn' | 'command' | 'edit' | 'tool' | 'check';
  commands: number;
  edits: number;
  tools: number;
}

export interface Summary {
  activity?: Activity;
  id: string;
  workflowId: string;
  version: number;
  status: string;
  reason: string;
  iteration: number;
  node: string;
  startedAt: string;
  updatedAt: string;
}

export interface Baseline {
  revision: string;
  digest: string;
}

export interface Artifact {
  path: string;
  sha256: string;
  size: number;
}

export interface Finding {
  caseId?: string;
  severity: string;
  evidence: string;
  uncertainty: string;
  action: string;
  output: string;
}

export interface Proposal {
  nodeId: string;
  prompt: string;
  reason: string;
  evidence: string;
}

export interface Result {
  outcome: string;
  summary: string;
  objective: string;
  rationale: string;
  artifacts: string[];
  findings: Finding[];
  next: string;
  proposal?: Proposal;
}

export interface Attempt {
  repair?: 'repair' | 'repeat' | 'change' | 'stalled' | 'exhausted';
  id: string;
  nodeId: string;
  kind: string;
  status: string;
  thread: string;
  prompt: string;
  before: Baseline;
  after: Baseline;
  result: Result;
  artifacts: Artifact[];
  error: string;
  tokens: number;
  startedAt: string;
  endedAt: string;
}

export interface Iteration {
  deferred?: boolean;
  number: number;
  version: number;
  start: Baseline;
  end: Baseline;
  objective: string;
  rationale: string;
  attempts: Attempt[];
  handoff: string;
  nextObjective?: string;
  nextRationale?: string;
  commit?: string;
  proposal?: Proposal;
  decision: string;
  reworks: number;
  attemptCount?: number;
  hasHandoff?: boolean;
  compacted?: boolean;
}

export interface Run extends Summary {
  budget?: RunBudget;
  repairsUsed?: number;
  repairOf?: string;
  canRepair?: boolean;
  projectId: string;
  root: string;
  definition: Definition;
  iterations: Iteration[];
  index: number;
  input: string;
  stop: string;
  failures: number;
  consecutive: number;
  history: string[];
  expected: Baseline;
  retries: number;
  approved: boolean;
  autoChecks?: boolean;
  nextKind: string;
}

export type Action =
  | 'pause'
  | 'resume'
  | 'cancel'
  | 'stop-node'
  | 'stop-iteration'
  | 'approve'
  | 'input'
  | 'retry'
  | 'recover'
  | 'edit-handoff'
  | 'accept'
  | 'reject';

export interface Catalog {
  workflows: Workflow[];
  templates: Definition[];
  capabilities: string[];
}

export interface History {
  versions: Version[];
  runs: Summary[];
}
