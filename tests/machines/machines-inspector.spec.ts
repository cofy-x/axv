import { creationDefaultsFixture } from '../helpers/machines-creation-fixture';
import { refreshMachines } from '../helpers/machines-helpers';
import type { Locator } from '@playwright/test';
import type { Operation } from '../../apps/dashboard/src/shared/domains/machines/api';
import { actionMenu, expect, launch, test } from '../helpers/helpers';
import {
  captureSizes,
  fixture,
  host,
  mockHost,
} from '../helpers/machines-experience-helpers';

test(
  'VM Host shows connection and slot usage for a launcher-managed service',
  { tag: '@vm-ui' },
  async ({ page }, info) => {
    const state = fixture();
    const profileSocket = '/run/profile-vm/control.sock';
    const lockedReason = 'AXV_COMPUTE_SOCKET supplies this connection.';
    state.environment = {
      ...state.environment,
      platform: 'linux',
      configurationSource: 'environment',
      runtime: {
        state: 'ready',
        mode: 'external',
        readOnly: true,
        hostId: state.info.hostId,
        generation: 1,
      },
    };
    state.check = {
      configured: false,
      configurationSource: 'environment',
      lockedReason,
    };
    let releaseEnvironment!: () => void;
    state.environmentGate = new Promise<void>((resolve) => {
      releaseEnvironment = resolve;
    });
    const manager = page.getByRole('region', {
      name: 'Virtual Machines',
      exact: true,
    });
    const setup = manager.getByRole('region', { name: 'VM host', exact: true });
    try {
      await mockHost(page, state);
      await page.reload();
      await launch(page, 'machines');
      await expect(
        setup.getByRole('heading', { name: 'Connecting VM service' }),
      ).toBeVisible();
      await expect(
        setup.getByText('/run/axv-host/control.sock', { exact: true }),
      ).toHaveCount(0);
      for (const name of ['Connect', 'Check connection', 'Edit connection'])
        await expect(
          setup.getByRole('button', { name, exact: true }),
        ).toHaveCount(0);
    } finally {
      releaseEnvironment();
    }
    await expect(
      manager.getByRole('button', { name: 'New VM', exact: true }),
    ).toBeEnabled();
    await expect(
      manager.getByText('Capacity limits', { exact: true }),
    ).toBeHidden();
    await manager.getByRole('button', { name: 'VM Host', exact: true }).click();
    const connected = setup.getByRole('heading', {
      name: 'VM service connected',
    });
    await expect(connected).toBeVisible();
    await expect(setup.getByText('8 GiB', { exact: true })).toBeVisible();
    await expect(setup.getByText('100 GiB', { exact: true })).toBeVisible();
    await expect(setup.getByText('2 of 8 used', { exact: true })).toBeVisible();
    await expect(
      setup.getByText('/run/axv-host/control.sock', { exact: true }),
    ).toHaveCount(0);
    for (const name of ['Connect', 'Check connection', 'Edit connection'])
      await expect(
        setup.getByRole('button', { name, exact: true }),
      ).toHaveCount(0);
    await captureSizes(page, info, connected, 'vm-launcher-connection');

    state.check = {
      ...state.check,
      configured: true,
      defaults: { socket: profileSocket },
    };
    await refreshMachines(page);
    const diagnostics = setup.getByRole('button', { name: 'Diagnostics' });
    await diagnostics.click();
    const dialog = page.getByRole('dialog', { name: 'VM Diagnostics' });
    await expect(dialog.getByText(lockedReason, { exact: true })).toBeVisible();
    await expect(dialog.getByText(profileSocket, { exact: true })).toHaveCount(
      0,
    );
    await dialog.getByText('Environment details', { exact: true }).click();
    await expect(
      dialog.locator('dt:text-is("VMs reserving CPU and memory") + dd'),
    ).toHaveText('1');
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(diagnostics).toBeFocused();
    expect(state.writes).toEqual([]);
  },
);

test(
  'Inspector shows one power state and the action for current guest readiness',
  { tag: '@vm-ui' },
  async ({ page }, info) => {
    const state = fixture();
    const manager = await host(page, state);
    const tile = manager.getByRole('button', {
      name: 'Build VM lima',
      exact: true,
    });
    await expect(tile).toBeVisible();
    const actions = manager.getByRole('group', { name: 'Selected VM actions' });
    await expect(actions).toHaveCount(0);
    await tile.click();
    await expect(
      actions.getByRole('button', { name: 'Start VM', exact: true }),
    ).toBeEnabled();
    await actions.getByRole('button', { name: 'Inspect', exact: true }).click();
    const inspector = page.locator('[data-app-id="machine-inspector"]');
    await expect(inspector).toHaveAttribute(
      'aria-label',
      'Build VM — Inspector',
    );
    await expect(
      inspector.getByRole('heading', { name: 'Stopped', exact: true }),
    ).toBeVisible();
    await expect(inspector.getByText('Build VM', { exact: true })).toHaveCount(
      0,
    );
    await expect(
      inspector.getByText('Stopped', { exact: true }).filter({ visible: true }),
    ).toHaveCount(1);
    await expect(
      inspector.getByText('Configuration', { exact: true }),
    ).toHaveCount(1);
    await expect(inspector.getByText('Provider', { exact: true })).toBeHidden();
    const technical = inspector.locator('summary').filter({
      hasText: /^Technical details$/,
    });
    const vmID = inspector.getByText('VM ID', { exact: true });
    await expect(technical).toHaveClass('ns-disclosure');
    await expect(vmID).toBeHidden();
    await technical.click();
    await expect(vmID).toBeVisible();
    await technical.press('Enter');
    await expect(vmID).toBeHidden();
    await captureSizes(
      page,
      info,
      inspector.getByRole('button', { name: 'Start VM', exact: true }),
      'vm-inspector-stopped',
    );

    const id = await inspector.getAttribute('data-window-id');
    const vm = state.machines[0]!;
    vm.spec.name = 'Renamed VM';
    vm.status = vm.desired = 'running';
    const refresh = inspector.getByRole('button', {
      name: 'Refresh',
      exact: true,
    });
    await refresh.click();
    await expect(inspector).toHaveAttribute(
      'aria-label',
      'Renamed VM — Inspector',
    );
    await expect(inspector).toHaveAttribute('data-window-id', id!);
    await expect(
      inspector.getByText('Waiting for the guest service.', { exact: true }),
    ).toBeVisible();
    await expect(
      inspector.getByRole('button', { name: 'Open Terminal', exact: true }),
    ).toHaveCount(0);
    vm.ready = true;
    vm.guestState = 'ready';
    vm.guestCapabilities = ['terminals'];
    await refresh.click();
    const terminal = inspector.getByRole('button', {
      name: 'Open Terminal',
      exact: true,
    });
    await expect(terminal).toBeEnabled();
    await expect(
      inspector.getByText('Running', { exact: true }).filter({ visible: true }),
    ).toHaveCount(1);
    await expect(
      inspector.getByText('Guest ready', { exact: false }),
    ).toHaveCount(0);
    await captureSizes(page, info, terminal, 'vm-inspector-ready');
    await inspector.getByRole('button', { name: 'Stop', exact: true }).click();
    const stop = page.getByRole('dialog', { name: 'Stop VM?' });
    await expect(stop).toContainText(
      'Guest sessions end. Project data remains on disk.',
    );
    await stop.getByRole('button', { name: 'Cancel', exact: true }).click();
    expect(state.writes).toEqual([]);
  },
);

test('current setup checks override retained inventory after host configuration is removed', async ({
  page,
}) => {
  const state = fixture();
  const manager = await host(page, state);
  const row = manager.getByRole('button', {
    name: 'Build VM lima',
    exact: true,
  });
  await expect(row).toBeVisible();

  state.environment.configured = false;
  state.info = { configured: false, reason: 'No host configured' };
  await refreshMachines(page);
  await expect(row).toBeVisible();
  await expect(manager.getByRole('alert')).toContainText('No host configured');
  await manager.getByRole('button', { name: 'VM Host', exact: true }).click();
  await expect(
    manager.getByRole('heading', { name: 'Enable virtual machines' }),
  ).toBeVisible();
  await expect(
    manager.getByLabel('VM storage directory', { exact: true }),
  ).toHaveValue('/test/axv/compute');
  await expect(
    manager.getByRole('button', { name: 'Review', exact: true }),
  ).toBeEnabled();
  await expect(
    manager.getByText(
      'The existing configuration and storage will be preserved.',
      {
        exact: false,
      },
    ),
  ).toHaveCount(0);
  expect(state.writes).toEqual([]);
});

test('filtering a selected VM disables its actions without choosing another VM', async ({
  page,
}) => {
  const state = fixture();
  const manager = await host(page, state);
  const row = manager.getByRole('button', {
    name: 'Build VM lima',
    exact: true,
  });
  await row.click();
  await expect(
    manager.getByText('Start to use this VM; Inspect to configure it.', {
      exact: true,
    }),
  ).toHaveCount(0);
  await expect(
    manager.getByRole('button', { name: 'Start VM', exact: true }),
  ).toBeEnabled();
  const search = manager.getByLabel('Search VMs', { exact: true });
  await search.fill('Task VM');
  await expect(row).toHaveCount(0);
  await expect(
    manager.getByRole('button', { name: 'Task VM lima', exact: true }),
  ).toHaveAttribute('aria-pressed', 'false');
  for (const name of [
    'Start VM',
    'Inspect',
    'Open Terminal',
    'More VM actions',
  ]) {
    await expect(
      manager.getByRole('button', { name, exact: true }),
    ).toHaveCount(0);
  }
  await search.fill('no matching VM');
  await expect(
    manager.getByRole('heading', { name: 'No VMs match your filters' }),
  ).toBeVisible();
  await expect(
    manager.getByRole('heading', { name: 'No VMs yet' }),
  ).toHaveCount(0);
  await manager.getByRole('button', { name: 'Clear filters' }).click();
  await expect(row).toHaveAttribute('aria-pressed', 'true');
  await manager
    .getByRole('combobox', { name: 'State', exact: true })
    .selectOption('running');
  await expect(row).toHaveCount(0);
  await expect(
    manager.getByRole('button', { name: 'Inspect', exact: true }),
  ).toHaveCount(0);
  await manager
    .getByRole('combobox', { name: 'State', exact: true })
    .selectOption('all');
  await expect(row).toHaveAttribute('aria-pressed', 'true');
  expect(state.writes).toEqual([]);
});

test('Inspector opens project files for its original VM volume', async ({
  page,
}) => {
  const state = fixture();
  const machine = state.machines[1]!;
  machine.guestCapabilities?.push('project-files');
  const manager = await host(page, state);
  await manager
    .getByRole('button', { name: 'Task VM lima', exact: true })
    .click();
  await manager.getByRole('button', { name: 'Inspect', exact: true }).click();
  const inspector = page.getByRole('region', {
    name: 'Task VM — Inspector',
    exact: true,
  });
  await inspector
    .getByRole('button', { name: 'Project Files', exact: true })
    .click();
  const files = page.getByRole('region', {
    name: 'Task VM — Project Files',
    exact: true,
  });
  const open = files.getByRole('button', { name: 'Open', exact: true });
  const openWorkspace = files.getByRole('button', {
    name: 'Open Volume Workspace',
    exact: true,
  });
  await expect(
    files.getByText('Task VM project', { exact: true }),
  ).toBeVisible();
  await expect(open).toBeEnabled();
  await expect(openWorkspace).toBeEnabled();
  await expect(files.getByLabel('Project action')).toBeVisible();

  const volume = state.volumes.find(
    (item) => item.id === machine.spec.volumeId,
  )!;
  volume.machineId = state.machines[0]!.id;
  await files
    .getByRole('button', { name: 'Refresh VM projects', exact: true })
    .click();
  await expect(
    files.getByText('The original VM project volume is unavailable.'),
  ).toBeVisible();
  await expect(open).toBeDisabled();
  await expect(openWorkspace).toHaveCount(0);
  expect(state.writes).toEqual([]);
});

test('an Inspector project chooser rejects a new volume attachment', async ({
  page,
}) => {
  const state = fixture();
  const replacement = state.machines[0]!;
  const original = state.machines[1]!;
  original.guestCapabilities?.push('project-files');
  const volume = state.volumes.find(
    (item) => item.id === original.spec.volumeId,
  )!;
  const project = {
    id: 'existing-project',
    hostId: original.hostId,
    name: 'Existing repo',
    kind: 'vm',
    volumeId: volume.id,
    root: 'repo',
    rootIdentity: 'repo-root',
    revision: 1,
    createdAt: original.createdAt,
  };
  const manager = await host(page, state);
  await page.route('**/api/compute/projects', (route) =>
    route.fulfill({ json: { projects: [project] } }),
  );
  const binding = () => ({
    hostId: project.hostId,
    projectId: project.id,
    projectRevision: project.revision,
    volumeId: volume.id,
    volumeRevision: volume.revision,
    machineId: volume.machineId,
    bootId: `boot-${volume.machineId}`,
    instanceId: `guest-${volume.machineId}`,
  });
  await page.route(
    '**/api/compute/projects/existing-project/binding',
    (route) => route.fulfill({ json: { project, binding: binding() } }),
  );
  const fileTargets: string[] = [];
  await page.route(
    '**/api/compute/projects/existing-project/files/list',
    (route) => {
      fileTargets.push(route.request().postDataJSON().binding.machineId);
      return route.fulfill({
        json: { project, binding: binding(), entries: [] },
      });
    },
  );
  await manager
    .getByRole('button', { name: 'Task VM lima', exact: true })
    .click();
  await manager.getByRole('button', { name: 'Inspect', exact: true }).click();
  const inspector = page.getByRole('region', {
    name: 'Task VM — Inspector',
    exact: true,
  });
  await inspector
    .getByRole('button', { name: 'Project Files', exact: true })
    .click();
  const chooser = page.getByRole('region', {
    name: 'Task VM — Project Files',
    exact: true,
  });
  const open = chooser.getByRole('button', { name: /^Existing repo ·/ });
  await expect(open).toBeEnabled();

  original.spec.volumeId = undefined;
  replacement.spec.volumeId = volume.id;
  replacement.status = replacement.desired = 'running';
  replacement.ready = true;
  replacement.guestState = 'ready';
  replacement.guestCapabilities = ['project-files'];
  volume.machineId = replacement.id;
  volume.revision++;

  await open.click();
  const files = page.getByRole('region', {
    name: 'VM · Existing repo',
    exact: true,
  });
  await expect(files.getByRole('alert')).toContainText(
    'The project volume is unavailable on the original VM.',
  );
  expect(fileTargets).toEqual([]);
});

test('volume deletion leaves a brief confirmation and an Activity record @vm-ui', async ({
  page,
  hasTouch,
}, info) => {
  const state = fixture();
  const provider = state.info.providers![0]!;
  provider.provider = 'firecracker';
  provider.volumes = false;
  provider.images = false;
  state.environment.platform = 'linux';
  state.environment.automaticSetupSupported = false;
  state.info.hostArch = 'amd64';
  const image = state.images[0]!;
  image.provider = 'firecracker';
  image.arch = 'amd64';
  state.info.defaults = creationDefaultsFixture(image.id, 'firecracker');
  state.machines = [];
  const volume = {
    ...state.volumes[0]!,
    name: 'Workshop storage',
    provider: 'firecracker',
    machineId: undefined,
  };
  state.volumes = [volume];
  const operation: Operation = {
    id: 'activity-delete-volume',
    action: 'delete-volume',
    machineId: '',
    volumeId: volume.id,
    status: 'queued',
    createdAt: '2026-10-16T00:02:00Z',
  };
  await page.clock.install();
  const manager = await host(page, state);
  await page.route(`**/api/compute/volumes/${volume.id}/delete`, (route) => {
    expect(route.request().method()).toBe('POST');
    state.operations = [operation];
    return route.fulfill({ status: 202, json: operation });
  });
  const volumes = manager.getByRole('button', { name: 'Volumes', exact: true });
  await volumes.click();
  await actionMenu(
    page,
    manager,
    'Volume actions for Workshop storage',
    'Delete',
    hasTouch,
  );
  await page
    .getByRole('dialog', { name: 'Delete project volume?' })
    .getByRole('button', { name: 'Delete Volume', exact: true })
    .click();
  await expect(manager.getByRole('status')).toContainText(
    'Delete “Workshop storage” · Queued',
  );
  await expect(
    manager.getByRole('button', { name: 'View Activity' }),
  ).toBeVisible();

  state.volumes = [];
  state.operations = [{ ...operation, status: 'succeeded' }];
  const empty = manager.getByRole('heading', {
    name: 'No project volumes yet',
  });
  const confirmation = manager.getByText('Volume deleted.', { exact: true });
  await expect(empty).toBeVisible();
  await expect(confirmation).toBeVisible();
  await expect(
    manager.getByRole('button', { name: 'View Activity' }),
  ).toHaveCount(0);
  await page.clock.fastForward(5000);
  await expect(confirmation).toHaveCount(0);
  await captureSizes(page, info, empty, 'volume-after-delete');

  await manager.getByRole('button', { name: 'Activity', exact: true }).click();
  await expect(
    manager.getByRole('row', { name: /Delete volume.*Succeeded/ }),
  ).toBeVisible();
  await volumes.click();
  await expect(empty).toBeVisible();
  await expect(confirmation).toHaveCount(0);
});

test('confirmed VM removal closes its Inspector and Dock entry @vm-ui', async ({
  page,
  hasTouch,
}, info) => {
  const state = fixture();
  const machine = state.machines[0]!;
  state.machines = [machine];
  const manager = await host(page, state);
  const operation: Operation = {
    id: 'activity-delete-machine',
    machineId: machine.id,
    action: 'delete',
    status: 'queued',
    createdAt: '2026-10-16T00:02:00Z',
  };
  await page.route(`**/api/compute/machines/${machine.id}/actions`, (route) => {
    const { action } = route.request().postDataJSON();
    expect(action).toBe('delete');
    state.operations = [operation];
    return route.fulfill({ status: 202, json: { machine, operation } });
  });
  await manager
    .getByRole('button', { name: 'Build VM lima', exact: true })
    .click();
  await manager.getByRole('button', { name: 'Inspect', exact: true }).click();
  const inspector = page.getByRole('region', {
    name: 'Build VM — Inspector',
    exact: true,
  });
  const dockEntry = page.getByRole('button', { name: /^VM Inspector ·/ });
  await expect(dockEntry).toBeVisible();
  await actionMenu(page, inspector, 'More VM actions', 'Delete', hasTouch);
  await page
    .getByRole('dialog', { name: 'Delete VM?' })
    .getByRole('button', { name: 'Delete VM', exact: true })
    .click();
  await expect(
    inspector.getByRole('heading', { name: 'Deleting…' }),
  ).toBeVisible();

  state.machines = [];
  state.operations = [{ ...operation, status: 'succeeded' }];
  await expect(
    page.locator('[data-app-id="machine-inspector"][data-window-id]'),
  ).toHaveCount(0);
  await expect(dockEntry).toHaveCount(0);
  await expect(manager).toHaveClass(/is-active/);
  const empty = manager.getByRole('heading', { name: 'No VMs yet' });
  await captureSizes(page, info, empty, 'vm-after-delete');
  await manager.getByRole('button', { name: 'Activity', exact: true }).click();
  await expect(
    manager.getByRole('row', { name: /Delete.*Succeeded/ }),
  ).toBeVisible();
});

test('VM Host and tabs preserve mounted volume and image drafts', async ({
  page,
  hasTouch,
}) => {
  const state = fixture();
  const manager = await host(page, state);
  const press = async (control: Locator) => {
    if (hasTouch) await control.tap();
    else await control.click();
  };
  const views = manager.getByRole('group', { name: 'VM views', exact: true });
  const imageView = views.getByRole('button', { name: 'Images', exact: true });
  const volumeView = views.getByRole('button', {
    name: 'Volumes',
    exact: true,
  });
  const environment = manager.getByRole('button', {
    name: 'VM Host',
    exact: true,
  });
  const hostStatus = manager.getByRole('heading', {
    name: 'VM service connected',
    exact: true,
  });
  await press(manager.getByRole('button', { name: 'Volumes', exact: true }));
  await expect(volumeView).toHaveAttribute('aria-pressed', 'true');
  await press(manager.getByRole('button', { name: 'New Volume' }));
  const volume = manager.getByLabel('Volume name', { exact: true });
  await volume.fill('Retained volume draft');
  await volume.evaluate((input) => {
    input.dataset.mountProbe = 'volume';
  });
  await press(manager.getByRole('button', { name: 'Images', exact: true }));
  await expect(imageView).toHaveAttribute('aria-pressed', 'true');
  await expect(volumeView).toHaveAttribute('aria-pressed', 'false');
  await expect(volume).toBeHidden();
  await expect(volume).toHaveCount(1);
  await press(manager.getByRole('button', { name: 'Add Image' }));
  const image = manager.getByLabel('Image name', { exact: true });
  await image.fill('Retained image draft');
  await image.evaluate((input) => {
    input.dataset.mountProbe = 'image';
  });
  await manager
    .getByRole('combobox', { name: 'Source', exact: true })
    .selectOption('file');
  const file = manager.getByLabel('Linux cloud image', { exact: true });
  await file.setInputFiles({
    name: 'draft.qcow2',
    mimeType: 'application/octet-stream',
    buffer: Buffer.from('Not submitted; tests retained file selection only.'),
  });
  await press(environment);
  await expect(hostStatus).toBeVisible();
  await expect(image).toBeHidden();
  await expect(image).not.toBeFocused();
  await expect(image).toHaveCount(1);
  expect(await image.evaluate((input) => !!input.closest('[inert]'))).toBe(
    true,
  );
  await expect(environment).toHaveAttribute('aria-pressed', 'true');
  await expect(views.getByRole('button', { pressed: true })).toHaveCount(1);
  await press(imageView);
  await expect(image).toBeVisible();
  await expect(imageView).toHaveAttribute('aria-pressed', 'true');
  await expect(environment).toHaveAttribute('aria-pressed', 'false');
  await press(environment);
  await press(manager.getByRole('button', { name: 'Images', exact: true }));
  await expect(hostStatus).toHaveCount(0);
  await expect(
    manager.getByRole('button', { name: 'VM Host', exact: true }),
  ).toHaveAttribute('aria-pressed', 'false');
  await expect(image).toHaveValue('Retained image draft');
  await expect(image).toHaveAttribute('data-mount-probe', 'image');
  await expect(file).toHaveValue(/draft\.qcow2$/);
  await press(manager.getByRole('button', { name: 'Volumes', exact: true }));
  await expect(volume).toHaveValue('Retained volume draft');
  await expect(volume).toHaveAttribute('data-mount-probe', 'volume');
  await expect(image).toBeHidden();
  expect(state.writes).toEqual([]);
});
