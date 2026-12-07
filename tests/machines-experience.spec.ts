import { creationDefaultsFixture } from './machines-creation-fixture';
import { refreshMachines } from './machines-helpers';
import type { Volume } from '../apps/dashboard/src/features/machines/api';
import { actionMenu, bounds, expect, launch, menuItem, test } from './helpers';
import {
  captureSizes,
  fixture,
  host,
  mockHost,
} from './machines-experience-helpers';

test('delayed discovery leads to platform-specific setup without showing premature setup', async ({
  page,
}, info) => {
  const state = fixture();
  state.environment.configured = false;
  state.info = { configured: false };
  let release = () => {};
  state.gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const manager = await host(page, state);
  try {
    await expect(
      manager.getByRole('heading', { name: 'Checking VM availability' }),
    ).toBeVisible();
    await expect(
      manager.getByRole('heading', { name: 'Enable virtual machines' }),
    ).toHaveCount(0);
    await expect(
      manager.getByRole('button', { name: 'Copy setup command' }),
    ).toHaveCount(0);
    await expect(
      manager.getByRole('button', { name: 'New VM', exact: true }),
    ).toHaveCount(0);
  } finally {
    release();
  }
  const heading = manager.getByRole('heading', {
    name: 'Enable virtual machines',
  });
  await expect(heading).toBeVisible();
  await expect(
    manager.getByLabel('VM storage directory', { exact: true }),
  ).toHaveValue('/test/axv/compute');
  await expect(
    manager.getByRole('button', { name: 'Review', exact: true }),
  ).toBeEnabled();
  await captureSizes(page, info, heading, 'vm-setup');

  await expect(manager.getByRole('button', { name: 'This Mac' })).toHaveCount(
    0,
  );
  await expect(
    manager.getByRole('button', { name: 'Existing host' }),
  ).toHaveCount(0);
  await expect(
    manager.getByLabel('Host socket path', { exact: true }),
  ).toHaveCount(0);

  state.environment = {
    ...state.environment,
    platform: 'linux',
    automaticSetupSupported: false,
    executablePath: '/temporary/build/server',
  };
  await refreshMachines(page);
  const linuxHeading = manager.getByRole('heading', {
    name: 'Connect VM service',
    exact: true,
  });
  await expect(linuxHeading).toBeVisible();
  await expect(manager.getByRole('button', { name: 'This Mac' })).toHaveCount(
    0,
  );
  await expect(
    manager.getByRole('button', { name: 'Existing host' }),
  ).toHaveCount(0);
  await expect(
    manager.getByLabel('Host socket path', { exact: true }),
  ).toHaveCount(0);
  await expect(
    manager.getByText('/run/axv-host/control.sock', { exact: true }),
  ).toBeVisible();
  await expect(
    manager.getByRole('button', { name: 'Edit connection', exact: true }),
  ).toBeVisible();
  await expect(
    manager.getByRole('button', { name: 'Check connection', exact: true }),
  ).toBeEnabled();

  await captureSizes(page, info, linuxHeading, 'vm-linux-setup');

  state.environment = {
    ...state.environment,
    platform: 'windows',
  };
  await refreshMachines(page);
  await expect(
    manager.getByText('VM hosting requires macOS or Linux.', {
      exact: false,
    }),
  ).toBeVisible();
  await expect(
    manager.getByRole('button', { name: 'Copy setup command' }),
  ).toHaveCount(0);
  expect(state.writes).toEqual([]);
});

test(
  'empty hosts distinguish unavailable providers, missing images and configured images',
  { tag: '@vm-ui' },
  async ({ page }, info) => {
    const state = fixture();
    const image = state.images[0]!;
    state.machines = [];
    state.volumes = [];
    state.images = [];
    state.info.images = [];
    state.info.providers![0]!.available = false;
    state.info.providers![0]!.reason = 'Install the required Lima release.';
    const manager = await host(page, state);
    const newVM = manager.getByRole('button', { name: 'New VM', exact: true });
    await expect(
      manager.getByRole('heading', { name: 'VM provider unavailable' }),
    ).toBeVisible();
    await expect(newVM).toBeDisabled();
    await expect(newVM).not.toHaveClass(/\bns-default\b/);
    await manager.getByRole('button', { name: 'View environment' }).click();
    await expect(
      manager.getByText('Install the required Lima release.', {
        exact: false,
      }),
    ).toBeVisible();
    await manager.getByRole('button', { name: 'VMs', exact: true }).click();

    state.info.providers![0]!.available = true;
    state.info.providers![0]!.reason = undefined;
    await refreshMachines(page);
    await expect(newVM).toBeDisabled();
    await manager.getByRole('button', { name: 'Open Images' }).click();
    await expect(
      manager.getByText(
        'No registered images. Add a verified Linux cloud image.',
      ),
    ).toBeVisible();
    await expect(
      manager.getByRole('button', { name: 'Add Image' }),
    ).toBeEnabled();
    await manager
      .getByRole('button', { name: 'Activity', exact: true })
      .click();
    await expect(
      manager.getByRole('cell', { name: 'No activity yet.', exact: true }),
    ).toBeVisible();

    state.images = [image];
    state.info.images = [image];
    await refreshMachines(page);
    await manager.getByRole('button', { name: 'VMs', exact: true }).click();
    const empty = manager.getByRole('heading', { name: 'No VMs yet' });
    await expect(empty).toBeVisible();
    await expect(manager.getByText(/Choose New VM to select/)).toHaveCount(0);
    await expect(newVM).toHaveCount(1);
    await expect(newVM).toBeEnabled();
    await expect(newVM).toHaveClass(/\bns-default\b/);
    expect((await bounds(empty)).x).toBeCloseTo((await bounds(newVM)).x);
    await captureSizes(page, info, empty, 'vm-empty-state');

    await manager.getByRole('button', { name: 'Volumes', exact: true }).click();
    const emptyVolumes = manager.getByRole('heading', {
      name: 'No project volumes yet',
    });
    const newVolume = manager.getByRole('button', {
      name: 'New Volume',
      exact: true,
    });
    await expect(emptyVolumes).toBeVisible();
    await expect(newVolume).toBeEnabled();
    await expect(newVM).not.toHaveClass(/\bns-default\b/);
    await expect(
      manager.getByText('Create a VM to add a project volume.'),
    ).toHaveCount(0);
    expect((await bounds(emptyVolumes)).x).toBeCloseTo(
      (await bounds(newVolume)).x,
    );
    await captureSizes(page, info, emptyVolumes, 'volume-empty-state');
    await newVolume.click();
    await expect(manager.getByLabel('Volume name')).toBeVisible();
    await manager.getByRole('button', { name: 'Cancel', exact: true }).click();
    await manager.getByRole('button', { name: 'VMs', exact: true }).click();
    await newVM.click();
    const create = page.locator('[data-window-id="machine-create:main"]');
    await expect(create.getByText(image.name, { exact: true })).toBeVisible();
    await expect(
      create.getByRole('button', { name: 'Create & Start', exact: true }),
    ).toBeEnabled();
    expect(state.writes).toEqual([]);
  },
);

test('Firecracker without a guest image directs users to host registration', async ({
  page,
}, info) => {
  const state = fixture();
  state.environment.platform = 'linux';
  state.environment.automaticSetupSupported = false;
  state.info.providers = [
    { ...state.info.providers![0]!, provider: 'firecracker', images: false },
  ];
  state.info.defaults = creationDefaultsFixture('', 'firecracker');
  state.info.images = [];
  state.images = [];
  state.machines = [];
  state.volumes = [];
  const manager = await host(page, state);
  const heading = manager.getByRole('heading', {
    name: 'Firecracker guest image required',
    exact: true,
  });
  const guide = manager.getByRole('link', {
    name: 'Linux VM setup guide',
    exact: true,
  });
  await expect(heading).toBeVisible();
  await expect(
    manager.getByText(
      'Ask the deployment host administrator to register a compatible Firecracker guest image.',
    ),
  ).toBeVisible();
  await expect(guide).toBeVisible();
  await expect(
    manager.getByRole('button', { name: 'View environment', exact: true }),
  ).toBeEnabled();
  await expect(
    manager.getByRole('button', { name: 'Open Images', exact: true }),
  ).toHaveCount(0);
  await expect(
    manager.getByRole('button', { name: 'New VM', exact: true }),
  ).toBeDisabled();
  await captureSizes(page, info, heading, 'vm-firecracker-image-required');

  await manager.getByRole('button', { name: 'Images', exact: true }).click();
  await expect(
    manager.getByText(
      'The deployment host administrator registers Firecracker guest images in the VM host configuration.',
    ),
  ).toBeVisible();
  await expect(
    manager.getByText('No Firecracker guest images are registered.', {
      exact: true,
    }),
  ).toBeVisible();
  await expect(guide).toBeVisible();
  await expect(
    manager.getByRole('button', { name: 'Add Image', exact: true }),
  ).toHaveCount(0);
  expect(state.writes).toEqual([]);
});

test(
  'Firecracker inventories show backup sources and expose eligible actions',
  { tag: '@vm-ui' },
  async ({ page, hasTouch }, info) => {
    const state = fixture();
    Object.assign(state.environment, {
      platform: 'linux',
      automaticSetupSupported: false,
    });
    state.info.hostArch = 'amd64';
    state.info.providers = [
      {
        ...state.info.providers![0]!,
        provider: 'firecracker',
        volumes: false,
        images: false,
      },
    ];
    const base = state.images[0]!;
    Object.assign(base, { provider: 'firecracker', arch: 'amd64' });
    state.images.push({
      ...base,
      id: 'workshop-image-id',
      name: 'Workshop Guest',
      sha256: 'b'.repeat(64),
    });
    state.info.images = state.images;
    state.info.defaults = creationDefaultsFixture(base.id, 'firecracker');
    for (const vm of state.machines) vm.spec.provider = 'firecracker';
    for (const volume of state.volumes) volume.provider = 'firecracker';
    const provenance: NonNullable<Volume['backup']> = {
      hostId: state.info.hostId!,
      sourceVolumeId: 'detached-workshop-volume-id',
      sourceVolumeRevision: 1,
      sourceMachineId: 'original-workshop-vm',
      sourceMachineRevision: 1,
      projects: [],
      createdAt: '2026-10-16T00:00:00Z',
    };
    state.volumes.push({
      ...state.volumes[0]!,
      id: 'detached-workshop-volume-id',
      name: 'Workshop storage',
      machineId: undefined,
      sizeGiB: 24,
    });
    const stored = state.volumes.at(-1)!;
    state.volumes.push(
      {
        ...stored,
        id: 'workshop-backup',
        name: 'Workshop backup',
        backup: provenance,
      },
      {
        ...stored,
        id: 'recovered-workshop',
        name: 'Recovered workshop',
        restoredFrom: 'workshop-backup',
        backup: provenance,
      },
    );
    state.operations = ['workshop-backup', 'recovered-workshop'].map(
      (volumeId) => ({
        id: `activity-${volumeId}`,
        action: 'copy-volume',
        machineId: '',
        volumeId,
        status: 'succeeded',
        phase: 'complete',
        createdAt: '2026-10-16T00:01:00Z',
      }),
    );
    state.operations.push(
      {
        id: 'activity-start-failed',
        action: 'start',
        machineId: state.machines[0]!.id,
        status: 'failed',
        phase: 'start',
        error: 'The guest failed to boot.',
        createdAt: '2026-10-16T00:02:00Z',
      },
      {
        id: 'activity-start-running',
        action: 'start',
        machineId: state.machines[1]!.id,
        status: 'running',
        phase: 'booting-vm',
        createdAt: '2026-10-16T00:03:00Z',
      },
    );
    const manager = await host(page, state);
    await manager.getByRole('button', { name: 'Images', exact: true }).click();
    await expect(
      manager.getByRole('button', { name: 'Add Image' }),
    ).toHaveCount(0);
    await expect(
      manager.getByRole('button', { name: 'More image actions' }),
    ).toHaveCount(0);
    const images = page.getByRole('dialog', { name: 'Image Details' });
    const removeImage = images.getByRole('button', {
      name: 'Remove',
      exact: true,
    });
    await manager
      .getByRole('button', { name: 'Image details for Ubuntu LTS' })
      .click();
    await expect(images).toContainText('Used by Build VM, Task VM.');
    await expect(
      images.locator('.ns-dialog-main > .ns-pixel-icon'),
    ).toHaveCount(0);
    await expect(removeImage).toHaveCount(0);
    await images.getByRole('button', { name: 'Close', exact: true }).click();
    const workshopImage = manager.getByRole('button', {
      name: 'Image details for Workshop Guest',
    });
    await workshopImage.click();
    await expect(
      images.getByText('workshop-image-id', { exact: true }),
    ).toBeVisible();
    await removeImage.click();
    const removal = page.getByRole('dialog', { name: 'Remove image?' });
    await expect(removal).toContainText(
      'Remove “Workshop Guest” from the image catalog?',
    );
    await expect(
      removal.locator('.ns-dialog-main > .ns-pixel-icon'),
    ).toBeVisible();
    await removal.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(workshopImage).toBeFocused();

    await manager.getByRole('button', { name: 'Volumes', exact: true }).click();
    await expect(
      manager.getByRole('button', { name: 'Copy', exact: true }),
    ).toHaveCount(0);
    await expect(
      manager.getByRole('button', { name: 'More volume actions' }),
    ).toHaveCount(0);
    const workshopVolume = manager.getByRole('button', {
      name: 'Volume actions for Workshop storage',
      exact: true,
    });
    await expect(
      manager.getByRole('row', {
        name: /Workshop storage.*Detached/,
      }),
    ).toContainText('24 GiB');
    await expect(manager.getByText('Backup of Workshop storage')).toBeVisible();
    await expect(
      manager.getByText('Restored from Workshop backup'),
    ).toBeVisible();
    const backupRow = manager.getByRole('row', {
      name: /Workshop backup.*Immutable backup/,
    });
    await expect(backupRow).toContainText('Restore in Project Files');
    await expect(
      manager.getByText('Restore in Project Files', { exact: true }),
    ).toHaveCount(1);
    await expect(
      manager.getByText(/Reuse compatible detached volumes/),
    ).toHaveCount(0);
    await captureSizes(page, info, backupRow, 'volume-action-context');
    await expect(manager.getByText('detached-workshop-volume-id')).toHaveCount(
      0,
    );
    await expect(
      manager.getByRole('button', {
        name: 'Volume actions for Build VM project',
      }),
    ).toHaveCount(0);
    await actionMenu(
      page,
      manager,
      'Volume actions for Workshop storage',
      'Delete',
      hasTouch,
    );
    const deletion = page.getByRole('dialog', {
      name: 'Delete project volume?',
    });
    await expect(deletion).toContainText(
      'Permanently delete “Workshop storage”',
    );
    await deletion.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(workshopVolume).toBeFocused();

    await manager
      .getByRole('button', { name: 'Activity', exact: true })
      .click();
    const history = manager.getByRole('table');
    await expect(
      history.getByRole('row', {
        name: /Back up volume.*Workshop backup.*Succeeded/,
      }),
    ).toBeVisible();
    await expect(
      history.getByRole('row', {
        name: /Restore volume.*Recovered workshop.*Succeeded/,
      }),
    ).toBeVisible();
    await expect(history.locator('summary')).toHaveCount(0);
    await expect(history.getByText('Complete', { exact: true })).toHaveCount(0);
    const failed = history.getByRole('row', {
      name: /Start.*Build VM.*Failed/,
    });
    await expect(failed.getByText('Start', { exact: true })).toHaveCount(1);
    await expect(failed).toContainText('The guest failed to boot.');
    await expect(
      history.getByText('Booting VM', { exact: true }),
    ).toBeVisible();
    await captureSizes(page, info, failed, 'activity-distinct-phases');
    expect(state.writes).toEqual([]);
  },
);

test('offline hosts keep inventory and image drafts while blocking changes', async ({
  page,
}, info) => {
  const state = fixture();
  const manager = await host(page, state);
  const row = manager.getByRole('button', {
    name: 'Build VM lima',
    exact: true,
  });
  await row.click();
  const start = manager.getByRole('button', { name: 'Start VM', exact: true });
  await expect(start).toBeEnabled();
  await captureSizes(page, info, row, 'vm-selected-inventory');
  await manager.getByRole('button', { name: 'Images', exact: true }).click();
  await manager.getByRole('button', { name: 'Add Image' }).click();
  const draft = manager.getByLabel('Image name', { exact: true });
  await draft.fill('Offline image draft');
  await manager.getByRole('button', { name: 'VMs', exact: true }).click();

  state.offline = true;
  await refreshMachines(page);
  await expect(manager.getByRole('alert')).toContainText(
    'Fixture host is offline.',
  );
  await expect(manager.getByRole('alert')).toContainText(
    'Showing the last known state',
  );
  await expect(row).toBeVisible();
  await expect(row).toHaveAttribute('aria-pressed', 'true');
  await expect(start).toBeDisabled();
  await manager.getByRole('button', { name: 'More VM actions' }).click();
  await expect(menuItem(page, 'Delete')).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(
    manager.getByRole('button', { name: 'New VM', exact: true }),
  ).toHaveCount(0);
  await expect(
    manager.locator('.machines-app > .machines-toolbar'),
  ).toHaveCount(0);
  await expect(
    manager.getByRole('button', { name: 'VM Host', exact: true }),
  ).toBeEnabled();
  await expect(
    manager.getByRole('button', { name: 'Inspect', exact: true }),
  ).toBeEnabled();
  await expect(
    manager.getByRole('heading', { name: 'No VMs yet' }),
  ).toHaveCount(0);

  await manager.getByRole('button', { name: 'Images', exact: true }).click();
  await expect(draft).toHaveValue('Offline image draft');
  await expect(
    manager.getByRole('button', { name: 'Download and Verify' }),
  ).toBeDisabled();
  await expect(
    manager.getByRole('button', { name: 'Add Image' }),
  ).toBeDisabled();
  await manager
    .getByRole('button', { name: 'Ubuntu LTS', exact: true })
    .click();
  await manager.getByRole('button', { name: 'More image actions' }).click();
  await expect(menuItem(page, 'Remove')).toBeDisabled();
  await page.keyboard.press('Escape');

  state.offline = false;
  await manager
    .getByRole('button', { name: 'Retry connection', exact: true })
    .click();
  await expect(manager.getByRole('alert')).toHaveCount(0);
  await expect(draft).toHaveValue('Offline image draft');
  await manager.getByRole('button', { name: 'VMs', exact: true }).click();
  await expect(start).toBeEnabled();
  expect(state.writes).toEqual([]);
});

test('volume and image menus preserve reviewed targets and cancel without changes', async ({
  page,
  hasTouch,
}) => {
  const state = fixture();
  state.volumes.push({
    id: 'volume-menu-review',
    name: 'Menu project',
    provider: 'lima',
    revision: 1,
    sizeGiB: 4,
    retain: true,
    status: 'ready',
  });
  state.images.push({
    id: 'image-menu-review',
    name: 'Menu image',
    provider: 'lima',
    arch: 'arm64',
    status: 'ready',
    managed: true,
  });
  const manager = await host(page, state);
  await manager.getByRole('button', { name: 'Volumes', exact: true }).click();
  await manager
    .getByRole('button', { name: 'Menu project', exact: true })
    .click();
  await actionMenu(page, manager, 'More volume actions', 'Rename', hasTouch);
  await expect(manager.getByLabel('Volume name', { exact: true })).toHaveValue(
    'Menu project',
  );
  await manager.getByRole('button', { name: 'Cancel', exact: true }).click();
  await actionMenu(page, manager, 'More volume actions', 'Delete', hasTouch);
  const deletion = page.getByRole('dialog', { name: 'Delete project volume?' });
  await expect(deletion).toContainText(
    'Permanently delete “Menu project” and all of its files?',
  );
  await deletion.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(
    manager.getByRole('button', { name: 'Menu project', exact: true }),
  ).toHaveAttribute('aria-pressed', 'true');

  await manager.getByRole('button', { name: 'Images', exact: true }).click();
  await manager
    .getByRole('button', { name: 'Menu image', exact: true })
    .click();
  await actionMenu(
    page,
    manager,
    'More image actions',
    'Add Version',
    hasTouch,
  );
  await expect(manager.getByLabel('Image name', { exact: true })).toHaveValue(
    'Menu image update',
  );
  await manager.getByRole('button', { name: 'Cancel', exact: true }).click();
  await actionMenu(page, manager, 'More image actions', 'Remove', hasTouch);
  const removal = page.getByRole('dialog', { name: 'Remove image?' });
  await expect(removal).toContainText(
    'Remove “Menu image” and its managed files?',
  );
  await removal.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(
    manager.getByRole('button', { name: 'Menu image', exact: true }),
  ).toHaveAttribute('aria-pressed', 'true');
  expect(state.writes).toEqual([]);
});

for (const resource of ['volume', 'image'] as const) {
  test(`an open ${resource} menu rechecks availability after inventory updates`, async ({
    page,
  }) => {
    const state = fixture();
    const targetId = `${resource}-menu-current`;
    if (resource === 'volume')
      state.volumes.push({
        id: targetId,
        name: 'Current menu project',
        provider: 'lima',
        revision: 1,
        sizeGiB: 4,
        retain: true,
        status: 'ready',
      });
    else
      state.images.push({
        id: targetId,
        name: 'Current menu image',
        provider: 'lima',
        arch: 'arm64',
        status: 'ready',
        managed: true,
      });
    const manager = await host(page, state);
    await manager
      .getByRole('button', {
        name: resource === 'volume' ? 'Volumes' : 'Images',
        exact: true,
      })
      .click();
    const target = manager.getByRole('button', {
      name:
        resource === 'volume' ? 'Current menu project' : 'Current menu image',
      exact: true,
    });
    await target.click();
    await manager
      .getByRole('button', { name: `More ${resource} actions`, exact: true })
      .click();
    const action = menuItem(page, resource === 'volume' ? 'Delete' : 'Remove');
    await expect(action).toBeEnabled();

    if (resource === 'volume') {
      state.volumes.find((volume) => volume.id === targetId)!.status =
        'deleting';
      await expect(
        manager.locator('tr').filter({ hasText: 'Current menu project' }),
      ).toContainText('Deleting');
    } else {
      const original = state.machines[0];
      state.machines.push({
        ...original,
        id: 'vm-menu-image-user',
        spec: {
          ...original.spec,
          name: 'Image User',
          imageId: targetId,
          volumeId: '',
        },
      });
      await expect(
        manager.getByText('Used by Image User.', { exact: false }),
      ).toBeVisible();
    }
    await action.click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(state.writes).toEqual([]);
  });
}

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
