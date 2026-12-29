import { requestDesktop } from '../../shared/api/desktop';
import { projectsAPI } from '../../shared/domains/projects/api';
import type {
  Action,
  Catalog,
  Definition,
  History,
  ModelSettings,
  Run,
  RunBudget,
  Summary,
  Workflow,
} from './types';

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
  async run(id: string, signal: AbortSignal) {
    const run = await requestDesktop<Run>(
      `/workflows/runs/${encodeURIComponent(id)}`,
      { signal, cache: 'no-store' },
    );
    if (run.id !== id) throw new Error('The requested run identity changed.');
    return run;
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
