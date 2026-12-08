import { afterEach, describe, expect, it, test, vi } from 'vitest';
import { startBackupOperationPolling } from './useBackupOperationPolling';
import * as backupAPI from './vm-backup-api';
import { replaceVMRecoveryRecord } from '../vm-workflow-recovery';
import { readBackupRecovery } from './vm-backup-api';

const receipt = {
  version: 1,
  action: {
    kind: 'backup',
    hostId: 'host-a',
    projectId: 'project-a',
    values: {
      requestId: 'retained-request',
      projectRevision: 1,
      volumeRevision: 2,
      machineId: 'original-vm',
      machineRevision: 3,
      name: 'Snapshot',
    },
  },
  operationId: 'original-operation',
};

test('recovery preserves the accepted operation and exact reviewed payload', () => {
  expect(
    readBackupRecovery(JSON.stringify(receipt), 'host-a', 'project-a'),
  ).toEqual(receipt);
  expect(() =>
    readBackupRecovery(JSON.stringify(receipt), 'host-a', 'other-project'),
  ).toThrow();
  expect(() =>
    readBackupRecovery(JSON.stringify(receipt), 'other-host', 'project-a'),
  ).toThrow();
});

test('recovery rejects free routes and a bind request for another source project', () => {
  expect(() =>
    readBackupRecovery(
      JSON.stringify({
        ...receipt,
        action: { ...receipt.action, path: 'projects/other-project/backups' },
      }),
      'host-a',
      'project-a',
    ),
  ).toThrow();
  const action = {
    kind: 'bind',
    hostId: 'host-a',
    projectId: 'project-a',
    backupId: 'original-backup',
    values: {
      requestId: 'retained-request',
      sourceProjectId: 'other-project',
      volumeId: 'restored-volume',
      volumeRevision: 2,
      machineId: 'restored-vm',
      name: 'Recovered',
    },
  };
  expect(() =>
    readBackupRecovery(
      JSON.stringify({ version: 1, action }),
      'host-a',
      'project-a',
    ),
  ).toThrow();
});

describe('tracking a recovered backup operation', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const raw = JSON.stringify(receipt, null, 2);
  const pending = readBackupRecovery(raw, 'host-a', 'project-a');
  const terminal = {
    id: receipt.operationId,
    requestId: receipt.action.values.requestId,
    machineId: 'vm',
    action: 'backup',
    status: 'succeeded',
    createdAt: '',
  };

  it.each([{ id: 'another-operation' }, { requestId: 'another-request' }])(
    'retains the captured record for mismatched identity %o, then clears exactly its original bytes',
    async (mismatch) => {
      vi.useFakeTimers();
      const read = vi
        .spyOn(backupAPI, 'backupOperation')
        .mockResolvedValueOnce({ ...terminal, ...mismatch })
        .mockResolvedValue(terminal);
      const clear = vi.fn().mockResolvedValue(null);
      const receive = vi.fn();
      const finish = vi.fn();
      const fail = vi.fn();
      startBackupOperationPolling(pending, raw, clear, receive, finish, fail);
      await vi.advanceTimersByTimeAsync(0);
      expect(read).toHaveBeenCalledWith(
        'host-a',
        receipt.operationId,
        expect.any(AbortSignal),
      );
      expect(fail.mock.calls[0]?.[0]).toMatchObject({
        message: 'The host returned another operation identity.',
      });
      expect(clear).not.toHaveBeenCalled();
      expect(receive).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(6000);
      expect(clear).toHaveBeenCalledExactlyOnceWith(null, raw);
      expect(finish).toHaveBeenCalledExactlyOnceWith(terminal);
      expect(read).toHaveBeenCalledTimes(2);
    },
  );

  it('keeps a newer recovery record when the old operation finishes', async () => {
    vi.useFakeTimers();
    vi.spyOn(backupAPI, 'backupOperation').mockResolvedValue(terminal);
    const records = new Map([['key', raw]]);
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => records.get(key),
      removeItem: (key: string) => records.delete(key),
    });
    vi.stubGlobal('navigator', {
      locks: { request: async (_key: string, apply: () => void) => apply() },
    });
    const finish = vi.fn();
    const fail = vi.fn();
    const stop = startBackupOperationPolling(
      pending,
      raw,
      async (next, expected) => {
        await replaceVMRecoveryRecord('key', expected, next);
        return next;
      },
      vi.fn(),
      finish,
      fail,
    );
    records.set('key', 'a newer request');
    await vi.advanceTimersByTimeAsync(0);
    expect(records.get('key')).toBe('a newer request');
    expect(fail.mock.calls[0]?.[0]).toMatchObject({
      message: expect.stringContaining('record changed'),
    });
    expect(finish).not.toHaveBeenCalled();
    stop?.();
  });
});
