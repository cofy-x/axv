import { requestDesktop } from '../../api/desktop';

export interface WorkflowAttention {
  workflowId: string;
  runId: string;
  name: string;
  status: string;
  iteration: number;
  node: string;
  updatedAt: string;
}

export function readWorkflowAttention(signal: AbortSignal) {
  return requestDesktop<{ items: WorkflowAttention[] | null }>(
    '/workflows/attention',
    { signal, cache: 'no-store' },
  );
}
