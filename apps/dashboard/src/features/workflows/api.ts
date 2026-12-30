import { requestDesktop, requestDesktopStream } from '../../shared/api/desktop';
import { projectsAPI } from '../../shared/domains/projects/api';
import type {
  Action,
  Catalog,
  Definition,
  History,
  Iteration,
  ModelSettings,
  Run,
  RunBudget,
  Summary,
  Workflow,
} from './types';

export interface SSEFrame {
  event: string;
  data: string;
}

/** Splits complete SSE frames from a decoded text buffer across chunk boundaries. */
export function parseSSEFrames(buffer: string): {
  frames: SSEFrame[];
  rest: string;
} {
  const normalized = buffer.replaceAll('\r\n', '\n');
  const blocks = normalized.split('\n\n');
  const rest = blocks.pop() ?? '';
  const frames: SSEFrame[] = [];
  for (const block of blocks) {
    let event = 'message';
    const dataLines: string[] = [];
    for (const line of block.split('\n')) {
      if (!line || line.startsWith(':')) continue;
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:'))
        dataLines.push(line.slice(5).trimStart());
    }
    if (dataLines.length > 0)
      frames.push({ event, data: dataLines.join('\n') });
  }
  return { frames, rest };
}

function post<T>(path: string, body: object, signal?: AbortSignal) {
  return requestDesktop<T>(`/workflows${path}`, {
    method: 'POST',
    body: JSON.stringify(body),
    signal,
  });
}

export async function readCatalog(signal: AbortSignal) {
  const [catalog, projects] = await Promise.all([
    requestDesktop<Catalog>('/workflows', { signal, cache: 'no-store' }),
    projectsAPI.list(),
  ]);
  return {
    workflows: catalog.workflows ?? [],
    templates: catalog.templates ?? [],
    capabilities: catalog.capabilities ?? [],
    projects: projects.projects ?? [],
  };
}

export interface SaveRequest {
  id?: string;
  version?: number;
  projectId: string;
  definition: Definition;
  enabled: boolean;
  archived: boolean;
  reason?: string;
}

export interface DesignRequest extends ModelSettings {
  projectId: string;
  goal: string;
  definition?: Definition;
  nodeId?: string;
  feedback?: string;
  cycle?: boolean;
}

export const workflowsAPI = {
  models: (signal: AbortSignal) =>
    requestDesktop<{
      models: { id: string; name: string; efforts: string[] }[];
    }>('/workflows/models', { signal, cache: 'no-store' }),
  project: (id: string, signal: AbortSignal) =>
    requestDesktop<{ canCommit: boolean; reason: string }>(
      `/workflows/projects/${encodeURIComponent(id)}`,
      {
        signal,
        cache: 'no-store',
      },
    ),
  history: (id: string, signal: AbortSignal) =>
    requestDesktop<History>(`/workflows/${encodeURIComponent(id)}`, {
      signal,
      cache: 'no-store',
    }),
  summary: (id: string, signal: AbortSignal) =>
    requestDesktop<Summary>(
      `/workflows/runs/${encodeURIComponent(id)}/summary`,
      { signal, cache: 'no-store' },
    ),
  checkOutput: (runId: string, attemptId: string) =>
    requestDesktop<{ output: string; available: boolean }>(
      `/workflows/runs/${encodeURIComponent(runId)}/attempts/${encodeURIComponent(attemptId)}/output`,
      { cache: 'no-store' },
    ),
  async run(id: string, signal: AbortSignal) {
    const run = await requestDesktop<Run>(
      `/workflows/runs/${encodeURIComponent(id)}`,
      { signal, cache: 'no-store' },
    );
    if (run.id !== id) throw new Error('The requested run identity changed.');
    return run;
  },
  async runLatest(id: string, signal: AbortSignal) {
    const run = await requestDesktop<Run>(
      `/workflows/runs/${encodeURIComponent(id)}?view=latest`,
      { signal, cache: 'no-store' },
    );
    if (run.id !== id) throw new Error('The requested run identity changed.');
    return run;
  },
  iteration: (id: string, number: number, signal?: AbortSignal) =>
    requestDesktop<Iteration>(
      `/workflows/runs/${encodeURIComponent(id)}/iterations/${number}`,
      { signal, cache: 'no-store' },
    ),
  async streamRun(
    id: string,
    signal: AbortSignal,
    onSummary: (summary: Summary) => void,
    onConnected?: () => void,
  ) {
    const response = await requestDesktopStream(
      `/workflows/runs/${encodeURIComponent(id)}/events`,
      { signal, cache: 'no-store', headers: { Accept: 'text/event-stream' } },
    );
    const ct = response.headers.get('content-type') ?? '';
    if (!ct.includes('text/event-stream') || !response.body) {
      throw new Error('Streaming unavailable');
    }
    onConnected?.();
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      while (!signal.aborted) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const { frames, rest } = parseSSEFrames(buffer);
        buffer = rest;
        for (const frame of frames) {
          if (frame.event !== 'summary') continue;
          const summary = JSON.parse(frame.data) as Summary;
          if (summary.id === id) onSummary(summary);
        }
      }
    } finally {
      void reader.cancel().catch(() => {});
    }
  },
  save: ({
    id,
    version,
    projectId,
    definition,
    enabled,
    archived,
    reason,
  }: SaveRequest) =>
    post<Workflow>('', {
      id,
      version,
      projectId,
      definition,
      enabled,
      archived,
      reason,
    }),
  template: ({ id, version }: Workflow) =>
    post<Definition>('/templates', { id, version }),
  portable: (definition: unknown) =>
    post<Definition>('/portable', { definition }),
  design: (request: DesignRequest, signal: AbortSignal) =>
    post<Definition>('/design', request, signal),
  preview: (projectId: string, definition: Definition, nodeId: string) =>
    post<{ prompt: string }>('/preview', { projectId, definition, nodeId }),
  start: (
    { id, version }: Workflow,
    requestId: string,
    autoChecks = false,
    repairOf?: string,
    budget?: RunBudget,
  ) =>
    post<Run>('/start', {
      id,
      version,
      requestId,
      authorize: true,
      autoChecks,
      repairOf,
      budget,
    }),
  artifacts: (id: string, iteration: number) =>
    post<{
      items: { path: string; status: 'verified' | 'missing' | 'changed' }[];
    }>(`/runs/${encodeURIComponent(id)}/artifacts`, { iteration }),
  control: (
    { id, updatedAt }: Run,
    action: Action,
    input?: string,
    iteration?: number,
  ) =>
    post<Run>(`/runs/${encodeURIComponent(id)}`, {
      action,
      input,
      updatedAt,
      iteration,
    }),
};
