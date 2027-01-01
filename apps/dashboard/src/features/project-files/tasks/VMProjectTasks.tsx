import '../project-files.css';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { AppWindowProps } from '@cofy-x/axv-nextstep';
import { openVMProject } from '../../../shared/desktop/app-launchers';
import { useVMTaskPolling } from './useVMTaskPolling';
import { commandLabel, useVMTaskOperations } from './useVMTaskOperations';
import { VMTaskStatusBar } from './VMTaskStatusBar';
import { vmProjectsAPI } from '../../../shared/domains/projects/vm-api';
import type {
  VMProject,
  VMProjectBinding,
} from '../../../shared/domains/projects/vm-api';
import {
  currentTaskAttempt,
  taskFinished,
  vmTaskLogPageBytes,
} from '../../../shared/domains/projects/vm-task-api';
import type { VMTaskResult } from '../../../shared/domains/projects/vm-task-api';
import { VMTaskComposeForm } from './VMTaskComposeForm';
import { VMTaskDetailPane } from './VMTaskDetailPane';
import { VMTaskHistoryNav } from './VMTaskHistoryNav';
import { VMTaskNotices } from './VMTaskNotices';
import { VMTaskToolbar } from './VMTaskToolbar';

const describe = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

export function VMProjectTasks({
  window,
  desktop,
  interactive,
  recoveryKey,
}: AppWindowProps & { recoveryKey: string }) {
  const projectId = window.params.vmTasksProjectId!;
  const hostId = window.params.hostId || '';
  const mounted = useRef(false);
  const [feedback, setFeedback] = useState('');
  const [project, setProject] = useState<VMProject | null>(null);
  const [binding, setBinding] = useState<VMProjectBinding | null>(null);
  const [connectionError, setConnectionError] = useState('');
  const [focusRequest, setFocusRequest] = useState(0);
  const connectionGeneration = useRef(0);
  const resultSurface = useRef<HTMLElement>(null);
  const focusedTask = useRef('');
  const selectedId =
    typeof window.viewState.taskId === 'string' ? window.viewState.taskId : '';
  const [composing, setComposing] = useState(!selectedId);
  const [browsing, setBrowsing] = useState(false);
  const focusState = useRef({ interactive, composing, browsing });
  focusState.current = { interactive, composing, browsing };
  const composer = useRef<HTMLFormElement>(null);
  const taskList = useRef<HTMLElement>(null);
  const output = useRef<HTMLPreElement>(null);
  const displayedPage = useRef('');
  const attemptId =
    typeof window.viewState.attemptId === 'string'
      ? window.viewState.attemptId
      : '';
  const {
    results,
    loaded,
    pollError,
    logView,
    setLogView,
    logs,
    recordResult,
    refresh,
  } = useVMTaskPolling(
    { projectId, hostId, selectedId, attemptId },
    !!interactive,
  );
  const stale = !!pollError;
  const {
    requests,
    busy,
    action,
    error,
    pending,
    recoveryError,
    recovery,
    recover,
    retry,
    cancel,
    dismissRecovery,
    form,
  } = useVMTaskOperations({
    hostId,
    projectId,
    recoveryKey,
    mounted,
    binding,
    desktop,
    interactive: !!interactive,
    show,
    recordResult,
    setFeedback,
  });
  const selected = results.find((result) => result.task.id === selectedId);
  const hasSelectedResult = !!selected;
  const attempt = selected
    ? attemptId
      ? selected.attempts.find((item) => item.id === attemptId)
      : currentTaskAttempt(selected)
    : undefined;
  const logKey = `${selectedId}:${attempt?.id || ''}`;
  const logOffset = logView.key === logKey ? logView.offset : 0;
  const followLatest = logView.key === logKey && logView.follow;
  const log = logs[logKey];
  const pagePending =
    !!log && !followLatest && log.requestedOffset !== logOffset;
  const paginated =
    !!log &&
    (log.logBytes > vmTaskLogPageBytes || log.offset > 0 || logOffset > 0);
  const showLatest =
    !!attempt && (!taskFinished(attempt.status) || paginated || followLatest);

  function browse() {
    setComposing(false);
    setBrowsing(true);
    setFocusRequest(0);
    requestAnimationFrame(() => {
      if (
        mounted.current &&
        focusState.current.interactive &&
        focusState.current.browsing &&
        !focusState.current.composing
      )
        taskList.current?.focus({ preventScroll: true });
    });
  }

  function openFiles() {
    if (mounted.current)
      openVMProject(desktop, {
        hostId,
        projectId,
        title: `VM · ${project?.name || 'Project'}`,
      });
  }

  useEffect(() => {
    if (!log) return;
    const page = `${logKey}:${log.offset}:${followLatest}`;
    if (followLatest) output.current?.scrollTo(0, output.current.scrollHeight);
    else if (displayedPage.current !== page) output.current?.scrollTo(0, 0);
    displayedPage.current = page;
  }, [followLatest, log, logKey]);

  useEffect(() => {
    const key = `${selectedId}:${focusRequest}`;
    if (
      interactive &&
      focusRequest > 0 &&
      selectedId &&
      hasSelectedResult &&
      !composing &&
      !browsing &&
      focusedTask.current !== key
    ) {
      focusedTask.current = key;
      resultSurface.current?.focus({ preventScroll: true });
    }
  }, [
    interactive,
    selectedId,
    focusRequest,
    hasSelectedResult,
    composing,
    browsing,
  ]);

  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  async function connect() {
    const current = requests.getSnapshot();
    if (
      !mounted.current ||
      current.command.phase !== 'idle' ||
      current.recovery.kind !== 'empty'
    )
      return;
    const generation = ++connectionGeneration.current;
    setConnectionError('');
    setBinding(null);
    try {
      if (!hostId)
        throw new Error(
          'This project has no recorded host. Reopen it from Projects.',
        );
      const value = await vmProjectsAPI.binding(projectId, hostId);
      if (mounted.current && generation === connectionGeneration.current) {
        setProject(value.project);
        setBinding(value.binding);
        setFeedback('VM binding updated. Review the target before running.');
      }
    } catch (error) {
      if (mounted.current && generation === connectionGeneration.current) {
        setBinding(null);
        setConnectionError(describe(error));
      }
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    const generation = ++connectionGeneration.current;
    void (async () => {
      try {
        if (!hostId)
          throw new Error(
            'This project has no recorded host. Reopen it from Projects.',
          );
        const value = await vmProjectsAPI.binding(
          projectId,
          hostId,
          controller.signal,
        );
        if (
          !controller.signal.aborted &&
          generation === connectionGeneration.current
        ) {
          setProject(value.project);
          setBinding(value.binding);
        }
      } catch (error) {
        if (
          !controller.signal.aborted &&
          generation === connectionGeneration.current
        )
          setConnectionError(describe(error));
      }
    })();
    return () => {
      controller.abort();
    };
  }, [projectId, hostId]);

  function show(result: VMTaskResult) {
    setFocusRequest((value) => value + 1);
    setComposing(false);
    setBrowsing(false);
    recordResult(result);
    desktop.updateWindowState(window.id, {
      taskId: result.task.id,
      attemptId: result.attempt.id,
    });
  }

  return (
    <div className="vm-project-tasks">
      <VMTaskToolbar
        desktop={desktop}
        windowId={window.id}
        mounted={mounted}
        interactive={!!interactive}
        composing={composing}
        selectedId={selectedId}
        browsing={browsing}
        busy={busy}
        hasPending={!!pending}
        hasRecoveryError={!!recoveryError}
        onBrowse={browse}
        onToggleCompose={() => {
          setFocusRequest(0);
          setComposing((value) => !value);
          if (!composing)
            requestAnimationFrame(() => {
              if (
                mounted.current &&
                focusState.current.interactive &&
                focusState.current.composing
              )
                composer.current?.querySelector('textarea')?.focus();
            });
        }}
        onRefresh={refresh}
        onOpenFiles={openFiles}
        onReconnect={() => void connect()}
      />
      <VMTaskNotices
        interactive={!!interactive}
        busy={busy}
        action={action}
        hasPending={!!pending}
        error={error}
        pollError={pollError}
        connectionError={connectionError}
        recoveryError={recoveryError}
        stale={stale}
        recovery={recovery}
        onReconnect={() => void connect()}
        onReadRecovery={requests.readRecovery}
        onDismissRecovery={dismissRecovery}
        onRecoverPending={recover}
      />
      <div
        className={`vm-task-workspace${composing ? ' is-composing' : ''}${selectedId && !browsing ? ' is-reading' : ''}`}
      >
        <VMTaskHistoryNav
          taskListRef={taskList}
          loaded={loaded}
          pollError={pollError}
          results={results}
          selectedId={selectedId}
          interactive={!!interactive}
          commandLabel={commandLabel}
          onSelectTask={(result) => {
            setFocusRequest((value) => value + 1);
            setComposing(false);
            setBrowsing(false);
            desktop.updateWindowState(window.id, {
              taskId: result.task.id,
              attemptId: result.task.currentAttemptId,
            });
          }}
        />
        <VMTaskComposeForm
          composerRef={composer}
          {...form}
          composing={composing}
          interactive={!!interactive}
          busy={busy}
          hasPending={!!pending}
          hasRecoveryError={!!recoveryError}
          submitting={action === 'submit'}
          binding={binding}
          hostId={hostId}
          projectId={projectId}
          onFocusCapture={() => setFocusRequest(0)}
        />
        <VMTaskDetailPane
          resultSurfaceRef={resultSurface}
          outputRef={output}
          composing={composing}
          interactive={!!interactive}
          busy={busy}
          hasPending={!!pending}
          hasRecoveryError={!!recoveryError}
          binding={binding}
          hostId={hostId}
          projectId={projectId}
          selected={selected}
          attempt={attempt}
          commandLabel={commandLabel}
          log={log}
          logKey={logKey}
          logOffset={logOffset}
          followLatest={followLatest}
          pagePending={pagePending}
          paginated={paginated}
          showLatest={showLatest}
          pollError={pollError}
          onSelectAttempt={(nextAttemptId) =>
            desktop.updateWindowState(window.id, { attemptId: nextAttemptId })
          }
          onCancel={cancel}
          onRetry={retry}
          onLogViewChange={setLogView}
        />
      </div>
      <VMTaskStatusBar
        stale={stale}
        pollError={pollError}
        loaded={loaded}
        feedback={feedback}
        count={results.length}
      />
    </div>
  );
}
