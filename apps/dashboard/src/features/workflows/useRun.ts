import { useCallback, useRef } from 'react';
import { usePollingResource } from '../../shared/api/usePollingResource';
import { workflowsAPI } from './api';
import type { Run } from './types';

export function useRun(runId: string, active: boolean) {
  const previous = useRef<Run | undefined>(undefined);
  const read = useCallback(
    async (signal: AbortSignal) => {
      const retained = previous.current;
      if (retained?.id === runId) {
        const summary = await workflowsAPI.summary(runId, signal);
        if (
          summary.id === retained.id &&
          summary.updatedAt === retained.updatedAt
        )
          return summary.activity || retained.activity
            ? { ...retained, activity: summary.activity }
            : retained;
      }
      return workflowsAPI.run(runId, signal);
    },
    [runId],
  );
  const {
    value: run,
    error: readError,
    refresh,
    accept,
  } = usePollingResource(read, active && !!runId, { pollMs: 2200 });
  previous.current = run;

  return {
    run: run?.id === runId ? run : undefined,
    readError,
    refresh,
    accept,
  };
}
