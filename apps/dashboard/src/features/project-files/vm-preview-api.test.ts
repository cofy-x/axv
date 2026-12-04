import { afterEach, describe, expect, it, vi } from 'vitest';
import { startPreviewPolling } from './preview-polling';
import type { VMPreviewSnapshot } from './vm-preview-api';
import { vmPreviewsAPI, validPendingPreview } from './vm-preview-api';

const binding = {
  hostId: 'host',
  projectId: 'project',
  projectRevision: 1,
  volumeId: 'volume',
  volumeRevision: 2,
  machineId: 'machine',
  bootId: 'boot',
  instanceId: 'guest',
};
const registration = {
  requestId: 'original-request',
  binding,
  instanceId: 'preview-manager',
  port: 3000,
};

function valid(registration: unknown) {
  return validPendingPreview({ version: 1, registration }, 'host', 'project');
}

describe('pending VM preview registrations', () => {
  it('requires a complete binding for the original host and project', () => {
    expect(valid(registration)).toBe(true);
    for (const change of [
      { hostId: 'other-host' },
      { projectId: 'other-project' },
      { bootId: '' },
      { projectRevision: 0 },
      { volumeRevision: 1.5 },
    ])
      expect(
        valid({ ...registration, binding: { ...binding, ...change } }),
      ).toBe(false);
    expect(valid({ ...registration, binding: null })).toBe(false);
  });

  it('checks the stored request ID, manager instance and port', () => {
    for (const requestId of ['🙂'.repeat(4), 'a'.repeat(128)])
      expect(valid({ ...registration, requestId })).toBe(true);
    for (const port of [1024, 65535])
      expect(valid({ ...registration, port })).toBe(true);
    for (const change of [
      { requestId: 'a'.repeat(7) },
      { requestId: 'a'.repeat(129) },
      { instanceId: '' },
      { instanceId: 'a'.repeat(129) },
      { port: 1023 },
      { port: 65536 },
    ])
      expect(valid({ ...registration, ...change })).toBe(false);
  });
});

function deferredSnapshot() {
  let resolve!: (value: VMPreviewSnapshot) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<VMPreviewSnapshot>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

describe('preview list polling during actions', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it.each(['success', 'failure'] as const)(
    'ignores a late %s from before an action and skips busy rounds',
    async (outcome) => {
      vi.useFakeTimers();
      let generation: number | null = 0;
      const list = vi.spyOn(vmPreviewsAPI, 'list');
      const snapshot = {
        instanceId: 'instance',
        supported: true,
        previews: [],
      };
      const old = deferredSnapshot();
      list.mockReturnValueOnce(old.promise).mockResolvedValue(snapshot);
      const receive = vi.fn();
      const fail = vi.fn();
      const stop = startPreviewPolling(
        'project',
        'host',
        () => generation,
        receive,
        fail,
      );
      generation = null;
      if (outcome === 'success') old.resolve(snapshot);
      else old.reject(new Error('obsolete'));
      await vi.advanceTimersByTimeAsync(10000);
      expect(list).toHaveBeenCalledOnce();
      expect(receive).not.toHaveBeenCalled();
      expect(fail).not.toHaveBeenCalled();
      generation = 2;
      await vi.advanceTimersByTimeAsync(5000);
      expect(receive).toHaveBeenCalledExactlyOnceWith(snapshot);
      stop();
    },
  );

  it('rejects a pre-action read even after the action finishes', async () => {
    vi.useFakeTimers();
    const old = deferredSnapshot();
    vi.spyOn(vmPreviewsAPI, 'list').mockReturnValue(old.promise);
    let generation = 0;
    const receive = vi.fn();
    const stop = startPreviewPolling(
      'project',
      'host',
      () => generation,
      receive,
      vi.fn(),
    );
    generation += 2;
    old.resolve({ instanceId: 'before', supported: true, previews: [] });
    await vi.advanceTimersByTimeAsync(0);
    expect(receive).not.toHaveBeenCalled();
    stop();
  });
});
