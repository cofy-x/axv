import { afterEach, expect, it, vi } from 'vitest';
import { desktopDatabase } from '../../api/desktop';
import { codexSessions, hostCodexSessions } from './session-api';

const target = {
  hostId: 'captured',
  machineId: 'vm/one',
  machineName: 'My VM',
};
desktopDatabase.bind('desktop-a');
afterEach(() => vi.restoreAllMocks());

it.each(['host', 'vm'] as const)(
  'preserves the %s conversation and exact run protocol',
  async (kind) => {
    const vm = kind === 'vm';
    const api = codexSessions(vm ? target : null);
    const raw = {
      id: 's/1',
      runId: 'r/1',
      target: 'host',
      reason: 'Check the host CLI.',
    };
    const expected = vm
      ? {
          ...raw,
          ...target,
          target: 'vm',
          fullAuto: true,
          reason: 'Check the VM CLI.',
        }
      : raw;
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () =>
        Response.json({ session: raw, sessions: [raw] }),
      );
    expect((await api.list()).sessions).toEqual([expected]);
    const results = [
      await api.get('s/1'),
      await api.getRun('s/1', 'r/1'),
      await api.create('request', '/p'),
      await api.end('s/1', 'r/1'),
      await api.reviewActivity('s/1', 'r/1', 'event'),
      await api.resume('s/1', 'request', 'r/1'),
      await api.update('s/1', { revision: 3, title: 'new' }),
    ];
    for (const result of results) expect(result).toEqual(expected);
    const root = vm
      ? '/api/compute/machines/vm%2Fone/guest/codex/sessions'
      : '/api/host/codex/sessions';
    expect(
      fetch.mock.calls.map(([url, init]) => {
        const headers = new Headers(init?.headers);
        expect(headers.get('X-AXV-Host-ID')).toBe(vm ? target.hostId : null);
        expect(headers.get('X-AXV-Database-ID')).toBe(vm ? null : 'desktop-a');
        expect(String(url)).toMatch(root);
        return [
          String(url).slice(root.length),
          init?.method || 'GET',
          init?.body ? JSON.parse(String(init.body)) : null,
          !!init?.signal,
        ];
      }),
    ).toEqual([
      ['', 'GET', null, true],
      ['/s%2F1', 'GET', null, vm],
      ['/s%2F1/runs/r%2F1', 'GET', null, true],
      ['', 'POST', { requestId: 'request', projectPath: '/p' }, false],
      ['/s%2F1/runs/r%2F1/end', 'POST', null, false],
      ['/s%2F1/runs/r%2F1/activity/review', 'POST', { eventId: 'event' }, true],
      [
        '/s%2F1/resume',
        'POST',
        { requestId: 'request', expectedRunId: 'r/1' },
        false,
      ],
      ['/s%2F1', 'PATCH', { revision: 3, title: 'new' }, false],
    ]);
  },
);

it('retains the VM empty list fallback and rejects a stale explicit desktop identity before sending', async () => {
  const fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValue(Response.json({ sessions: null }));
  expect(await codexSessions(target).list()).toEqual({ sessions: [] });
  await expect(
    hostCodexSessions.resume('s', 'req', 'r', 'other-db'),
  ).rejects.toMatchObject({ code: 'database_changed' });
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('keeps a captured VM identity when its source selection changes', async () => {
  const selection = { ...target };
  const api = codexSessions(selection);
  selection.machineId = 'another-vm';
  selection.hostId = 'another-host';
  selection.machineName = 'another-name';
  const fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValue(Response.json({ session: { id: 'session' } }));
  expect(await api.get('session')).toMatchObject(target);
  expect(fetch.mock.calls[0][0]).toBe(
    '/api/compute/machines/vm%2Fone/guest/codex/sessions/session',
  );
  expect(
    new Headers(fetch.mock.calls[0][1]?.headers).get('X-AXV-Host-ID'),
  ).toBe(target.hostId);
});
