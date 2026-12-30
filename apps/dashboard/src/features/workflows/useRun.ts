import { useCallback, useEffect, useRef, useState } from 'react';
import { usePollingResource } from '../../shared/api/usePollingResource';
import { workflowsAPI } from './api';
import { isTerminal } from './model';
import type { Iteration, Run, Summary } from './types';

export function mergeHydratedIterations(
  run: Run,
  hydrated: ReadonlyMap<number, Iteration>,
): Run {
  if (hydrated.size === 0) return run;
  let changed = false;
  const iterations = run.iterations.map((it) => {
    if (!it.compacted) return it;
    const full = hydrated.get(it.number);
    if (!full) return it;
    changed = true;
    return full;
  });
  return changed ? { ...run, iterations } : run;
}

/** Coordinates SSE summary updates and coalesced runLatest refreshes. */
export function createSummarySync({
  runId,
  getRetained,
  fetchLatest,
  onAccept,
  isCancelled,
}: {
  runId: string;
  getRetained: () => Run | undefined;
  fetchLatest: () => Promise<Run>;
  onAccept: (run: Run) => void;
  isCancelled: () => boolean;
}) {
  let inFlight: Promise<void> | null = null;
  let pendingRefresh = false;

  const triggerRefresh = () => {
    if (inFlight) {
      pendingRefresh = true;
      return;
    }
    inFlight = fetchLatest()
      .then((next) => {
        if (!isCancelled()) onAccept(next);
      })
      .catch(() => {})
      .finally(() => {
        inFlight = null;
        if (pendingRefresh && !isCancelled()) {
          pendingRefresh = false;
          triggerRefresh();
        }
      });
  };

  const handleSummary = (summary: Summary) => {
    const retained = getRetained();
    if (retained?.id === runId && summary.updatedAt === retained.updatedAt) {
      if (summary.activity || retained.activity) {
        onAccept({ ...retained, activity: summary.activity });
      }
      return;
    }
    triggerRefresh();
  };

  return {
    handleSummary,
    waitForInFlight: async () => {
      if (inFlight) await inFlight;
    },
  };
}

export function useRun(runId: string, active: boolean) {
  const previous = useRef<Run | undefined>(undefined);
  const hydrated = useRef<Map<number, Iteration>>(new Map());
  const hydratedFor = useRef('');
  if (hydratedFor.current !== runId) {
    hydratedFor.current = runId;
    hydrated.current = new Map();
  }
  const [sseActive, setSseActive] = useState(false);
  const [loadingIteration, setLoadingIteration] = useState<number | null>(null);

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
      const latest = await workflowsAPI.runLatest(runId, signal);
      return mergeHydratedIterations(latest, hydrated.current);
    },
    [runId],
  );
  const {
    value: run,
    error: readError,
    refresh,
    accept: rawAccept,
  } = usePollingResource(read, active && !!runId && !sseActive, {
    pollMs: 2200,
  });
  previous.current = run;

  const accept = useCallback(
    (next: Run) => {
      rawAccept(mergeHydratedIterations(next, hydrated.current));
    },
    [rawAccept],
  );

  const hasRun = run?.id === runId;
  const terminal = hasRun && isTerminal(run.status);

  useEffect(() => {
    if (!active || !runId || !hasRun || terminal) {
      setSseActive(false);
      return;
    }
    const controller = new AbortController();
    let cancelled = false;
    const sync = createSummarySync({
      runId,
      getRetained: () => previous.current,
      fetchLatest: () => workflowsAPI.runLatest(runId, controller.signal),
      onAccept: (next) => {
        const merged = mergeHydratedIterations(next, hydrated.current);
        previous.current = merged;
        rawAccept(merged);
      },
      isCancelled: () => cancelled || controller.signal.aborted,
    });

    void workflowsAPI
      .streamRun(runId, controller.signal, sync.handleSummary, () => {
        if (!cancelled) setSseActive(true);
      })
      .catch(() => {})
      .finally(async () => {
        await sync.waitForInFlight();
        if (!cancelled) setSseActive(false);
      });

    return () => {
      cancelled = true;
      controller.abort();
      setSseActive(false);
    };
  }, [active, runId, hasRun, terminal, rawAccept]);

  const loadIteration = useCallback(
    async (number: number) => {
      const current = previous.current;
      if (!runId || current?.id !== runId || number < 1) return;
      const target = current.iterations.find((it) => it.number === number);
      if (!target?.compacted) return;
      if (hydrated.current.has(number)) {
        const merged = mergeHydratedIterations(current, hydrated.current);
        previous.current = merged;
        rawAccept(merged);
        return;
      }
      setLoadingIteration(number);
      try {
        const full = await workflowsAPI.iteration(runId, number);
        hydrated.current.set(number, full);
        const latest = previous.current;
        if (latest?.id === runId) {
          const merged = mergeHydratedIterations(latest, hydrated.current);
          previous.current = merged;
          rawAccept(merged);
        }
      } catch {
        // Keep the existing compacted summary visible if loading fails.
      } finally {
        setLoadingIteration((prev) => (prev === number ? null : prev));
      }
    },
    [runId, rawAccept],
  );

  return {
    run: run?.id === runId ? run : undefined,
    readError,
    refresh,
    accept,
    loadIteration,
    loadingIteration,
  };
}
