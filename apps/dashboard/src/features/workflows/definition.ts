import type { AppDefinition } from '@cofy-x/axv-nextstep';
import { deferWindow } from '../../shared/desktop/defer-window';

const Workflows = deferWindow(() =>
  import('./Workflows').then((module) => module.Workflows),
);

export const workflowsApp: AppDefinition = {
  id: 'workflows',
  title: 'Workflows',
  icon: 'checklist',
  defaultPinned: false,
  defaultDesktop: false,
  windowKey: ({ projectId, runId }) =>
    runId ? `run:${runId}` : projectId ? `project:${projectId}` : 'main',
  component: Workflows,
  defaultSize: { width: 980, height: 594 },
  minSize: { width: 315, height: 300 },
};
