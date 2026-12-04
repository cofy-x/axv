import { StatusBar } from '@cofy-x/axv-nextstep';

export function VMTaskStatusBar({
  stale,
  pollError,
  feedback,
  loaded,
  count,
}: {
  stale: boolean;
  pollError: string;
  feedback: string;
  loaded: boolean;
  count: number;
}) {
  return (
    <StatusBar>
      <span title={stale ? pollError : feedback}>
        {stale
          ? 'Task state unavailable'
          : feedback ||
            (loaded
              ? `${count} project ${count === 1 ? 'task' : 'tasks'}`
              : 'Loading tasks…')}
      </span>
    </StatusBar>
  );
}
