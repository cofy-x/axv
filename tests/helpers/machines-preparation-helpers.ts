import { creationDefaultsFixture } from './machines-creation-fixture';
import type { Locator, Page, TestInfo } from '@playwright/test';
import type {
  ComputeEnvironment,
  HostInfo,
  PreparationCheck,
  PreparationJob,
  PreparationPlan,
  PreparationRequest,
} from '../../apps/dashboard/src/shared/domains/machines/api';
import { expect, launch } from './helpers';
import { preparationCheckFixture } from './machines-preparation-fixture';

export interface PreparationFixture {
  check: PreparationCheck;
  executablePath?: string;
  hostService?: ComputeEnvironment['hostService'];
  job?: PreparationJob;
  plan?: PreparationPlan;
  runtimeError?: string;
  unavailableProviders?: HostInfo['providers'];
  hostInfo?: Partial<HostInfo>;
  hostError?: 'host_unavailable';
  generation?: number;
  ready: boolean;
  blocked: boolean;
  loseStartResponse: boolean;
  instantCancel?: boolean;
  checks: number;
  writes: { path: string; body: Record<string, unknown>; instance: string }[];
}

export function fixture(platform = 'darwin'): PreparationFixture {
  return {
    check: preparationCheckFixture({
      platform,
      configured: false,
      configurationSource: 'Not configured',
      automaticSetupSupported: platform === 'darwin',
      checks: [
        {
          id: 'platform',
          label: 'Operating system',
          status: 'ready',
          detail:
            platform === 'darwin'
              ? 'macOS ARM64 supports private Lima.'
              : 'Linux uses the administrator-managed Firecracker/KVM service.',
        },
      ],
      ...(platform === 'linux'
        ? { defaults: { hostConfig: '/etc/axv/host.json' } }
        : {}),
    }),
    ready: false,
    blocked: false,
    loseStartResponse: false,
    checks: 0,
    writes: [],
  };
}

export function makePlan(
  state: PreparationFixture,
  request: PreparationRequest,
): PreparationPlan {
  const linux = state.check.platform === 'linux';
  const missingSocket =
    state.blocked &&
    state.check.localService?.status === 'missing' &&
    request.socket === state.check.localService.socket;
  return {
    cacheHome: '/test/shared-cache',
    id: `plan-${state.writes.length}`,
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 3600000).toISOString(),
    platform: state.check.platform,
    arch: state.check.arch,
    provider: linux ? 'firecracker' : 'lima',
    request: linux
      ? {
          storageRoot: '/unused/storage',
          limaHome: '/unused/lima',
          cpus: 4,
          memoryMiB: 4096,
          diskGiB: 80,
          machines: 4,
          ...request,
        }
      : request,
    actions: state.check.configured
      ? ['Verify the saved host identity and start its local VM service.']
      : linux
        ? [
            'Verify local service identity and socket access.',
            'Save this profile’s local connection.',
          ]
        : [
            'Download and verify the pinned private Lima runtime.',
            'Download and verify the Linux cloud image.',
            'Save the selected storage and admission limits.',
            'Start and verify the local VM service.',
          ],
    downloads:
      linux || state.check.configured
        ? []
        : [
            {
              id: 'lima',
              name: 'Lima 2.2.1',
              url: 'https://example.test/lima-2.2.1-Darwin-arm64.tar.gz',
              sha256: 'a'.repeat(64),
              bytes: 25000000,
              cached: false,
            },
            {
              id: 'image',
              name: 'Linux cloud image',
              url: 'https://example.test/linux-cloud.qcow2',
              sha256: 'b'.repeat(64),
              bytes: 0,
              cached: false,
            },
          ],
    checks: [
      {
        id: linux ? 'local_service' : 'service',
        ...(missingSocket && { code: 'missing' }),
        label: linux ? 'Local service connection' : 'Storage and runtime',
        status: state.blocked ? 'blocked' : 'ready',
        detail: missingSocket
          ? 'No listener is present on the selected socket.'
          : state.blocked
            ? 'Permission denied opening the local service socket. Ask the administrator to grant this user access.'
            : 'The reviewed preparation can proceed.',
      },
    ],
    canStart: !state.blocked,
    configPath: '/test/axv/config.json',
    hostConfigPath: '/test/axv/host.json',
    activation: 'ready',
  };
}

export function makeJob(
  state: PreparationFixture,
  body: Record<string, unknown>,
): PreparationJob {
  return {
    id: state.job ? 'job-new-preparation' : 'job-shared-preparation',
    requestId: String(body.requestId),
    planId: state.plan!.id,
    revision: 1,
    status: 'running',
    attempt: 1,
    phase: 'downloads',
    committed: false,
    canCancel: true,
    canRetry: false,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    steps: [
      {
        id: 'download',
        label: 'Download runtime and image',
        status: 'running',
        bytesDone: 4 * 1024 * 1024,
        bytesTotal: 20 * 1024 * 1024,
      },
      { id: 'configuration', label: 'Save configuration', status: 'pending' },
      { id: 'activation', label: 'Verify local VM service', status: 'pending' },
    ],
    plan: state.plan!,
  };
}

export async function host(page: Page, state: PreparationFixture) {
  await page.route('**/api/compute/**', async (route) => {
    const path = new URL(route.request().url()).pathname.replace(
      '/api/compute',
      '',
    );
    const method = route.request().method();
    if (method !== 'GET') {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      state.writes.push({
        path,
        body,
        instance: route.request().headers()['x-axv-instance-id'] || '',
      });
      if (path === '/preparation/plan') {
        state.plan = makePlan(state, body as PreparationRequest);
        await route.fulfill({ json: state.plan });
      } else if (path === '/preparation/jobs') {
        if (!state.job || state.job.planId !== body.planId)
          state.job = makeJob(state, body);
        if (state.instantCancel)
          state.job = {
            ...state.job!,
            status: 'cancelled',
            revision: 2,
            canCancel: false,
          };
        if (state.loseStartResponse) {
          state.loseStartResponse = false;
          await route.abort('failed');
        } else await route.fulfill({ status: 202, json: state.job });
      } else if (path === `/preparation/jobs/${state.job?.id}/retry`) {
        state.job = {
          ...state.job!,
          status: 'running',
          revision: state.job!.revision + 1,
          attempt: state.job!.attempt + 1,
          error: undefined,
          canRetry: false,
          canCancel: !state.job!.committed,
        };
        await route.fulfill({ status: 202, json: state.job });
      } else if (path === `/preparation/jobs/${state.job?.id}/cancel`) {
        state.job = {
          ...state.job!,
          status: 'cancelled',
          revision: state.job!.revision + 1,
          canCancel: false,
        };
        await route.fulfill({ json: state.job });
      } else if (path === '/preparation/disconnect') {
        state.check.configured = false;
        state.ready = false;
        state.hostInfo = undefined;
        state.generation = (state.generation ?? 1) + 1;
        await route.fulfill({ json: { disconnected: true } });
      } else
        throw new Error(`Unexpected preparation mutation ${method} ${path}`);
      return;
    }
    if (
      state.hostError &&
      ['/info', '/machines', '/volumes', '/operations', '/images'].includes(
        path,
      )
    ) {
      await route.fulfill({
        status: 503,
        json: {
          code: state.hostError,
          error: 'The VM service temporarily stopped serving inventory.',
        },
      });
      return;
    }
    let value: unknown;
    if (path === '/preparation/check') {
      state.checks++;
      value = {
        ...state.check,
        ...(state.job &&
        (state.check.configured ||
          !state.job.committed ||
          ['queued', 'running'].includes(state.job.status))
          ? ['queued', 'running'].includes(state.job.status)
            ? { activeJob: state.job }
            : { latestJob: state.job }
          : {}),
      };
    } else if (path === `/preparation/jobs/${state.job?.id}`) value = state.job;
    else if (path === '/environment')
      value = {
        platform: state.check.platform,
        configured: state.check.configured,
        configPath: '/test/axv/config.json',
        profileHome: '/test/axv',
        logPath: '/test/axv/logs/daemon.log',
        executablePath: state.executablePath ?? '/test/bin/axv',
        hostService: state.hostService,
        requiredLimaVersion: '2.2.1',
        automaticSetupSupported: state.check.automaticSetupSupported,
        runtime: {
          state: state.ready
            ? 'ready'
            : state.runtimeError
              ? 'failed'
              : state.check.configured
                ? 'starting'
                : 'not_configured',
          error: state.runtimeError,
          mode: state.check.configured
            ? state.check.platform === 'linux'
              ? 'external'
              : 'managed'
            : 'disabled',
          hostId: state.hostInfo?.hostId,
          generation: state.generation ?? 1,
          readOnly: false,
        },
      } satisfies ComputeEnvironment;
    else if (path === '/info')
      value = {
        configured: state.check.configured,
        defaults: creationDefaultsFixture(
          state.ready ? 'prepared-image' : '',
          state.check.platform === 'linux' ? 'firecracker' : 'lima',
        ),
        hostId: 'host-preparation',
        hostArch: 'arm64',
        providers: state.ready
          ? [
              {
                provider:
                  state.check.platform === 'linux' ? 'firecracker' : 'lima',
                available: true,
                persistentVolumes: true,
                snapshots: false,
                guestExecution: true,
                volumes: true,
                images: true,
                configuration: true,
                forceStop: true,
              },
            ]
          : state.unavailableProviders || [],
        capacity: {
          cpus: 4,
          memoryMiB: 4096,
          diskGiB: 80,
          machines: 4,
          workers: 1,
        },
        images: state.ready
          ? [
              {
                id: 'prepared-image',
                name: 'Prepared Linux',
                provider:
                  state.check.platform === 'linux' ? 'firecracker' : 'lima',
                arch: 'arm64',
                status: 'configured',
              },
            ]
          : [],
        ...state.hostInfo,
      } satisfies HostInfo;
    else if (path === '/machines') value = { machines: [] };
    else if (path === '/volumes') value = { volumes: [] };
    else if (path === '/operations') value = { operations: [] };
    else if (path === '/images')
      value = {
        images: state.ready
          ? [
              {
                id: 'prepared-image',
                name: 'Prepared Linux',
                provider:
                  state.check.platform === 'linux' ? 'firecracker' : 'lima',
                arch: 'arm64',
                status: 'configured',
              },
            ]
          : [],
      };
    else if (path === '/projects') value = { projects: [] };
    else throw new Error(`Unexpected preparation read ${path}`);
    await route.fulfill({ json: value });
  });
  await launch(page, 'machines');
  return page.locator('[data-window-id="machines:main"]');
}

export async function capture(page: Page, info: TestInfo, name: string) {
  const path = info.outputPath(`${name}.png`);
  await page.screenshot({ path });
  await info.attach(name, { path, contentType: 'image/png' });
}

export async function recordCopiedText(page: Page, rejectWrites = false) {
  await page.evaluate((rejectWrites) => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (value: string) => {
          if (rejectWrites)
            throw new DOMException('Clipboard write denied', 'NotAllowedError');
          document.documentElement.dataset.vmClipboard = value;
        },
        readText: async () =>
          document.documentElement.dataset.vmClipboard ?? '',
      },
    });
  }, rejectWrites);
  return page.locator('html');
}

export async function reviewMac(manager: Locator) {
  await manager.getByRole('button', { name: 'Review', exact: true }).click();
  await expect(
    manager.getByRole('heading', { name: 'Review VM preparation' }),
  ).toBeVisible();
}
