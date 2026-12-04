import { afterEach, expect, it, vi } from 'vitest';
import { desktopApi } from './api';
import { desktopDatabase } from '../shared/api/desktop';
import { APIError } from '../shared/api/http';
import { startDesktopHealthChecks } from './useDesktopSession';

function setup() {
  vi.useFakeTimers();
  const page = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  const window = new EventTarget();
  vi.stubGlobal('document', page);
  vi.stubGlobal('addEventListener', window.addEventListener.bind(window));
  vi.stubGlobal('removeEventListener', window.removeEventListener.bind(window));
  vi.spyOn(desktopDatabase, 'assertActive').mockReturnValue('database');
  const health = vi
    .spyOn(desktopApi, 'health')
    .mockResolvedValue({ status: 'ok' });
  const connected = vi.fn();
  const error = vi.fn();
  const flush = vi.fn(async () => {});
  const checks = startDesktopHealthChecks(connected, error, flush);
  return { page, window, health, connected, error, flush, checks };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('flushes on hide and retries layout writes after periodic healthy responses even while hidden', async () => {
  const { page, window, health, flush, checks, connected, error } = setup();
  expect(health).not.toHaveBeenCalled();
  page.visibilityState = 'hidden';
  page.dispatchEvent(new Event('visibilitychange'));
  expect(flush).toHaveBeenCalledTimes(1);
  health.mockRejectedValueOnce(new Error('Offline'));
  await vi.advanceTimersByTimeAsync(5000);
  expect(error).toHaveBeenCalledWith(new Error('Offline'));
  expect(flush).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(5000);
  expect(flush).toHaveBeenCalledTimes(2);
  page.visibilityState = 'visible';
  page.dispatchEvent(new Event('visibilitychange'));
  await vi.advanceTimersByTimeAsync(0);
  window.dispatchEvent(new Event('focus'));
  await vi.advanceTimersByTimeAsync(0);
  expect(connected).toHaveBeenCalledTimes(3);
  expect(flush).toHaveBeenCalledTimes(2);
  checks.stop();
  window.dispatchEvent(new Event('focus'));
  page.dispatchEvent(new Event('visibilitychange'));
  await vi.advanceTimersByTimeAsync(5000);
  expect(health).toHaveBeenCalledTimes(4);
});

it('keeps a newer authorization result when the previous periodic health read completes late', async () => {
  const { health, checks, connected, error, flush } = setup();
  let resolve!: (result: { status: 'ok' }) => void;
  health.mockImplementationOnce(
    () =>
      new Promise((yes) => {
        resolve = yes;
      }),
  );
  await vi.advanceTimersByTimeAsync(10000);
  expect(health).toHaveBeenCalledOnce();
  const unauthorized = new APIError(
    'Authorize again',
    401,
    'authentication_required',
  );
  health.mockRejectedValueOnce(unauthorized);
  await checks.refresh();
  resolve({ status: 'ok' });
  await vi.advanceTimersByTimeAsync(0);
  expect(error).toHaveBeenCalledExactlyOnceWith(unauthorized);
  expect(connected).not.toHaveBeenCalled();
  expect(flush).not.toHaveBeenCalled();
  checks.stop();
});
