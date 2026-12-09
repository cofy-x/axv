import { useEffect, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import { createPollingTask } from '../../../shared/api/polling-task';
import type { PollingTaskHandle } from '../../../shared/api/polling-task';
import {
  currentTaskAttempt,
  readVMTaskLog,
  vmTaskLogPageBytes,
  vmTasksAPI,
} from '../../../shared/domains/projects/vm-task-api';
import type { VMTaskResult } from '../../../shared/domains/projects/vm-task-api';

type LogPage = Awaited<ReturnType<typeof readVMTaskLog>>;

interface Selection {
  projectId: string;
  hostId: string;
  selectedId: string;
  attemptId: string;
}

interface LogView {
  key: string;
  offset: number;
  follow: boolean;
}

function replaceTask(items: VMTaskResult[], result: VMTaskResult) {
  return items.some((item) => item.task.id === result.task.id)
    ? items.map((item) => (item.task.id === result.task.id ? result : item))
    : [...items, result];
}

export function createVMTaskPolling({
  setResults,
  onListLoaded,
  onLog,
  onError,
  onReceipt,
}: {
  setResults: Dispatch<SetStateAction<VMTaskResult[]>>;
  onListLoaded: () => void;
  onLog: (key: string, page: LogPage) => void;
  onError: (message: string) => void;
  onReceipt: () => void;
}) {
  let active: PollingTaskHandle | null = null;

  function start(
    { projectId, hostId, selectedId, attemptId }: Selection,
    view: LogView,
  ) {
    active?.stop();
    const poller = createPollingTask({
      intervalMs: 2000,
      // Allow separate 30s requests for list, detail and a page with UTF-8 context.
      timeoutMs: 7 * 30000,
      async read({ signal }) {
        const { tasks } = await vmTasksAPI.list(projectId, hostId, signal);
        signal.throwIfAborted();
        const detail = selectedId
          ? await vmTasksAPI.get(projectId, hostId, selectedId, signal)
          : undefined;
        signal.throwIfAborted();
        setResults(detail ? replaceTask(tasks, detail) : tasks);
        onListLoaded();
        if (detail) {
          const attempt = attemptId
            ? detail.attempts.find((item) => item.id === attemptId)
            : currentTaskAttempt(detail);
          if (attempt) {
            const key = `${selectedId}:${attempt.id}`;
            const offset =
              key !== view.key
                ? 0
                : view.follow
                  ? Math.max(0, attempt.cachedBytes - vmTaskLogPageBytes)
                  : view.offset;
            const page = await readVMTaskLog(
              projectId,
              hostId,
              selectedId,
              attempt.id,
              signal,
              offset,
            );
            signal.throwIfAborted();
            onLog(key, page);
          }
        }
        onError('');
      },
      onError: (error) =>
        onError(error instanceof Error ? error.message : String(error)),
    });
    active = poller;
    poller.start();
    return () => {
      poller.stop();
      if (active === poller) active = null;
    };
  }

  function recordResult(result: VMTaskResult) {
    active?.stop();
    setResults((items) => replaceTask(items, result));
    onReceipt();
  }

  return { start, recordResult };
}

export function useVMTaskPolling(
  { projectId, hostId, selectedId, attemptId }: Selection,
  interactive: boolean,
) {
  const [results, setResults] = useState<VMTaskResult[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [pollError, setPollError] = useState('');
  const [revision, setRevision] = useState(0);
  const [logs, setLogs] = useState<Record<string, LogPage>>({});
  const [logView, setLogView] = useState<LogView>({
    key: '',
    offset: 0,
    follow: false,
  });
  const [polling] = useState(() =>
    createVMTaskPolling({
      setResults,
      onListLoaded: () => setLoaded(true),
      onLog: (key, page) => setLogs((current) => ({ ...current, [key]: page })),
      onError: setPollError,
      onReceipt: () => setRevision((v) => v + 1),
    }),
  );
  useEffect(() => {
    if (!interactive || !hostId) return;
    return polling.start({ projectId, hostId, selectedId, attemptId }, logView);
  }, [
    projectId,
    hostId,
    selectedId,
    attemptId,
    logView,
    polling,
    interactive,
    revision,
  ]);

  return {
    results,
    loaded,
    pollError,
    logs,
    logView,
    setLogView,
    recordResult: polling.recordResult,
    refresh: () => setRevision((v) => v + 1),
  };
}
