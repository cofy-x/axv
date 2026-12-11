import { refreshMachines } from '../helpers/machines-helpers';
import type {
  Machine,
  Operation,
} from '../../apps/dashboard/src/shared/domains/machines/api';
import {
  activate,
  expect,
  menuItem,
  persistedLayout,
  test,
} from '../helpers/helpers';
import {
  captureSizes,
  fixture,
  host,
} from '../helpers/machines-experience-helpers';

test('an uncertain start can be resolved from the Inspector after inventory advances', async ({
  page,
}, info) => {
  const state = fixture();
  const original = structuredClone(state.machines[0]!);
  const operation: Operation = {
    id: 'operation-uncertain-start',
    machineId: original.id,
    action: 'start',
    status: 'succeeded',
    createdAt: '2026-10-16T00:01:00Z',
  };
  const attempts: { requestId: string; revision: number; action: string }[] =
    [];
  const manager = await host(page, state);
  await page.route(
    `**/api/compute/machines/${original.id}/actions`,
    async (route) => {
      expect(route.request().method()).toBe('POST');
      attempts.push(
        route.request().postDataJSON() as (typeof attempts)[number],
      );
      if (attempts.length === 1) {
        state.machines[0] = {
          ...original,
          revision: original.revision + 1,
          desired: 'running',
          status: 'running',
          ready: false,
          guestState: 'unavailable',
          guestCapabilities: [],
          reserved: true,
        };
        state.operations = [operation];
        await route.fulfill({
          status: 503,
          json: {
            code: 'host_unavailable',
            error: 'The start response was interrupted.',
          },
        });
        return;
      }
      await route.fulfill({
        status: 202,
        json: { machine: state.machines[0], operation },
      });
    },
  );
  const row = manager.getByRole('button', {
    name: 'Build VM lima',
    exact: true,
  });
  await row.click();
  await manager.getByRole('button', { name: 'Start VM', exact: true }).click();
  await expect(
    manager.getByRole('button', { name: 'Retry Original Request' }),
  ).toBeVisible();
  await refreshMachines(page);
  await expect(
    manager.getByRole('button', { name: 'Build VM lima', exact: true }),
  ).toContainText('Running');
  await expect(
    manager.getByRole('button', { name: 'Start VM', exact: true }),
  ).toHaveCount(0);
  await expect(
    manager.getByRole('button', { name: 'Stop', exact: true }),
  ).toBeDisabled();

  await manager.getByRole('button', { name: 'Inspect', exact: true }).click();
  const inspector = page.locator('[data-app-id="machine-inspector"]');
  await expect(
    inspector.getByRole('button', { name: 'Stop', exact: true }),
  ).toBeDisabled();
  await inspector
    .locator('summary')
    .filter({ hasText: /^Configuration$/ })
    .click();
  const name = inspector.getByLabel('VM name', { exact: true });
  await name.fill('Draft while start is unresolved');
  await expect(inspector.getByRole('button', { name: 'Apply' })).toBeDisabled();
  await inspector
    .getByRole('button', { name: 'Retry Original Request' })
    .click();
  await expect(
    inspector.getByRole('button', { name: 'Retry Original Request' }),
  ).toHaveCount(0);
  await expect(
    inspector.getByRole('button', { name: 'Stop', exact: true }),
  ).toBeEnabled();
  await expect(name).toHaveValue('Draft while start is unresolved');
  expect(attempts).toHaveLength(2);
  expect(attempts[0]).toEqual({
    action: 'start',
    revision: original.revision,
    requestId: expect.any(String),
  });
  expect(attempts[1]).toEqual(attempts[0]);
  await activate(page, manager);
  await expect(
    manager.getByRole('button', { name: 'Retry Original Request' }),
  ).toHaveCount(0);
  await expect(
    manager.getByRole('button', { name: 'Stop', exact: true }),
  ).toBeEnabled();
  expect(state.writes).toEqual([]);

  const stopOperation: Operation = {
    id: 'operation-activity-stop',
    machineId: original.id,
    action: 'stop',
    status: 'queued',
    phase: 'waiting-for-shutdown',
    createdAt: '2026-10-16T00:02:00Z',
  };
  await page.route(
    `**/api/compute/machines/${original.id}/actions`,
    async (route) => {
      expect(route.request().postDataJSON()).toMatchObject({ action: 'stop' });
      state.operations = [stopOperation, operation];
      await route.fulfill({
        status: 202,
        json: { machine: state.machines[0], operation: stopOperation },
      });
    },
  );
  await manager.getByRole('button', { name: 'Stop', exact: true }).click();
  await page
    .getByRole('dialog', { name: 'Stop VM?' })
    .getByRole('button', { name: 'Stop VM', exact: true })
    .click();
  const feedback = manager.locator('.machines-operation-feedback').filter({
    has: page.getByRole('button', { name: 'Dismiss', exact: true }),
  });
  const viewActivity = feedback.getByRole('button', {
    name: 'View Activity',
    exact: true,
  });
  await expect(feedback).toContainText('Stop · Queued · Waiting for shutdown');
  await expect(
    manager.getByText('Stopping…', { exact: true }).first(),
  ).toBeVisible();
  await expect(
    manager.getByRole('button', { name: 'Stop', exact: true }),
  ).toHaveCount(0);
  await viewActivity.click();
  await expect(
    manager.getByRole('button', { name: 'Activity', exact: true }),
  ).toBeFocused();
  const selectedOperation = manager.locator('tr[data-selected="true"]');
  await expect(selectedOperation).toHaveAttribute(
    'data-operation-id',
    stopOperation.id,
  );
  await expect(selectedOperation).toContainText(original.spec.name);
  await expect(selectedOperation).toContainText('Queued');
  await expect(viewActivity).toHaveCount(0);

  state.operations[0] = {
    ...stopOperation,
    status: 'failed',
    phase: 'shutdown',
    error: 'Guest shutdown failed; the VM is still running.',
  };
  await refreshMachines(page);
  await expect(selectedOperation).toContainText('Failed');
  await expect(selectedOperation).toContainText(
    'Guest shutdown failed; the VM is still running.',
  );
  await expect(feedback).toContainText('Stop · Failed · Shutdown');
  await expect(
    feedback.getByRole('button', { name: 'Dismiss', exact: true }),
  ).toBeVisible();
  await captureSizes(page, info, feedback, 'activity-selected-operation');
  await manager.getByRole('button', { name: 'VMs', exact: true }).click();
  await expect(viewActivity).toBeVisible();
  await expect(feedback).toContainText(
    'Guest shutdown failed; the VM is still running.',
  );
  await viewActivity.click();
  await expect(
    manager.getByRole('button', { name: 'Activity', exact: true }),
  ).toBeFocused();
  await expect(selectedOperation).toHaveAttribute(
    'data-operation-id',
    stopOperation.id,
  );
  await expect(viewActivity).toHaveCount(0);
  await manager.getByRole('button', { name: 'VM Host', exact: true }).click();
  await expect(viewActivity).toBeVisible();
  await viewActivity.click();
  await expect(
    manager.getByRole('button', { name: 'VM Host', exact: true }),
  ).toHaveAttribute('aria-pressed', 'false');
  await expect(
    manager.getByRole('button', { name: 'Activity', exact: true }),
  ).toBeFocused();
  await expect(selectedOperation).toBeVisible();
  await expect(selectedOperation).toHaveAttribute(
    'data-operation-id',
    stopOperation.id,
  );
  await expect(viewActivity).toHaveCount(0);
  await feedback.getByRole('button', { name: 'Dismiss', exact: true }).click();
  await expect(feedback).toHaveCount(0);
  await expect(selectedOperation).toContainText(
    'Guest shutdown failed; the VM is still running.',
  );
});

test(
  'View Activity reveals the exact failure in a long history',
  { tag: '@vm-ui' },
  async ({ page, hasTouch }, info) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const state = fixture();
    const failed: Operation = {
      id: 'older-start-failure',
      action: 'start',
      machineId: state.machines[0]!.id,
      status: 'failed',
      error: 'The previous boot did not complete.',
      createdAt: '2026-10-16T00:00:00Z',
    };
    state.operations = [
      ...Array.from({ length: 36 }, (_, index): Operation => ({
        id: `recent-stop-${index}`,
        action: 'stop',
        machineId: state.machines[1]!.id,
        status: 'succeeded',
        createdAt: '2026-10-16T00:01:00Z',
      })),
      failed,
    ];
    const manager = await host(page, state);
    await manager.getByRole('button', { name: 'Build VM lima' }).click();
    await manager.getByRole('button', { name: 'View Activity' }).click();

    const history = manager.getByRole('table');
    const row = history.getByRole('row', { name: /Start.*Build VM.*Failed/ });
    const activity = manager.getByRole('button', {
      name: 'Activity',
      exact: true,
    });
    await expect(row).toHaveAttribute('aria-current', 'true');
    await expect(row).toBeInViewport({ ratio: 0.9 });
    await expect(activity).toBeFocused();
    const path = info.outputPath('activity-failure-390.png');
    await page.screenshot({ path });
    await info.attach('activity-failure-390', {
      path,
      contentType: 'image/png',
    });

    const scrollport = manager.locator('.machines-scroll');
    await scrollport.evaluate((element) => (element.scrollTop = 0));
    state.operations[0]!.phase = 'observed-on-refresh';
    await refreshMachines(page, hasTouch);
    await expect(history.getByText('Observed on refresh')).toBeVisible();
    await expect(row).not.toBeInViewport();

    await manager.getByRole('button', { name: 'VMs', exact: true }).click();
    await manager.getByRole('button', { name: 'Inspect', exact: true }).click();
    const inspector = page.getByRole('region', {
      name: 'Build VM — Inspector',
    });
    await inspector.getByRole('button', { name: 'View Activity' }).click();
    await expect(row).toHaveAttribute('aria-current', 'true');
    await expect(row).toBeInViewport({ ratio: 0.9 });
    await expect(activity).toBeFocused();
    expect(state.writes).toEqual([]);
  },
);

test(
  'VM actions and task expiry stay visible when selecting at the bottom of a long inventory',
  { tag: '@vm-ui' },
  async ({ page, hasTouch }, info) => {
    await page.setViewportSize({ width: 320, height: 568 });
    const state = fixture();
    const regular = state.machines[0]!;
    const expiry = new Date(Date.now() + 15 * 60 * 1000).toISOString();
    const stopped: Machine = {
      ...regular,
      id: 'vm-last-stopped',
      spec: {
        ...regular.spec,
        name: 'Final stopped VM',
        volumeId: 'volume-last-stopped',
      },
    };
    state.volumes.push({
      ...state.volumes[0]!,
      id: stopped.spec.volumeId!,
      name: 'Final stopped project',
      machineId: stopped.id,
    });
    const task: Machine = {
      ...regular,
      id: 'vm-last-task',
      spec: { ...regular.spec, name: 'Final task', kind: 'task' },
      desired: 'running',
      status: 'running',
      ready: true,
      guestState: 'ready',
      guestCapabilities: ['terminals'],
      expiresAt: expiry,
    };
    state.machines.push(
      ...Array.from({ length: 10 }, (_, index) => ({
        ...regular,
        id: `vm-list-${index}`,
        spec: { ...regular.spec, name: `Review VM ${index + 1}` },
      })),
      stopped,
      task,
    );
    const manager = await host(page, state);
    const actions = manager.getByRole('group', { name: 'Selected VM actions' });
    const scrollport = manager.locator('.machines-scroll');
    const stoppedTile = manager.getByRole('button', {
      name: 'Final stopped VM lima',
    });
    await stoppedTile.click();
    await expect(stoppedTile).toHaveAttribute('aria-pressed', 'true');
    await expect
      .poll(() => scrollport.evaluate((element) => element.scrollTop))
      .toBeGreaterThan(100);
    const start = actions.getByRole('button', {
      name: 'Start VM',
      exact: true,
    });
    await expect(start).toBeEnabled();
    await expect(start).toBeInViewport();
    await expect(actions.locator('time')).toHaveCount(0);

    await manager.getByRole('button', { name: 'Final task lima' }).click();
    await expect(
      actions.getByRole('button', { name: 'Open Terminal' }),
    ).toBeInViewport();
    const deadline = actions.locator('time');
    await expect(deadline).toHaveAttribute('datetime', expiry);
    await expect(deadline).toBeInViewport();
    const path = info.outputPath('vm-selection-and-task-320.png');
    await page.screenshot({ path });
    await info.attach('vm-selection-and-task-320', {
      path,
      contentType: 'image/png',
    });

    const longName =
      'Final task for a shared project with a long workspace name';
    task.spec.name = longName;
    await refreshMachines(page, hasTouch);
    await expect(actions.getByText(longName, { exact: true })).toHaveAttribute(
      'title',
      longName,
    );
    const layout = await actions
      .locator('.machines-selection-identity')
      .evaluate((row) => {
        const name = row.querySelector('strong')!;
        const nameBounds = name.getBoundingClientRect();
        const timeBounds = row.querySelector('time')!.getBoundingClientRect();
        return {
          sameLine:
            nameBounds.top < timeBounds.bottom &&
            timeBounds.top < nameBounds.bottom,
          nameTruncates: name.scrollWidth > name.clientWidth,
          timeFits: timeBounds.right <= row.getBoundingClientRect().right + 1,
        };
      });
    expect(layout).toEqual({
      sameLine: true,
      nameTruncates: true,
      timeFits: true,
    });
    await expect(deadline).toBeInViewport();

    await actions.getByRole('button', { name: 'Inspect', exact: true }).click();
    await expect(
      page
        .getByRole('region', { name: `${longName} — Inspector` })
        .locator('time'),
    ).toHaveAttribute('datetime', expiry);
    expect(state.writes).toEqual([]);
  },
);

test('inspectors keep their original host when another host reuses the VM ID', async ({
  page,
}) => {
  const state = fixture();
  const manager = await host(page, state);
  const original = state.machines[1];
  await manager
    .getByRole('button', { name: 'Task VM lima', exact: true })
    .click();
  await manager.getByRole('button', { name: 'Inspect', exact: true }).click();
  const oldInspector = page
    .locator('[data-app-id="machine-inspector"]')
    .first();
  await expect.poll(() => state.guestReads.length).toBeGreaterThan(0);
  await oldInspector
    .locator('summary')
    .filter({ hasText: /^Configuration$/ })
    .click();
  const originalDraft = oldInspector.getByLabel('VM name', { exact: true });
  await originalDraft.fill('Original host draft');
  let mutations = 0;
  await page.route(
    `**/api/compute/machines/${original.id}/actions`,
    async (route) => {
      mutations++;
      expect(route.request().headers()['x-axv-host-id']).toBe(original.hostId);
      await route.fulfill({
        status: 503,
        json: { error: 'Response interrupted', code: 'host_unavailable' },
      });
    },
  );
  await oldInspector.getByRole('button', { name: 'Stop', exact: true }).click();
  await page
    .getByRole('dialog', { name: 'Stop VM?' })
    .getByRole('button', { name: 'Stop VM', exact: true })
    .click();
  await expect(
    oldInspector.getByRole('button', { name: 'Retry Original Request' }),
  ).toBeEnabled();
  state.info.hostId = 'replacement-host';
  state.machines = state.machines.map((machine) => ({
    ...machine,
    hostId: 'replacement-host',
    spec: { ...machine.spec, name: `Replacement ${machine.spec.name}` },
  }));
  await oldInspector
    .getByRole('button', { name: 'Refresh', exact: true })
    .click();
  await expect(
    oldInspector.getByText('Original host unavailable.', { exact: false }),
  ).toBeVisible();
  await expect(
    oldInspector.getByRole('button', { name: 'Retry Original Request' }),
  ).toBeDisabled();
  await expect(
    oldInspector.getByRole('button', { name: 'Stop', exact: true }),
  ).toBeDisabled();
  await expect(originalDraft).toHaveValue('Original host draft');
  expect(state.guestReads.every((hostId) => hostId === original.hostId)).toBe(
    true,
  );
  expect(mutations).toBe(1);
  await activate(page, manager);
  await manager
    .getByRole('button', { name: 'Replacement Task VM lima', exact: true })
    .click();
  await manager.getByRole('button', { name: 'Inspect', exact: true }).click();
  const inspectors = page.locator('[data-app-id="machine-inspector"]');
  await expect(inspectors).toHaveCount(2);
  const replacement = page.getByRole('region', {
    name: 'Replacement Task VM — Inspector',
    exact: true,
  });
  await expect(
    replacement.getByRole('button', { name: 'Retry Original Request' }),
  ).toHaveCount(0);
  await expect(
    replacement.getByRole('button', { name: 'Stop', exact: true }),
  ).toBeEnabled();
  expect(mutations).toBe(1);
});

test('legacy inspectors without a recorded host remain unavailable after restore', async ({
  page,
  request,
}) => {
  const state = fixture();
  const manager = await host(page, state);
  await manager
    .getByRole('button', { name: 'Build VM lima', exact: true })
    .click();
  await manager.getByRole('button', { name: 'Inspect', exact: true }).click();
  await expect
    .poll(
      async () =>
        (await persistedLayout(page, request))?.windows.filter(
          (window: { appId: string }) => window.appId === 'machine-inspector',
        ).length,
    )
    .toBe(1);
  const layout = await persistedLayout(page, request);
  const inspector = layout.windows.find(
    (window: { appId: string }) => window.appId === 'machine-inspector',
  );
  delete inspector.params.hostId;
  const clientId = await page.evaluate(() =>
    localStorage.getItem('nextstep-browser-id'),
  );
  const response = await request.put('/api/layout', {
    data: { clientId, layout },
  });
  expect(response.ok()).toBe(true);
  await page.reload();
  const restored = page.locator('[data-app-id="machine-inspector"]');
  await expect(
    restored.getByRole('heading', { name: 'VM identity unavailable' }),
  ).toBeVisible();
  await expect(
    restored.getByRole('button', { name: 'Start VM', exact: true }),
  ).toHaveCount(0);
  expect(state.writes).toEqual([]);
  expect(state.guestReads).toEqual([]);
});

test('the More menu keeps destructive actions named and cancellation focused', async ({
  page,
  hasTouch,
}) => {
  const state = fixture();
  const manager = await host(page, state);
  await manager
    .getByRole('button', { name: 'Task VM lima', exact: true })
    .click();
  const more = manager.getByRole('button', { name: 'More VM actions' });
  if (hasTouch) await more.tap();
  else {
    await more.focus();
    await more.press('Enter');
  }
  await menuItem(page, 'Delete').click();
  const dialog = page.getByRole('dialog', { name: 'Delete VM?' });
  await expect(dialog).toContainText(
    'Delete “Task VM” and its root disk? Its project volume will be retained.',
  );
  await expect(
    dialog.getByRole('button', { name: 'Cancel', exact: true }),
  ).toBeFocused();
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  expect(state.writes).toEqual([]);
  await more.click();
  await menuItem(page, 'Force Stop').click();
  const force = page.getByRole('dialog', { name: 'Force Stop?' });
  await expect(force).toContainText('Power off “Task VM” immediately?');
  await force.getByRole('button', { name: 'Cancel', exact: true }).click();
  expect(state.writes).toEqual([]);
});
