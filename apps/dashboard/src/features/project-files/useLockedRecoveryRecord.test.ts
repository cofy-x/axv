import { afterEach, describe, expect, it, vi } from 'vitest';
import { replaceVMRecoveryRecord } from './vm-workflow-recovery';

function createMemoryStorage() {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
    removeItem: (key: string) => {
      data.delete(key);
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('locked recovery storage CAS contract', () => {
  it('writes and clears values under Web Locks when the expected bytes match', async () => {
    const storage = createMemoryStorage();
    vi.stubGlobal('localStorage', storage);
    vi.stubGlobal('navigator', {
      locks: {
        request: async (_key: string, fn: () => unknown) => await fn(),
      },
    });

    await replaceVMRecoveryRecord('rec', null, '{"version":1}');
    expect(storage.getItem('rec')).toBe('{"version":1}');

    await replaceVMRecoveryRecord('rec', '{"version":1}', null);
    expect(storage.getItem('rec')).toBeNull();
  });

  it('rejects writes when another tab modified the stored record', async () => {
    const storage = createMemoryStorage();
    storage.setItem('rec', '{"version":2}');
    vi.stubGlobal('localStorage', storage);
    vi.stubGlobal('navigator', {
      locks: {
        request: async (_key: string, fn: () => unknown) => await fn(),
      },
    });

    await expect(
      replaceVMRecoveryRecord('rec', '{"version":1}', null),
    ).rejects.toThrow('original recovery record changed');
    expect(storage.getItem('rec')).toBe('{"version":2}');
  });

  it('fails closed when Web Locks are unavailable', async () => {
    const storage = createMemoryStorage();
    vi.stubGlobal('localStorage', storage);
    vi.stubGlobal('navigator', {});

    await expect(
      replaceVMRecoveryRecord('rec', null, '{"version":1}'),
    ).rejects.toThrow('Web Locks');
    expect(storage.getItem('rec')).toBeNull();
  });
});
