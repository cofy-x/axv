import { afterEach, expect, it, vi } from 'vitest';
import { machinesApi } from '../machines/api';
import { vmProjectsAPI } from './vm-api';

afterEach(() => vi.restoreAllMocks());

it('reads fresh runtime and project inventories with only the captured identity on each request', async () => {
  const fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation(async () => Response.json({}));
  const { signal } = new AbortController();
  await machinesApi.environment(signal);
  await vmProjectsAPI.list('host-a', signal, 0);
  await vmProjectsAPI.list('host-b', signal);
  expect(
    fetch.mock.calls.map(([url, init]) => {
      const headers = new Headers(init?.headers);
      return [
        url,
        init?.cache,
        init?.signal,
        headers.get('X-AXV-Host-ID'),
        headers.get('X-AXV-Compute-Generation'),
      ];
    }),
  ).toEqual([
    ['/api/compute/environment', 'no-store', signal, null, null],
    ['/api/compute/projects', 'no-store', signal, 'host-a', '0'],
    ['/api/compute/projects', 'no-store', signal, 'host-b', null],
  ]);
});

it('discards a project binding if its deadline expires while consuming the response', async () => {
  const deadline = new AbortController();
  vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal);
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
    deadline.abort(new Error('expired'));
    return Response.json({});
  });
  await expect(
    vmProjectsAPI.binding('a/b', 'captured', new AbortController().signal),
  ).rejects.toThrow('expired');
  expect(fetch.mock.calls[0][0]).toBe('/api/compute/projects/a%2Fb/binding');
  expect(
    new Headers(fetch.mock.calls[0][1]?.headers).get('X-AXV-Host-ID'),
  ).toBe('captured');
});
