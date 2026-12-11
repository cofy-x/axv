import { codeEditor, expectEditorText } from './code-editor-helpers';
import type { Page, Route } from '@playwright/test';
import { expect, menuItem } from './helpers';
import type {
  VMProject,
  VMProjectBinding,
} from '../../apps/dashboard/src/shared/domains/projects/vm-api';

export const project: VMProject = {
  id: 'vm-project-one',
  hostId: 'vm-project-host',
  kind: 'vm',
  name: 'VM repository',
  volumeId: 'project-volume',
  root: 'repo',
  rootIdentity: 'root-identity',
  revision: 1,
  createdAt: '2026-10-19T00:00:00Z',
};
export const originalBinding: VMProjectBinding = {
  hostId: project.hostId,
  projectId: project.id,
  projectRevision: 1,
  volumeId: project.volumeId,
  volumeRevision: 4,
  machineId: 'project-machine',
  bootId: 'original-boot',
  instanceId: 'original-instance',
};
export const browserId = `project-files:vm:${project.hostId}:${project.id}`;

export const browser = (page: Page) =>
  page.locator(`[data-window-id="${browserId}"]`);

export const fileUpdates = (page: Page) =>
  browser(page).getByRole('status', { name: 'VM file updates', exact: true });

export function blocksTabClose(page: Page) {
  return page.evaluate(() => {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  });
}

export async function fixture(
  page: Page,
  registered = true,
  initialContent = 'Original VM file\n',
) {
  let exists = registered;
  let binding = { ...originalBinding };
  const disk = new Map([
    ['main.ts', { content: initialContent, sha256: 'original-sha256' }],
  ]);
  const writes: {
    binding: VMProjectBinding;
    path: string;
    content: string;
    expectedSha256: string;
  }[] = [];
  const registrations: unknown[] = [];
  const fileBindings: VMProjectBinding[] = [];
  const reads: { binding: VMProjectBinding; path: string }[] = [];
  let bindingRequests = 0;
  let stale = false;
  let nextWrite: ((route: Route) => Promise<void>) | undefined;
  let nextRead: ((route: Route) => Promise<void>) | undefined;
  let readFailure: { status: number; code: string; error: string } | null =
    null;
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
    if (path === '/api/compute/machines')
      return json({
        machines: [
          {
            id: originalBinding.machineId,
            hostId: project.hostId,
            spec: {
              name: 'Project VM',
              provider: 'fixture',
              kind: 'development',
              resources: { cpus: 2, memoryMiB: 1024, diskGiB: 8 },
              imageId: 'fixture-image',
              projectGiB: 4,
              retainVolume: true,
            },
            revision: 1,
            desired: 'running',
            status: 'running',
            ready: true,
            guestState: 'ready',
            guestCapabilities: ['project-files'],
            reserved: true,
            createdAt: project.createdAt,
            updatedAt: project.createdAt,
          },
        ],
      });
    if (path === '/api/compute/volumes')
      return json({
        volumes: [
          {
            id: project.volumeId,
            name: 'Retained project',
            revision: originalBinding.volumeRevision,
            provider: 'fixture',
            sizeGiB: 4,
            retain: true,
            machineId: originalBinding.machineId,
            status: 'ready',
          },
        ],
      });
    if (!path.startsWith('/api/compute/projects')) return route.continue();
    expect(route.request().headers()['x-axv-host-id']).toBe(project.hostId);
    if (path === '/api/compute/projects') {
      if (route.request().method() === 'POST') {
        registrations.push(route.request().postDataJSON());
        exists = true;
        return json({ project }, 201);
      }
      return json({ projects: exists ? [project] : [] });
    }
    if (path.endsWith('/binding')) {
      bindingRequests++;
      return json({ project, binding });
    }
    const data = route.request().postDataJSON();
    fileBindings.push(data.binding);
    if (path.endsWith('/read')) reads.push(data);
    if (stale || data.binding.bootId !== binding.bootId)
      return json(
        {
          code: 'binding_changed',
          error: 'The VM project binding changed. Reconnect explicitly.',
        },
        409,
      );
    if (path.endsWith('/list'))
      return json({
        project,
        binding,
        entries: [
          ...Array.from(disk, ([path, file]) => ({
            name: path.slice(path.lastIndexOf('/') + 1),
            path,
            kind: 'file',
            size: file.content.length,
            modifiedAt: project.createdAt,
          })).filter(({ path }) =>
            data.path
              ? path.startsWith(`${data.path}/`) &&
                !path.slice(data.path.length + 1).includes('/')
              : !path.includes('/'),
          ),
          {
            name: 'linked',
            path: 'linked',
            kind: 'symlink',
            size: 0,
            modifiedAt: project.createdAt,
          },
          ...(data.path === ''
            ? [
                {
                  name: 'src',
                  path: 'src',
                  kind: 'folder',
                  size: 0,
                  modifiedAt: project.createdAt,
                },
              ]
            : []),
        ],
      });
    if (path.endsWith('/read')) {
      if (readFailure)
        return json(
          { code: readFailure.code, error: readFailure.error },
          readFailure.status,
        );
      if (nextRead) {
        const handle = nextRead;
        nextRead = undefined;
        return handle(route);
      }
      const file = disk.get(data.path);
      if (!file)
        return json({ code: 'not_found', error: 'The file was removed.' }, 404);
      return json({
        project,
        binding,
        path: data.path,
        ...file,
        size: file.content.length,
        modifiedAt: project.createdAt,
      });
    }
    if (path.endsWith('/write')) {
      writes.push(data);
      if (nextWrite) {
        const handle = nextWrite;
        nextWrite = undefined;
        return handle(route);
      }
      const current = disk.get(data.path);
      if (
        (data.expectedSha256 === '' && current) ||
        (data.expectedSha256 !== '' && data.expectedSha256 !== current?.sha256)
      )
        return json(
          {
            code: 'file_conflict',
            error: 'The file changed since it was read.',
          },
          409,
        );
      const file = {
        content: data.content,
        sha256: `saved-sha256-${writes.length}`,
      };
      disk.set(data.path, file);
      return json({
        project,
        binding,
        path: data.path,
        ...file,
        size: file.content.length,
        modifiedAt: project.createdAt,
      });
    }
    if (path.endsWith('/mkdir'))
      return json({
        project,
        binding,
        name: data.path,
        path: data.path,
        kind: 'folder',
        size: 0,
        modifiedAt: project.createdAt,
      });
    return json({ project });
  });
  return {
    writes,
    registrations,
    fileBindings,
    reads,
    get bindingRequests() {
      return bindingRequests;
    },
    setStale() {
      stale = true;
    },
    replaceVM() {
      stale = false;
      binding = {
        ...originalBinding,
        machineId: 'replacement-machine',
        bootId: 'replacement-boot',
        instanceId: 'replacement-instance',
        volumeRevision: 6,
      };
    },
    conflict() {
      const file = disk.get('main.ts');
      if (!file) throw new Error('Expected the original fixture file.');
      disk.set('main.ts', { ...file, sha256: 'external-sha256' });
    },
    externalWrite(nextContent: string, nextSha256: string) {
      disk.set('main.ts', { content: nextContent, sha256: nextSha256 });
    },
    file(path: string) {
      const file = disk.get(path);
      return file ? { ...file } : undefined;
    },
    removeFile(path: string) {
      disk.delete(path);
    },
    failReads(status: number, code: string, error: string) {
      readFailure = { status, code, error };
    },
    resumeReads() {
      readFailure = null;
    },
    failNextRead(status: number, code: string, error: string) {
      nextRead = (route) => route.fulfill({ status, json: { code, error } });
    },
    delayRead() {
      let release!: () => void;
      let received!: () => void;
      const pending = new Promise<void>((resolve) => {
        received = resolve;
      });
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      nextRead = async (route) => {
        const path = route.request().postDataJSON().path;
        const file = disk.get(path);
        if (!file) throw new Error('Expected a file for the deferred read.');
        const value = {
          project,
          binding: { ...binding },
          path,
          ...file,
          size: file.content.length,
          modifiedAt: project.createdAt,
        };
        received();
        await gate;
        await route.fulfill({ json: value });
      };
      return { pending, release: () => release() };
    },
    delayWrite() {
      let release!: () => void;
      let received!: () => void;
      const pending = new Promise<void>((resolve) => {
        received = resolve;
      });
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      nextWrite = async (route) => {
        received();
        await gate;
        const data = route.request().postDataJSON();
        const file = { content: data.content, sha256: 'delayed-sha256' };
        disk.set(data.path, file);
        await route.fulfill({
          json: {
            project,
            binding,
            path: data.path,
            ...file,
            size: file.content.length,
            modifiedAt: project.createdAt,
          },
        });
      };
      return { pending, release: () => release() };
    },
  };
}

export async function launcher(page: Page) {
  await page
    .getByRole('button', { name: 'Workspace menu', exact: true })
    .click();
  await menuItem(page, 'Applications').click();
  await menuItem(page, 'Project Files').click();
  const projects = page.locator('[data-window-id="project-files:projects"]');
  await projects.getByRole('tab', { name: 'VM', exact: true }).click();
  return projects;
}

export async function openProjectFile(page: Page) {
  const projects = await launcher(page);
  await projects.getByRole('button', { name: /^VM repository ·/ }).click();
  await expect(browser(page)).toBeVisible();
  await browser(page)
    .getByRole('button', { name: 'main.ts', exact: true })
    .click();
  const text = codeEditor(browser(page));
  return text;
}

export async function openProject(page: Page, expected = 'Original VM file\n') {
  const text = await openProjectFile(page);
  await expectEditorText(text, expected);
  return text;
}
