import { preparationCheckFixture } from './machines-preparation-fixture';
import { creationDefaultsFixture } from './machines-creation-fixture';
import type { Locator, Page, TestInfo } from '@playwright/test';
import type {
  ComputeEnvironment,
  HostInfo,
  ImageInfo,
  Machine,
  Operation,
  Volume,
} from '../../apps/dashboard/src/shared/domains/machines/api';
import { expect, launch } from './helpers';

export interface HostFixture {
  environment: ComputeEnvironment;
  check?: Parameters<typeof preparationCheckFixture>[0];
  info: HostInfo;
  machines: Machine[];
  volumes: Volume[];
  images: ImageInfo[];
  operations: Operation[];
  offline: boolean;
  writes: string[];
  guestReads: string[];
  gate?: Promise<void>;
  environmentGate?: Promise<void>;
}

export function fixture(): HostFixture {
  const image: ImageInfo = {
    id: 'configured-linux',
    name: 'Ubuntu LTS',
    provider: 'lima',
    arch: 'arm64',
    status: 'configured',
  };
  const machines: Machine[] = ['Build VM', 'Task VM'].map((name, index) => ({
    id: `vm-experience-${index}`,
    hostId: 'host-experience',
    revision: 1,
    spec: {
      name,
      provider: 'lima',
      imageId: image.id,
      kind: 'development',
      resources: { cpus: 2, memoryMiB: 1024, diskGiB: 8 },
      projectGiB: 4,
      retainVolume: true,
      volumeId: `volume-experience-${index}`,
    },
    desired: index ? 'running' : 'stopped',
    status: index ? 'running' : 'stopped',
    ready: !!index,
    guestState: index ? 'ready' : 'unavailable',
    guestCapabilities: index ? ['exec', 'terminals', 'ssh', 'network'] : [],
    reserved: !!index,
    createdAt: '2026-10-16T00:00:00Z',
    updatedAt: '2026-10-16T00:00:00Z',
  }));
  return {
    environment: {
      platform: 'darwin',
      configured: true,
      configPath: '/test/Team Profile/config.json',
      profileHome: '/test/Team Profile',
      executablePath: '/test/AXV Build/axv',
      requiredLimaVersion: '2.2.1',
      automaticSetupSupported: true,
    },
    info: {
      configured: true,
      defaults: creationDefaultsFixture(image.id),
      hostId: 'host-experience',
      hostArch: 'arm64',
      capacity: {
        cpus: 8,
        memoryMiB: 8192,
        diskGiB: 100,
        machines: 8,
        workers: 2,
      },
      providers: [
        {
          provider: 'lima',
          available: true,
          persistentVolumes: true,
          snapshots: false,
          guestExecution: true,
          volumes: true,
          images: true,
          configuration: true,
          forceStop: true,
        },
      ],
      images: [image],
    },
    machines,
    volumes: machines.map((machine) => ({
      id: machine.spec.volumeId!,
      name: `${machine.spec.name} project`,
      revision: 1,
      provider: 'lima',
      sizeGiB: 4,
      retain: true,
      machineId: machine.id,
      status: 'ready',
    })),
    images: [image],
    operations: [],
    offline: false,
    writes: [],
    guestReads: [],
  };
}

export async function mockHost(page: Page, state: HostFixture) {
  await page.route('**/api/compute/**', async (route) => {
    const path = new URL(route.request().url()).pathname.replace(
      '/api/compute',
      '',
    );
    const method = route.request().method();
    if (method !== 'GET') {
      state.writes.push(`${method} ${path}`);
      await route.fulfill({
        status: 409,
        json: { code: 'unexpected_mutation', error: 'Read-only fixture.' },
      });
      return;
    }
    if (['/environment', '/info', '/preparation/check'].includes(path))
      await state.gate;
    if (path === '/environment') await state.environmentGate;
    if (state.offline && path !== '/environment') {
      await route.fulfill({
        status: 503,
        json: { code: 'host_unavailable', error: 'Fixture host is offline.' },
      });
      return;
    }
    const responses: Record<string, unknown> = {
      '/preparation/check': preparationCheckFixture({
        platform: state.environment.platform,
        configured: state.environment.configured,
        automaticSetupSupported: state.environment.automaticSetupSupported,
        ...state.check,
      }),
      '/environment': state.environment,
      '/info': state.info,
      '/machines': { machines: state.machines },
      '/volumes': { volumes: state.volumes },
      '/images': { images: state.images },
      '/operations': { operations: state.operations },
      '/projects': { projects: [] },
    };
    if (path.endsWith('/guest/terminals')) {
      state.guestReads.push(route.request().headers()['x-axv-host-id']);
      await route.fulfill({ json: { terminals: [] } });
      return;
    }
    if (!(path in responses))
      throw new Error(`Unexpected compute request ${method} ${path}`);
    await route.fulfill({ json: responses[path] });
  });
}

export async function host(page: Page, state: HostFixture) {
  await mockHost(page, state);
  await launch(page, 'machines');
  return page.locator('[data-window-id="machines:main"]');
}

export async function captureSizes(
  page: Page,
  info: TestInfo,
  focus: Locator,
  name: string,
) {
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await focus.scrollIntoViewIfNeeded();
    await expect(focus).toBeVisible();
    const path = info.outputPath(`${name}-${width}.png`);
    await page.screenshot({ path });
    await info.attach(`${name}-${width}`, { path, contentType: 'image/png' });
  }
}
