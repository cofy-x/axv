import { afterEach, describe, expect, it, vi } from 'vitest';
import * as vmTaskApi from '../../../shared/domains/projects/vm-task-api';
import type { VMTaskResult } from '../../../shared/domains/projects/vm-task-api';
import { cacheTaskLogPage, createVMTaskPolling } from './useVMTaskPolling';

function makeTask(
  taskId: string,
  attemptId: string,
  status: string,
  guestFinal: boolean,
  logBytes = 100,
): VMTaskResult {
  const attempt = {
    id: attemptId,
    taskId,
    number: 1,
    binding: {
      hostId: 'host-1',
      projectId: 'proj-1',
      projectRevision: 1,
      volumeId: 'vol-1',
      volumeRevision: 1,
      machineId: 'vm-1',
      bootId: 'boot-1',
      instanceId: 'inst-1',
    },
    root: 'repo',
    rootIdentity: 'root-1',
    requestId: `req-${taskId}`,
    status,
    guestFinal,
    createdAt: '2026-01-01T00:00:00Z',
    logBytes,
    cachedBytes: logBytes,
    logLimited: false,
    cancelRequested: false,
  };
  return {
    task: {
      id: taskId,
      hostId: 'host-1',
      projectId: 'proj-1',
      requestId: `req-${taskId}`,
      spec: {
        argv: ['/bin/sh', '-lc', 'echo ok'],
        directory: '',
        limits: {
          timeoutSeconds: 60,
          cpus: 1,
          memoryMiB: 256,
          maxProcesses: 16,
          maxLogBytes: 1024 * 1024,
        },
      },
      currentAttemptId: attemptId,
      createdAt: '2026-01-01T00:00:00Z',
    },
    attempt,
    attempts: [attempt],
  };
}

function makeLogPage(offset = 0, logBytes = 100) {
  return {
    text: 'output',
    requestedOffset: offset,
    offset,
    nextOffset: logBytes,
    displayedBytes: Math.max(0, logBytes - offset),
    logBytes,
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('createVMTaskPolling', () => {
  it('skips get and readVMTaskLog for finalized attempts with complete cached logs', async () => {
    vi.useFakeTimers();
    const finished = makeTask('task-1', 'att-1', 'succeeded', true, 100);
    const listSpy = vi
      .spyOn(vmTaskApi.vmTasksAPI, 'list')
      .mockResolvedValue({ tasks: [finished] });
    const getSpy = vi.spyOn(vmTaskApi.vmTasksAPI, 'get');
    const logSpy = vi
      .spyOn(vmTaskApi, 'readVMTaskLog')
      .mockResolvedValue(makeLogPage(0, 100));

    let cachedLogs: Record<string, ReturnType<typeof makeLogPage>> = {};
    const polling = createVMTaskPolling({
      setResults: vi.fn(),
      onListLoaded: vi.fn(),
      onLog: (key, page) => {
        cachedLogs = cacheTaskLogPage(cachedLogs, key, page);
      },
      getLog: (key) => cachedLogs[key],
      onError: vi.fn(),
      onReceipt: vi.fn(),
    });

    const stop = polling.start(
      {
        projectId: 'proj-1',
        hostId: 'host-1',
        selectedId: 'task-1',
        attemptId: 'att-1',
      },
      { key: 'task-1:att-1', offset: 0, follow: false },
    );

    await vi.advanceTimersByTimeAsync(0);
    expect(listSpy).toHaveBeenCalledTimes(1);
    expect(getSpy).not.toHaveBeenCalled();
    expect(logSpy).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(2000);
    expect(listSpy).toHaveBeenCalledTimes(2);
    expect(getSpy).not.toHaveBeenCalled();
    expect(logSpy).toHaveBeenCalledTimes(1);
    stop();
  });

  it('continues polling get and logs for active attempts', async () => {
    vi.useFakeTimers();
    const running = makeTask('task-2', 'att-2', 'running', false, 50);
    vi.spyOn(vmTaskApi.vmTasksAPI, 'list').mockResolvedValue({
      tasks: [running],
    });
    const getSpy = vi
      .spyOn(vmTaskApi.vmTasksAPI, 'get')
      .mockResolvedValue(running);
    const logSpy = vi
      .spyOn(vmTaskApi, 'readVMTaskLog')
      .mockResolvedValue(makeLogPage(0, 50));

    let cachedLogs: Record<string, ReturnType<typeof makeLogPage>> = {};
    const polling = createVMTaskPolling({
      setResults: vi.fn(),
      onListLoaded: vi.fn(),
      onLog: (key, page) => {
        cachedLogs = cacheTaskLogPage(cachedLogs, key, page);
      },
      getLog: (key) => cachedLogs[key],
      onError: vi.fn(),
      onReceipt: vi.fn(),
    });

    const stop = polling.start(
      {
        projectId: 'proj-1',
        hostId: 'host-1',
        selectedId: 'task-2',
        attemptId: 'att-2',
      },
      { key: 'task-2:att-2', offset: 0, follow: false },
    );

    await vi.advanceTimersByTimeAsync(0);
    expect(getSpy).toHaveBeenCalledTimes(1);
    expect(logSpy).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(2000);
    expect(getSpy).toHaveBeenCalledTimes(2);
    expect(logSpy).toHaveBeenCalledTimes(2);
    stop();
  });

  it('bounds the cached task logs to 10 entries in LRU order', () => {
    let cache: Record<string, ReturnType<typeof makeLogPage>> = {};
    for (let i = 1; i <= 11; i++) {
      cache = cacheTaskLogPage(cache, `t:${i}`, makeLogPage(0, i));
    }
    expect(Object.keys(cache)).toHaveLength(10);
    expect(cache['t:1']).toBeUndefined();
    expect(cache['t:2']).toBeDefined();
    expect(cache['t:11']).toBeDefined();

    // Touching t:2 moves it to the most-recent slot so t:3 is evicted next.
    cache = cacheTaskLogPage(cache, 't:2', makeLogPage(0, 22));
    cache = cacheTaskLogPage(cache, 't:12', makeLogPage(0, 12));
    expect(Object.keys(cache)).toHaveLength(10);
    expect(cache['t:2']).toBeDefined();
    expect(cache['t:3']).toBeUndefined();
  });

  it('skips re-fetching a finalized full page trimmed by UTF-8 boundaries at both ends', async () => {
    vi.useFakeTimers();
    const pageSize = vmTaskApi.vmTaskLogPageBytes;
    const offset = 1000;
    const totalBytes = offset + pageSize * 2;
    const finished = makeTask(
      'task-utf8',
      'att-utf8',
      'succeeded',
      true,
      totalBytes,
    );
    vi.spyOn(vmTaskApi.vmTasksAPI, 'list').mockResolvedValue({
      tasks: [finished],
    });
    vi.spyOn(vmTaskApi.vmTasksAPI, 'get');
    const logSpy = vi.spyOn(vmTaskApi, 'readVMTaskLog').mockResolvedValue({
      text: 'trimmed-utf8-page',
      requestedOffset: offset,
      offset: offset + 3,
      nextOffset: offset + pageSize - 3,
      displayedBytes: pageSize - 6,
      logBytes: totalBytes,
    });

    let cachedLogs: Record<
      string,
      Awaited<ReturnType<typeof vmTaskApi.readVMTaskLog>>
    > = {};
    const polling = createVMTaskPolling({
      setResults: vi.fn(),
      onListLoaded: vi.fn(),
      onLog: (key, page) => {
        cachedLogs = cacheTaskLogPage(cachedLogs, key, page);
      },
      getLog: (key) => cachedLogs[key],
      onError: vi.fn(),
      onReceipt: vi.fn(),
    });

    const stop = polling.start(
      {
        projectId: 'proj-1',
        hostId: 'host-1',
        selectedId: 'task-utf8',
        attemptId: 'att-utf8',
      },
      { key: 'task-utf8:att-utf8', offset, follow: false },
    );

    await vi.advanceTimersByTimeAsync(0);
    expect(logSpy).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(2000);
    expect(logSpy).toHaveBeenCalledTimes(1);
    stop();
  });
});
