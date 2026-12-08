import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  startInitializationPolling,
  acceptInitializationReceipt,
} from './initialization-polling';
import { vmTasksAPI } from '../../../shared/domains/projects/vm-task-api';
import type { VMTaskResult } from '../../../shared/domains/projects/vm-task-api';
import {
  repositoryURLAllowed,
  validPendingInitialization,
} from './vm-init-api';

describe('VM project repository URLs', () => {
  it('accepts guest Git HTTPS and SSH identities', () => {
    for (const url of [
      '',
      'https://github.com/cofy-x/axv.git',
      'ssh://git@github.com/cofy-x/axv.git',
      'git@github.com:cofy-x/axv.git',
    ])
      expect(repositoryURLAllowed(url)).toBe(true);
  });

  it('rejects credentials and executable/local Git transports before browser recovery is saved', () => {
    for (const url of [
      'https://token@host/repo',
      'https://@host/repo',
      'https://host',
      'https://user:secret@host/repo',
      'ssh://git:secret@host/repo',
      'https://host/repo?token=secret',
      'https://host/repo?',
      'https://host/repo#secret',
      'file:///projects/repo',
      'ext::sh command',
      '--upload-pack=command',
      'https://host/repo\ncommand',
    ])
      expect(repositoryURLAllowed(url)).toBe(false);
  });
});

// Recovery may resume only the captured guest environment and typed intent.
describe('VM initialization recovery identity', () => {
  const binding = {
    hostId: 'host-original',
    projectId: 'volume-workspace',
    projectRevision: 1,
    volumeId: 'volume-original',
    volumeRevision: 3,
    machineId: 'vm-original',
    bootId: 'boot-original',
    instanceId: 'guest-original',
  };
  const pending = {
    version: 1 as const,
    hostId: binding.hostId,
    volumeId: binding.volumeId,
    volumeRevision: binding.volumeRevision,
    machineId: binding.machineId,
    bootId: binding.bootId,
    instanceId: binding.instanceId,
    requestId: 'request-original',
    rootRequestId: 'workspace-original',
    directory: 'new-project',
    repository: '',
    name: '',
    submission: {
      requestId: 'request-original',
      binding,
      directory: 'new-project',
      repository: '',
      name: '',
    },
  };
  it('measures pending request IDs in bytes and submitted IDs in UTF-16 code units', () => {
    const requestId = 'éééé';
    expect(
      validPendingInitialization({
        ...pending,
        requestId,
        submission: undefined,
      }),
    ).toBe(true);
    expect(
      validPendingInitialization({
        ...pending,
        requestId,
        submission: { ...pending.submission, requestId },
      }),
    ).toBe(false);
  });
  it('rejects changed environment and payloads rather than reconstructing submissions', () => {
    expect(validPendingInitialization(pending)).toBe(true);
    for (const submission of [
      { ...pending.submission, binding: { ...binding, bootId: 'new-boot' } },
      { ...pending.submission, directory: 'new-directory' },
      { ...pending.submission, requestId: 'another-request' },
      { ...pending.submission, binding: { ...binding, projectRevision: 0 } },
    ])
      expect(validPendingInitialization({ ...pending, submission })).toBe(
        false,
      );
    expect(
      validPendingInitialization({
        ...pending,
        repository: 'https://secret@host/repo',
      }),
    ).toBe(false);
    expect(validPendingInitialization({ ...pending, name: ' padded ' })).toBe(
      false,
    );
  });

  const attempt = {
    id: 'attempt',
    taskId: 'task',
    number: 1,
    binding,
    requestId: pending.requestId,
    root: '',
    rootIdentity: 'root',
    status: 'running',
    guestFinal: false,
    createdAt: '',
    logBytes: 0,
    cachedBytes: 0,
    logLimited: false,
    cancelRequested: false,
  };
  const running: VMTaskResult = {
    task: {
      hostId: binding.hostId,
      projectId: binding.projectId,
      id: attempt.taskId,
      requestId: attempt.requestId,
      createdAt: '',
      currentAttemptId: attempt.id,
      spec: {
        argv: [],
        directory: '',
        limits: {
          timeoutSeconds: 900,
          cpus: 1,
          memoryMiB: 512,
          maxProcesses: 64,
          maxLogBytes: 1024,
        },
        initialization: { directory: pending.directory },
      },
    },
    attempt,
    attempts: [attempt],
  };

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('delays the first lookup, retries the original request and stops on its terminal receipt', async () => {
    vi.useFakeTimers();
    const terminal = { ...running, attempt: { ...attempt, status: 'failed' } };
    const recover = vi
      .spyOn(vmTasksAPI, 'recover')
      .mockResolvedValueOnce({
        ...running,
        task: { ...running.task, requestId: 'other-request' },
      })
      .mockResolvedValueOnce(running)
      .mockResolvedValue(terminal);
    const receive = vi.fn();
    const fail = vi.fn();
    startInitializationPolling(pending.submission, receive, fail);
    await vi.advanceTimersByTimeAsync(1499);
    expect(recover).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(recover).toHaveBeenCalledWith(
      binding.projectId,
      binding.hostId,
      pending.requestId,
      expect.any(AbortSignal),
    );
    expect(receive).not.toHaveBeenCalled();
    expect(fail.mock.calls[0]?.[0]).toMatchObject({
      message: expect.stringContaining('original typed initialization'),
    });
    await vi.advanceTimersByTimeAsync(3000);
    expect(receive.mock.calls.map(([value]) => value)).toEqual([
      running,
      terminal,
    ]);
    await vi.advanceTimersByTimeAsync(3000);
    expect(recover).toHaveBeenCalledTimes(3);
    expect(acceptInitializationReceipt(terminal, running)).toBe(terminal);
    const another = {
      ...running,
      attempt: { ...attempt, id: 'another-attempt' },
    };
    expect(acceptInitializationReceipt(terminal, another)).toBe(another);
  });

  it('cancels the initial delay and ignores late recovery replies after suspension', async () => {
    vi.useFakeTimers();
    let resolve!: (value: VMTaskResult) => void;
    const recover = vi.spyOn(vmTasksAPI, 'recover').mockImplementation(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    const receive = vi.fn();
    const fail = vi.fn();
    startInitializationPolling(pending.submission, receive, fail)();
    await vi.advanceTimersByTimeAsync(2000);
    expect(recover).not.toHaveBeenCalled();
    const stop = startInitializationPolling(pending.submission, receive, fail);
    await vi.advanceTimersByTimeAsync(1500);
    stop();
    expect(recover.mock.calls[0][3]?.aborted).toBe(true);
    resolve(running);
    await vi.advanceTimersByTimeAsync(3000);
    expect(receive).not.toHaveBeenCalled();
    expect(fail).not.toHaveBeenCalled();
    expect(recover).toHaveBeenCalledOnce();
  });
});
