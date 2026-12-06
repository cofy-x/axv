import type { RefObject } from 'react';
import { currentTaskAttempt } from '../../../shared/domains/projects/vm-task-api';
import type { VMTaskResult } from '../../../shared/domains/projects/vm-task-api';

const timeLabel = (value: string) =>
  new Date(value).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });

interface VMTaskHistoryNavProps {
  taskListRef: RefObject<HTMLElement | null>;
  loaded: boolean;
  pollError: string;
  results: VMTaskResult[];
  selectedId: string;
  interactive: boolean;
  commandLabel: (result: VMTaskResult) => string;
  onSelectTask: (result: VMTaskResult) => void;
}

export function VMTaskHistoryNav({
  taskListRef,
  loaded,
  pollError,
  results,
  selectedId,
  interactive,
  commandLabel,
  onSelectTask,
}: VMTaskHistoryNavProps) {
  return (
    <nav
      aria-label="Project tasks"
      className="vm-task-list"
      ref={taskListRef}
      tabIndex={-1}
    >
      <h2>Task history</h2>
      {!loaded && !pollError && <p role="status">Loading tasks…</p>}
      {loaded && !results.length && <p>No project tasks yet.</p>}
      {results.map((result) => {
        const current = currentTaskAttempt(result);
        return (
          <button
            key={result.task.id}
            title={commandLabel(result)}
            disabled={!interactive}
            aria-current={selectedId === result.task.id ? 'true' : undefined}
            onClick={() => onSelectTask(result)}
          >
            <strong>{commandLabel(result)}</strong>
            <span>
              {current
                ? `${current.status} · Attempt ${current.number}`
                : 'Current attempt unavailable'}
            </span>
            <small>
              <time dateTime={result.task.createdAt}>
                {timeLabel(result.task.createdAt)}
              </time>{' '}
              · {result.task.id.slice(-8)}
            </small>
          </button>
        );
      })}
    </nav>
  );
}
