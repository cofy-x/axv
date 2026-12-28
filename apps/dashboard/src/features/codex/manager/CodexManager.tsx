import '../codex.css';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { Button, StatusBar } from '@cofy-x/axv-nextstep';
import type { AppWindowProps } from '@cofy-x/axv-nextstep';
import {
  isVMSession,
  projectName,
  sessionTitle,
  sessionCanEnd,
} from '../../../shared/domains/codex/api';
import { CodexFolderPicker } from './CodexFolderPicker';
import { CodexManagerToolbar } from './CodexManagerToolbar';
import { CodexSessionListSection } from './CodexSessionListSection';
import { useCodexManagerActions } from './useCodexManagerActions';
import { useCodexManagerCommands } from './useCodexManagerCommands';
import { useCodexManagerFocus } from './useCodexManagerFocus';
import { useCodexSessionInventory } from './useCodexSessionInventory';
import { VMNewSessionPanel } from './VMNewSessionPanel';
import { useCodexAvailability } from '../../../shared/domains/codex/CodexContext';
import {
  openCodexEnvironment,
  openCodexSession,
} from '../../../shared/desktop/app-launchers';
import { useHostFolderPicker } from './use-host-folder-picker';
import { useDraftNamespace } from '../../../shared/drafts/context';
import { useWindowCommands } from '../../../shared/desktop/WindowCommandsContext';
import { hasActivityAction } from '../../../shared/domains/codex/activity';

export function CodexManager({
  desktop,
  window,
  visible = true,
  interactive = true,
}: AppWindowProps) {
  const commands = useWindowCommands();
  const {
    open: choosingFolder,
    path,
    directories,
    error: directoryError,
    browsing,
    changePath,
    browse: readDirectory,
    show: showFolderPicker,
    close: closeFolderPicker,
  } = useHostFolderPicker();
  const namespace = useDraftNamespace();
  const { info, loading, error, status } = useCodexAvailability();
  const canStart = info?.ready === true && !loading && !error;
  const defaultProjectPath = info?.defaultProjectPath;
  const environmentIssue =
    error ||
    (info && !info.ready
      ? info.reason || 'Set up the host environment before starting a session.'
      : '');
  const setTitle = desktop.setTitle;
  const request = window.viewState.newVmRequest;
  const hostFolderRequest = window.viewState.newHostFolderRequest;
  const hostFolderPath =
    typeof window.viewState.newHostFolderPath === 'string'
      ? window.viewState.newHostFolderPath
      : undefined;
  const vmParam = (key: string) => {
    const value = request ? window.viewState[key] : window.params[key];
    return typeof value === 'string' ? value : undefined;
  };
  const initialMachineId = vmParam('newVmMachineId');
  const [choosingVM, setChoosingVM] = useState(!!initialMachineId);
  const closeVMPicker = () => {
    setChoosingVM(false);
    if (request)
      desktop.updateWindowState(window.id, {
        newVmRequest: undefined,
        newVmMachineId: undefined,
        newVmHostId: undefined,
        newVmProjectId: undefined,
        newVmProjectPath: undefined,
      });
  };
  const [targetFilter, setTargetFilter] = useState<'all' | 'host' | 'vm'>(
    'all',
  );
  const [baseFilter, setBaseFilter] = useState<'unarchived' | 'archived'>(
    'unarchived',
  );
  const [showAttention, setShowAttention] = useState(false);
  const managerElement = useRef<HTMLDivElement>(null);
  const defaultFolder = useRef<HTMLDetailsElement>(null);
  const actionFocus = useRef<HTMLElement | null>(null);
  const actionFocusRow = useRef(0);
  const browseFocus = useRef<HTMLElement | null>(null);
  const returnFolderFocus = useRef(false);
  const launchIntent = useRef<object | null>(null);
  const activeManager = useRef(false);
  const mounted = useRef(false);
  const {
    sessions,
    setSessions,
    vmMachines,
    sessionsLoaded,
    projects,
    projectError,
    sessionError,
    refresh,
    refreshProjects,
  } = useCodexSessionInventory({
    visible,
    mounted,
    launchIntent,
    browseFocus,
  });

  useLayoutEffect(() => {
    activeManager.current =
      visible && interactive && desktop.activeWindowId === window.id;
    if (!activeManager.current) {
      launchIntent.current = null;
      browseFocus.current = null;
    }
  }, [visible, interactive, desktop.activeWindowId, window.id]);
  const mayFocus = useCallback(
    () =>
      activeManager.current &&
      document.visibilityState === 'visible' &&
      document.hasFocus(),
    [],
  );

  useEffect(() => {
    if (initialMachineId) {
      setChoosingVM(true);
      closeFolderPicker();
    }
  }, [initialMachineId, request, closeFolderPicker]);

  useEffect(() => {
    if (!hostFolderRequest || !hostFolderPath) return;
    setChoosingVM(false);
    if (defaultFolder.current) defaultFolder.current.open = false;
    showFolderPicker(hostFolderPath);
    desktop.updateWindowState(window.id, {
      newHostFolderRequest: undefined,
      newHostFolderPath: undefined,
    });
  }, [hostFolderRequest, hostFolderPath, showFolderPicker, desktop, window.id]);

  useEffect(() => {
    setTitle(window.id, 'Codex');
  }, [setTitle, window.id]);

  const browse = (next?: string) => {
    const target = document.activeElement;
    browseFocus.current =
      target instanceof HTMLElement &&
      target.closest('#codex-folder-picker') &&
      managerElement.current?.contains(target)
        ? target
        : null;
    void readDirectory(next);
  };
  const closePicker = useCallback(
    (restoreFocus = false) => {
      browseFocus.current = null;
      returnFolderFocus.current = restoreFocus;
      closeFolderPicker();
    },
    [closeFolderPicker],
  );
  const {
    reviewing,
    changingMetadata,
    continuing,
    pendingRequestId,
    creating,
    ending,
    actionError,
    setActionError,
    startNotice,
    setStartNotice,
    create,
    end,
    changeMetadata,
    continueSession,
    review,
  } = useCodexManagerActions({
    desktop,
    databaseId: namespace.databaseId,
    canStart,
    setSessions,
    mounted,
    launchIntent,
    mayFocus,
    refresh,
    refreshProjects,
    closePicker,
    onSessionLive: () => {
      setBaseFilter('unarchived');
      setShowAttention(false);
    },
  });
  const toggleFolderPicker = () => {
    if (choosingFolder) {
      closePicker(true);
      return;
    }
    if (defaultFolder.current) {
      defaultFolder.current.open = false;
      defaultFolder.current.scrollIntoView({ block: 'nearest' });
    }
    showFolderPicker();
  };
  const hasVMSessions = sessions.some(isVMSession);
  const showVMControls = vmMachines.length > 0 || hasVMSessions || choosingVM;
  const scopedSessions =
    targetFilter === 'all'
      ? sessions
      : targetFilter === 'vm'
        ? sessions.filter(isVMSession)
        : sessions.filter((session) => !isVMSession(session));
  const attentionCount = scopedSessions.filter((session) =>
    hasActivityAction(session.activity),
  ).length;
  const filter = showAttention && attentionCount > 0 ? 'attention' : baseFilter;
  useEffect(() => {
    if (showAttention && attentionCount === 0) setShowAttention(false);
  }, [showAttention, attentionCount]);
  useCodexManagerFocus({
    managerElement,
    actionFocus,
    actionFocusRow,
    browseFocus,
    returnFolderFocus,
    launchIntent,
    browsing,
    choosingFolder,
    sessions,
    filter,
    baseFilter,
    activeWindowId: desktop.activeWindowId,
    interactive,
    visible,
    windowId: window.id,
    mayFocus,
  });
  const workingCount = scopedSessions.filter(
    (session) => session.activity?.state === 'working',
  ).length;
  const sessionNameCounts = new Map<string, number>();
  for (const session of scopedSessions) {
    const title = sessionTitle(session);
    sessionNameCounts.set(title, (sessionNameCounts.get(title) || 0) + 1);
  }
  const visibleSessions = scopedSessions.filter((session) =>
    filter === 'attention'
      ? hasActivityAction(session.activity)
      : !!session.archivedAt === (filter === 'archived'),
  );
  const recentProjects = projects.filter(
    (project) => project.path !== defaultProjectPath,
  );
  const canCreateSession = creating === null && canStart;
  const canChooseFolder = creating === null && (choosingFolder || canStart);
  useCodexManagerCommands({
    commands,
    windowId: window.id,
    visible,
    interactive,
    activeWindowId: desktop.activeWindowId,
    canCreateSession,
    canChooseFolder,
    onCreate: () => create(),
    onToggleFolder: toggleFolderPicker,
    onRefresh: async () => {
      await Promise.all([refresh(), refreshProjects()]);
    },
  });

  return (
    <div
      className="codex-manager codex-host-manager"
      data-testid="codex-manager"
      ref={managerElement}
      onFocusCapture={(event) => {
        const target = event.target;
        if (browseFocus.current && target !== browseFocus.current)
          browseFocus.current = null;
        actionFocus.current =
          target instanceof HTMLElement &&
          (target.closest('[data-testid="codex-action-needed"]') ||
            (filter === 'attention' && target.closest('[data-session-id]')))
            ? target
            : null;
        if (actionFocus.current) {
          const row = target.closest('[data-session-id]');
          const rows = Array.from(
            event.currentTarget.querySelectorAll('[data-session-id]'),
          );
          actionFocusRow.current = Math.max(0, row ? rows.indexOf(row) : 0);
        }
      }}
      onPointerDownCapture={() => {
        launchIntent.current = null;
        browseFocus.current = null;
      }}
      onKeyDownCapture={() => {
        launchIntent.current = null;
      }}
    >
      <CodexManagerToolbar
        canCreateSession={canCreateSession}
        canChooseFolder={canChooseFolder}
        creating={creating}
        choosingFolder={choosingFolder}
        choosingVM={choosingVM}
        showVMControls={showVMControls}
        onCreateDefault={() => void create()}
        onToggleFolder={() => {
          closeVMPicker();
          toggleFolderPicker();
        }}
        onToggleVM={() => {
          if (choosingVM) {
            closeVMPicker();
          } else {
            closePicker();
            setChoosingVM(true);
          }
        }}
        onRefresh={() => {
          void refresh();
          void refreshProjects();
        }}
      />
      <div className="codex-manager-content">
        <div className="codex-manager-launch-context">
          <details className="codex-default-project" ref={defaultFolder}>
            <summary className="ns-disclosure" title={defaultProjectPath}>
              <span className="codex-default-project-name">
                <span>Default folder</span>
                <strong data-testid="codex-default-project-name">
                  {defaultProjectPath
                    ? projectName(defaultProjectPath)
                    : loading
                      ? 'Loading…'
                      : 'Unavailable'}
                </strong>
              </span>
            </summary>
            {defaultProjectPath ? (
              <code data-testid="codex-default-project">
                {defaultProjectPath}
              </code>
            ) : (
              <p>Check Environment for the default host folder.</p>
            )}
          </details>
          {environmentIssue && (
            <div className="app-error codex-environment-notice" role="alert">
              <p>{environmentIssue}</p>
              <Button onClick={() => openCodexEnvironment(desktop)}>
                Environment
              </Button>
            </div>
          )}
          {projectError && !choosingFolder && (
            <p className="app-error" role="alert">
              {projectError}
            </p>
          )}
          {choosingFolder && (
            <CodexFolderPicker
              desktop={desktop}
              windowId={window.id}
              path={path}
              directories={directories}
              directoryError={directoryError}
              projectError={projectError}
              recentProjects={recentProjects}
              browsing={browsing}
              creating={creating}
              canStart={canStart}
              onChangePath={changePath}
              onBrowse={browse}
              onClose={closePicker}
              onStart={(directory) => void create(directory)}
            />
          )}
          {choosingVM && (
            <VMNewSessionPanel
              desktop={desktop}
              machines={vmMachines}
              key={typeof request === 'string' ? request : undefined}
              initialMachineId={initialMachineId}
              initialHostId={vmParam('newVmHostId')}
              initialProjectId={vmParam('newVmProjectId')}
              initialProjectPath={vmParam('newVmProjectPath')}
              onClose={closeVMPicker}
              onStarted={(session) => {
                closeVMPicker();
                setBaseFilter('unarchived');
                setShowAttention(false);
                openCodexSession(desktop, session);
                void refresh();
              }}
            />
          )}
          {!showVMControls && (
            <p className="codex-note codex-vm-hint">
              Want isolated VM sessions?{' '}
              <button
                type="button"
                className="codex-vm-setup-link"
                onClick={() => desktop.openApp('machines')}
              >
                Set up Virtual Machines
              </button>
              .
            </p>
          )}
          {actionError && (
            <p className="app-error" role="alert">
              {actionError}
            </p>
          )}
        </div>
        <CodexSessionListSection
          desktop={desktop}
          startNotice={startNotice}
          attentionCount={attentionCount}
          filter={filter}
          targetFilter={targetFilter}
          showVMControls={showVMControls}
          hasVMSessions={hasVMSessions}
          sessionsLoaded={sessionsLoaded}
          workingCount={workingCount}
          sessionError={sessionError}
          visibleSessions={visibleSessions}
          sessionNameCounts={sessionNameCounts}
          canStart={canStart}
          pendingRequestId={pendingRequestId}
          continuing={continuing}
          reviewing={reviewing}
          changingMetadata={changingMetadata}
          ending={ending}
          onShowAttention={() => setShowAttention(true)}
          onTargetFilterChange={setTargetFilter}
          onSelectFilter={(next) => {
            setBaseFilter(next);
            setShowAttention(false);
          }}
          onClearNotice={() => setStartNotice('')}
          onCreateDefault={() => void create()}
          onToggleFolder={() => {
            closeVMPicker();
            toggleFolderPicker();
          }}
          onOpenMachines={() => desktop.openApp('machines')}
          onContinue={(target, requestId) =>
            void continueSession(target, requestId)
          }
          onReview={(target) => void review(target)}
          onChangeMetadata={(target, action) =>
            void changeMetadata(target, action)
          }
          onEnd={(target) => void end(target)}
          onError={(message) => {
            if (mounted.current) setActionError(message);
          }}
        />
      </div>
      <StatusBar>
        <span role="status" data-testid="codex-environment-status">
          Host · {status}
        </span>
        <span>
          {sessions.filter((s) => !isVMSession(s) && sessionCanEnd(s)).length}{' '}
          active / 4 maximum
          {hasVMSessions &&
            ` · ${sessions.filter((s) => isVMSession(s) && sessionCanEnd(s)).length} VM active`}
        </span>
      </StatusBar>
    </div>
  );
}
