import { afterEach, expect, it, vi } from 'vitest';
import {
  createInventorySource,
  watchInventoryPage,
} from './useCodexSessionInventory';

it('reports each inventory failure independently and clears only the recovered source', async () => {
  const mounted = { current: true };
  const sessions = vi.fn();
  const projects = vi.fn();
  const sessionError = vi.fn();
  const projectError = vi.fn();
  const readSessions = vi
    .fn()
    .mockRejectedValueOnce('unavailable')
    .mockResolvedValue(['session']);
  const readProjects = vi
    .fn()
    .mockResolvedValueOnce(['project'])
    .mockRejectedValueOnce(new Error('Projects offline'));
  const sessionSource = createInventorySource(
    readSessions,
    sessions,
    sessionError,
    'Sessions offline',
    mounted,
  );
  const projectSource = createInventorySource(
    readProjects,
    projects,
    projectError,
    'Projects offline',
    mounted,
  );
  await Promise.all([sessionSource.refresh(), projectSource.refresh()]);
  expect(sessionError).toHaveBeenLastCalledWith('Sessions offline');
  expect(projects).toHaveBeenCalledExactlyOnceWith(['project']);
  expect(projectError).toHaveBeenLastCalledWith('');
  await Promise.all([sessionSource.refresh(), projectSource.refresh()]);
  expect(sessionError).toHaveBeenLastCalledWith('');
  expect(sessions).toHaveBeenCalledExactlyOnceWith(['session']);
  expect(projectError).toHaveBeenLastCalledWith('Projects offline');
});

it('lets a manual project refresh supersede the poll and discards late data and timeout errors', async () => {
  let resolve!: (values: string[]) => void;
  const read = vi
    .fn((_signal: AbortSignal) => Promise.resolve(['new']))
    .mockImplementationOnce(
      () =>
        new Promise((yes) => {
          resolve = yes;
        }),
    );
  const receive = vi.fn();
  const error = vi.fn();
  const source = createInventorySource(read, receive, error, 'Unavailable', {
    current: true,
  });
  const poll = { signal: new AbortController().signal, isCurrent: () => true };
  const stale = source.read(poll);
  expect(source.canPoll()).toBe(false);
  await source.replace();
  expect(read.mock.calls[0][0].aborted).toBe(true);
  source.onError(new Error('Timeout'), poll);
  resolve(['stale']);
  await stale;
  expect(receive).toHaveBeenCalledExactlyOnceWith(['new']);
  expect(error).toHaveBeenCalledExactlyOnceWith('');
  expect(source.canPoll()).toBe(true);
});

afterEach(() => vi.unstubAllGlobals());

it('clears launch intent and pending focus and aborts manual reads on hide', async () => {
  const page = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  vi.stubGlobal('document', page);
  const launchIntent = { current: {} };
  const browseFocus = { current: {} as HTMLElement };
  let resolve!: (value: string) => void;
  const read = vi.fn(
    (_signal: AbortSignal) =>
      new Promise<string>((yes) => {
        resolve = yes;
      }),
  );
  const receive = vi.fn();
  const source = createInventorySource(read, receive, vi.fn(), 'Unavailable', {
    current: true,
  });
  const stop = watchInventoryPage(launchIntent, browseFocus, source.cancel);
  const pending = source.replace();
  page.visibilityState = 'hidden';
  page.dispatchEvent(new Event('visibilitychange'));
  expect(launchIntent.current).toBeNull();
  expect(browseFocus.current).toBeNull();
  expect(read.mock.calls[0][0].aborted).toBe(true);
  resolve('stale');
  await pending;
  expect(receive).not.toHaveBeenCalled();
  stop();
});
