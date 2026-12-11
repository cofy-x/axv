import {
  codeEditor,
  editVMFile,
  expectEditorText,
  replaceEditorText,
} from './code-editor-helpers';
import type { Locator, Page } from '@playwright/test';
import { expect, menuItem } from './helpers';
import type {
  VMTaskResult,
  VMTaskSubmission,
} from '../../apps/dashboard/src/shared/domains/projects/vm-task-api';

export const project = {
  id: 'task-project',
  hostId: 'task-host',
  name: 'Task repository',
  kind: 'vm',
  volumeId: 'retained-volume',
  root: 'repo',
  rootIdentity: 'root-one',
  revision: 1,
  createdAt: '2026-10-20T00:00:00Z',
};
export const binding = {
  hostId: project.hostId,
  projectId: project.id,
  projectRevision: 1,
  volumeId: project.volumeId,
  volumeRevision: 2,
  machineId: 'task-vm',
  bootId: 'task-boot',
  instanceId: 'task-guest',
};
export const taskWindowId = `project-files:vm-tasks:${project.hostId}:${project.id}`;

export const tasksWindow = (page: Page) =>
  page.locator(`[data-window-id="${taskWindowId}"]`);

export const filesWindow = (page: Page) =>
  page.locator(
    `[data-window-id="project-files:vm:${project.hostId}:${project.id}"]`,
  );

export const output =
  'Build: 你好🙂\n<script>window.taskLogExecuted=true</script>\n';

export function result(
  id: string,
  command: string,
  status = 'running',
): VMTaskResult {
  const attempt = {
    id: `${id}-attempt-1`,
    taskId: id,
    number: 1,
    binding: { ...binding },
    root: project.root,
    rootIdentity: project.rootIdentity,
    requestId: `${id}-request`,
    status,
    createdAt: project.createdAt,
    logBytes: Buffer.byteLength(output),
    cachedBytes: Buffer.byteLength(output),
    logLimited: false,
    guestFinal: ['succeeded', 'failed', 'cancelled', 'interrupted'].includes(
      status,
    ),
    cancelRequested: false,
  };
  return {
    task: {
      id,
      hostId: project.hostId,
      projectId: project.id,
      requestId: attempt.requestId,
      currentAttemptId: attempt.id,
      createdAt: project.createdAt,
      spec: {
        argv: ['/bin/sh', '-lc', command],
        directory: '',
        limits: {
          timeoutSeconds: 900,
          cpus: 1,
          memoryMiB: 512,
          maxProcesses: 64,
          maxLogBytes: 1 << 20,
        },
      },
    },
    attempt,
    attempts: [attempt],
  };
}

export async function fixture(
  page: Page,
  initial: VMTaskResult[] = [],
  options: { logText?: string; logChunkBytes?: number } = {},
) {
  const values = new Map(initial.map((item) => [item.task.id, item]));
  const taskOutputs = new Map<string, string>();
  const logText = options.logText ?? output;

  function setOutput(taskId: string, text: string) {
    taskOutputs.set(taskId, text);
    const item = values.get(taskId);
    if (item)
      item.attempt.logBytes = item.attempt.cachedBytes =
        Buffer.byteLength(text);
  }

  for (const item of initial) setOutput(item.task.id, logText);
  const submissions: VMTaskSubmission[] = [];
  const cancellations: {
    taskId: string;
    attemptId: string;
    binding: typeof binding;
  }[] = [];
  const retries: VMTaskSubmission[] = [];
  const queriedHosts: string[] = [];
  const logRequests: { taskId: string; offset: number; limit: number }[] = [];
  let reads = 0;
  let bindingReads = 0;
  let offline = false;
  let changedHost = false;
  let loseSubmission = false;
  let loseRetry = false;
  let cancelFailure = false;
  let listWait: Promise<void> | undefined;
  let releaseList: (() => void) | undefined;
  await page.route('**/api/compute/**', async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    const json = (value: unknown, status = 200) =>
      route.fulfill({ status, json: value });
    if (path === '/api/compute/info')
      return json({
        configured: true,
        hostId: project.hostId,
        providers: [],
        images: [],
      });
    if (path === '/api/compute/machines') return json({ machines: [] });
    if (path === '/api/compute/volumes') return json({ volumes: [] });
    if (path === '/api/compute/projects') return json({ projects: [project] });
    if (!path.startsWith(`/api/compute/projects/${project.id}/`))
      return route.continue();
    expect(route.request().headers()['x-axv-host-id']).toBe(project.hostId);
    if (path.endsWith('/binding')) {
      bindingReads++;
      return changedHost
        ? json({ code: 'host_changed', error: 'The VM host changed.' }, 409)
        : json({ project, binding });
    }
    if (path.endsWith('/files/list'))
      return json({
        project,
        binding,
        entries: [
          {
            name: 'main.ts',
            path: 'main.ts',
            kind: 'file',
            size: 8,
            modifiedAt: project.createdAt,
          },
        ],
      });
    if (path.endsWith('/files/read'))
      return json({
        project,
        binding,
        path: 'main.ts',
        content: 'Saved file',
        sha256: 'saved-sha',
        size: 10,
        modifiedAt: project.createdAt,
      });
    reads++;
    queriedHosts.push(route.request().headers()['x-axv-host-id']);
    if (changedHost)
      return json({ code: 'host_changed', error: 'The VM host changed.' }, 409);
    if (offline)
      return json(
        { code: 'unavailable', error: 'Task controller unavailable.' },
        503,
      );
    if (path.includes('/task-requests/')) {
      const requestId = path.split('/').at(-1);
      const found = [...values.values()].find((item) =>
        item.attempts.some((attempt) => attempt.requestId === requestId),
      );
      return found
        ? json({
            ...found,
            attempt: found.attempts.find(
              (attempt) => attempt.requestId === requestId,
            ),
          })
        : json({ code: 'not_found', error: 'Submission not accepted.' }, 404);
    }
    const parts = path.split('/');
    const taskIndex = parts.indexOf('tasks');
    const taskId = parts[taskIndex + 1];
    if (!taskId) {
      if (route.request().method() === 'GET') {
        await listWait;
        return json({ tasks: [...values.values()] });
      }
      const data = route.request().postDataJSON() as VMTaskSubmission;
      submissions.push(data);
      let item = [...values.values()].find(
        (value) => value.task.requestId === data.requestId,
      );
      if (!item) {
        item = result(`task-${values.size + 1}`, data.spec!.argv[2]);
        item.task.requestId = item.attempt.requestId = data.requestId;
        item.task.spec = data.spec!;
        item.attempt.binding = data.binding;
        values.set(item.task.id, item);
        setOutput(item.task.id, logText);
      }
      if (loseSubmission) {
        loseSubmission = false;
        return route.abort('failed');
      }
      return json(item, 202);
    }
    const item = values.get(taskId);
    if (!item)
      return json({ code: 'not_found', error: 'Task not found.' }, 404);
    if (path.endsWith('/retry')) {
      const data = route.request().postDataJSON() as VMTaskSubmission;
      retries.push(data);
      const attempt = {
        ...item.attempt,
        id: `${taskId}-attempt-${item.attempt.number + 1}`,
        number: item.attempt.number + 1,
        binding: data.binding,
        requestId: data.requestId,
        status: 'running',
        guestFinal: false,
        cancelRequested: false,
      };
      item.attempt = attempt;
      item.attempts.push(attempt);
      item.task.currentAttemptId = attempt.id;
      if (loseRetry) {
        loseRetry = false;
        return route.abort('failed');
      }
      return json(item, 202);
    }
    if (path.endsWith('/cancel')) {
      const attemptId = parts[parts.indexOf('attempts') + 1];
      cancellations.push({
        taskId,
        attemptId,
        binding: route.request().postDataJSON().binding,
      });
      if (cancelFailure)
        return json(
          {
            code: 'guest_unavailable',
            error: 'Cancellation could not reach the original VM.',
          },
          503,
        );
      const target = item.attempts.find((attempt) => attempt.id === attemptId)!;
      if (
        !['succeeded', 'failed', 'cancelled', 'interrupted'].includes(
          target.status,
        )
      ) {
        target.status = 'cancelled';
        target.cancelRequested = true;
      }
      return json({ ...item, attempt: target });
    }
    if (path.endsWith('/logs')) {
      const bytes = Buffer.from(taskOutputs.get(taskId) ?? logText);
      const offset = Number(url.searchParams.get('offset'));
      const limit = Number(url.searchParams.get('limit')) || 65536;
      logRequests.push({ taskId, offset, limit });
      const end = Math.min(
        offset + Math.min(limit, options.logChunkBytes ?? 65536),
        bytes.length,
      );
      const attemptId = parts[parts.indexOf('attempts') + 1];
      const attempt = item.attempts.find((value) => value.id === attemptId);
      if (!attempt)
        return json({ code: 'not_found', error: 'Attempt not found.' }, 404);
      return json({
        taskId,
        attemptId,
        status: attempt.status,
        offset,
        nextOffset: end,
        logBytes: bytes.length,
        data: bytes.subarray(offset, end).toString('base64'),
      });
    }
    return json(item);
  });
  return {
    values,
    submissions,
    cancellations,
    retries,
    queriedHosts,
    logRequests,
    setOutput,
    get reads() {
      return reads;
    },
    get bindingReads() {
      return bindingReads;
    },
    offline() {
      offline = true;
    },
    online() {
      offline = false;
    },
    changeHost() {
      changedHost = true;
    },
    loseSubmission() {
      loseSubmission = true;
    },
    loseRetry() {
      loseRetry = true;
    },
    failCancellation() {
      cancelFailure = true;
    },
    pauseList() {
      listWait = new Promise<void>((resolve) => {
        releaseList = resolve;
      });
    },
    resumeList() {
      releaseList?.();
      listWait = undefined;
    },
  };
}

export async function openTasks(page: Page, { fileDraft = true } = {}) {
  await page
    .getByRole('button', { name: 'Workspace menu', exact: true })
    .click();
  await menuItem(page, 'Applications').click();
  await menuItem(page, 'Project Files').click();
  await page
    .locator('[data-window-id="project-files:projects"]')
    .getByRole('tab', { name: 'VM', exact: true })
    .click();
  await page
    .locator('[data-window-id="project-files:projects"]')
    .getByRole('button', { name: /^Task repository ·/ })
    .click();
  const editor = codeEditor(filesWindow(page));
  if (fileDraft) {
    await filesWindow(page)
      .getByRole('button', { name: 'main.ts', exact: true })
      .click();
    await expectEditorText(editor, 'Saved file');
    await editVMFile(filesWindow(page));
    await replaceEditorText(editor, 'Keep unsaved file typing');
  }
  await filesWindow(page)
    .getByRole('button', { name: 'Tasks', exact: true })
    .click();
  await expect(tasksWindow(page)).toBeVisible();
  return codeEditor(filesWindow(page));
}

export async function selectTask(page: Page, command: string | RegExp) {
  const panel = tasksWindow(page);
  await expect(
    panel.getByRole('button', { name: 'New Task', exact: true }),
  ).toBeVisible();
  const back = panel.getByRole('button', {
    name: 'Back to Tasks',
    exact: true,
  });
  const navigation = panel.getByRole('navigation', {
    name: 'Project tasks',
    includeHidden: true,
  });
  const item = navigation.getByRole('button', {
    name: command,
    includeHidden: true,
  });
  await expect(item).toBeAttached();
  if (await back.isVisible()) await back.click();
  await expect(navigation).toBeVisible();
  await item.click();
}

export async function expectSelectedAttempt(panel: Locator, attemptId: string) {
  await expect(
    panel.getByText('Execution details', { exact: true }).locator('..'),
  ).toContainText(attemptId);
  const selector = panel.getByRole('combobox', {
    name: 'Attempt',
    exact: true,
  });
  if (await selector.count()) await expect(selector).toHaveValue(attemptId);
}
