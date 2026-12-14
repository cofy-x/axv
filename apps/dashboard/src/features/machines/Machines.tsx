import './machines.css';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { Button, ButtonGroup, StatusBar } from '@cofy-x/axv-nextstep';
import type { AppWindowProps } from '@cofy-x/axv-nextstep';
import { useCompute } from './useCompute';
import { RequestDetails } from './OperationFeedback';
import { machineActionRequests } from '../../shared/domains/machines/lifecycle';
import { computeStore } from '../../shared/domains/machines/compute-store';
import { creationImages } from '../../shared/domains/machines/form-state';
import { VolumeManager } from './volumes/VolumeManager';
import { ImageManager } from './images/ImageManager';
import { MachineEnvironment } from './preparation/MachineEnvironment';
import { MachinesGridView } from './MachinesGridView';
import { MachinesActivityTable } from './MachinesActivityTable';
import { useMachineActions } from './useMachineActions';
import { useMachineWindowCommands } from './useMachineWindowCommands';
import { preparationRunning } from './preparation/preparation-store';
import {
  humanize,
  operationPhase,
} from '../../shared/domains/machines/presentation';

export function Machines({
  window,
  desktop,
  visible: windowVisible,
  interactive,
}: AppWindowProps) {
  const { setTitle, updateWindowState } = desktop;
  const data = useCompute(windowVisible);
  const refreshData = data.refresh;
  const tab =
    (window.viewState.vmTab as
      'machines' | 'volumes' | 'images' | 'operations') || 'machines';
  const setTab = (value: string) =>
    desktop.updateWindowState(window.id, { vmTab: value });
  const [search, setSearch] = useState('');
  const [stateFilter, setStateFilter] = useState('all');
  const showHost = window.viewState.vmEnvironment === true;
  const setShowHost = useCallback(
    (value: boolean) => {
      updateWindowState(window.id, { vmEnvironment: value });
    },
    [updateWindowState, window.id],
  );
  const viewNav = useRef<HTMLDivElement>(null);
  const activityBody = useRef<HTMLTableSectionElement>(null);

  useEffect(
    () => setTitle(window.id, 'Virtual Machines'),
    [setTitle, window.id],
  );

  const visible = data.machines.filter(
    (machine) =>
      `${machine.spec.name} ${machine.id} ${machine.spec.provider}`
        .toLowerCase()
        .includes(search.toLowerCase()) &&
      (stateFilter === 'all' || machine.status === stateFilter),
  );
  const selected = visible.find(
    (machine) =>
      machine.id === window.viewState.machineId &&
      machine.hostId === window.viewState.machineHostId,
  );
  const terminalIntent =
    selected && JSON.stringify([selected.hostId, selected.id, tab, showHost]);
  const terminalScope = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    if (!terminalIntent || desktop.activeWindowId !== window.id) return;
    const controller = new AbortController();
    terminalScope.current = controller;
    return () => {
      terminalScope.current = null;
      controller.abort();
    };
  }, [desktop.activeWindowId, window.id, terminalIntent]);
  const pending = useSyncExternalStore(machineActionRequests.subscribe, () =>
    machineActionRequests.getPending(
      selected?.hostId || '',
      selected?.id || '',
    ),
  );
  const configured =
    data.preparation.check?.configured ||
    data.info?.configured ||
    data.environment?.configured ||
    data.machines.length > 0;
  const availableProviders =
    data.info?.providers?.filter((item) => item.available) || [];
  const hasReadyImage = creationImages(data.info).length > 0;
  const canCreate = !!data.info?.configured && !data.error && !!hasReadyImage;
  const emptyInventory = canCreate && !data.loading && !data.machines.length;
  const canImportImages = availableProviders.some((item) => item.images);
  const firecrackerImageRequired =
    !data.machines.length &&
    !data.loading &&
    !data.error &&
    !hasReadyImage &&
    !canImportImages &&
    availableProviders.some((item) => item.provider === 'firecracker');
  const {
    busy,
    openingTerminal,
    copyingLimaShell,
    limaShellNotice,
    lastAction,
    setLastAction,
    error,
    actionReason,
    transition,
    terminalReason,
    guidance,
    notice,
    canCopyLimaShell,
    inspect,
    newVM,
    lifecycle,
    copyLimaShell,
    terminal,
  } = useMachineActions({
    desktop,
    data,
    selected,
    pending,
    terminalIntent,
    terminalScope,
  });
  const operationId =
    lastAction?.hostId === data.info?.hostId ? lastAction?.id : undefined;
  const operation = data.operations.find((item) => item.id === operationId);
  const preparing = preparationRunning(data.preparation.job);
  const inventoryError = !preparing ? data.error : undefined;
  const offlineActions = configured && !!inventoryError;

  useEffect(() => {
    if (preparing) setShowHost(true);
  }, [preparing, setShowHost]);

  const activityId = window.viewState.operationId;
  const selectedActivity =
    window.viewState.operationHostId === data.info?.hostId &&
    typeof activityId === 'string'
      ? activityId
      : undefined;
  const viewingActivity = !showHost && tab === 'operations';
  const activityFound = data.operations.some(
    (item) => item.id === selectedActivity,
  );
  const revealActivity = window.viewState.revealActivity === true;
  useEffect(() => {
    if (!revealActivity || !viewingActivity || interactive === false) return;
    if (!activityFound && selectedActivity && (data.loading || data.refreshing))
      return;
    activityBody.current
      ?.querySelector('tr[data-selected="true"]')
      ?.scrollIntoView({ block: 'center', inline: 'nearest' });
    viewNav.current
      ?.querySelector<HTMLButtonElement>('button[data-view="operations"]')
      ?.focus({ preventScroll: true });
    updateWindowState(window.id, { revealActivity: false });
  }, [
    revealActivity,
    viewingActivity,
    interactive,
    activityFound,
    selectedActivity,
    data.loading,
    data.refreshing,
    updateWindowState,
    window.id,
  ]);
  const feedbackInSelection =
    !showHost &&
    tab === 'machines' &&
    selected &&
    operation?.machineId === selected.id;

  function showActivity(id: string) {
    const hostId = data.info?.hostId;
    if (!hostId || computeStore.getSnapshot().info?.hostId !== hostId) return;
    updateWindowState(window.id, {
      vmTab: 'operations',
      vmEnvironment: false,
      operationId: id,
      operationHostId: hostId,
      revealActivity: true,
    });
  }

  const selectedKey = selected ? `${selected.hostId}:${selected.id}` : '';

  useMachineWindowCommands({
    windowId: window.id,
    updateWindowState,
    canCreate,
    busy,
    configured,
    selected,
    terminalReason,
    actionReason,
    newVM,
    refreshData,
    lifecycle,
    inspect,
    terminal,
  });

  const actionPhase = operation && operationPhase(operation);
  const actionFeedback = operationId && (
    <div
      className="machines-operation-feedback"
      role={
        operation?.status === 'failed' && feedbackInSelection
          ? 'alert'
          : 'status'
      }
    >
      <span
        className={
          operation?.status === 'failed' && feedbackInSelection
            ? 'machines-failure'
            : undefined
        }
      >
        {operation
          ? `${humanize(operation.action)} · ${humanize(operation.status)}${actionPhase ? ` · ${actionPhase}` : ''}`
          : 'Operation accepted.'}
        {operation?.error && feedbackInSelection && ` · ${operation.error}`}
      </span>
      {(!configured ||
        showHost ||
        tab !== 'operations' ||
        selectedActivity !== operationId) && (
        <Button onClick={() => showActivity(operationId)}>View Activity</Button>
      )}
      <Button onClick={() => setLastAction(undefined)}>Dismiss</Button>
    </div>
  );
  const viewSwitcher = (
    <div className="machines-tabs" ref={viewNav}>
      <ButtonGroup label="VM views">
        {configured &&
          (['machines', 'volumes', 'images', 'operations'] as const).map(
            (name) => (
              <Button
                key={name}
                data-view={name}
                aria-pressed={!showHost && tab === name}
                onClick={() => {
                  setTab(name);
                  setShowHost(false);
                }}
              >
                {name === 'machines'
                  ? 'VMs'
                  : name === 'volumes'
                    ? 'Volumes'
                    : name === 'images'
                      ? 'Images'
                      : 'Activity'}
              </Button>
            ),
          )}
        <Button
          data-view="host"
          aria-pressed={!configured || showHost}
          onClick={() => setShowHost(true)}
        >
          VM Host
        </Button>
      </ButtonGroup>
    </div>
  );

  return (
    <div className="machines-app">
      {!offlineActions && (
        <div className="app-toolbar machines-toolbar">
          {configured && !data.error && (
            <Button
              primary={emptyInventory && tab === 'machines' && !showHost}
              disabled={!canCreate || busy}
              title={
                !canCreate
                  ? 'An available provider and a ready image are required.'
                  : undefined
              }
              onClick={newVM}
            >
              New VM
            </Button>
          )}
          {viewSwitcher}
        </div>
      )}
      {(error || inventoryError) && (
        <div className="machines-error machines-inventory-error">
          <div role="alert">
            {inventoryError || error}
            {data.lastUpdated && inventoryError && (
              <span>
                {' '}
                Showing the last known state from{' '}
                {new Date(data.lastUpdated).toLocaleTimeString()}.
              </span>
            )}
          </div>
          {configured && inventoryError && (
            <div className="machines-form-actions">
              <Button primary disabled={data.refreshing} onClick={refreshData}>
                Retry connection
              </Button>
            </div>
          )}
        </div>
      )}
      {pending?.uncertain && !busy && (
        <div className="machines-operation-feedback" role="status">
          <span>
            The response to {humanize(pending.action)} for “
            {pending.machine.spec.name}” is unresolved. Retry the original
            request before making another change.
          </span>
          <Button
            disabled={
              !!data.error || data.info?.hostId !== pending.machine.hostId
            }
            onClick={() => void lifecycle(pending.action, true)}
          >
            Retry Original Request
          </Button>
          <RequestDetails
            requestId={pending.requestId}
            hostId={pending.machine.hostId}
          />
        </div>
      )}
      {!configured ? (
        <div className="machines-scroll">
          <MachineEnvironment
            data={data}
            desktop={desktop}
            onShowMachines={() => setShowHost(false)}
          />
        </div>
      ) : (
        <>
          {offlineActions && viewSwitcher}
          <div className="machines-scroll">
            <div hidden={!showHost} inert={!showHost}>
              <MachineEnvironment
                data={data}
                desktop={desktop}
                onShowMachines={() => setShowHost(false)}
              />
            </div>
            <div
              hidden={showHost || tab !== 'machines'}
              inert={showHost || tab !== 'machines'}
            >
              <MachinesGridView
                desktop={desktop}
                windowId={window.id}
                machines={data.machines}
                visible={visible}
                volumes={data.volumes}
                operations={data.operations}
                selected={selected}
                search={search}
                stateFilter={stateFilter}
                loading={data.loading}
                error={data.error}
                transition={transition}
                notice={notice}
                operationId={operationId}
                feedbackInSelection={!!feedbackInSelection}
                actionFeedback={actionFeedback}
                guidance={guidance}
                limaShellNotice={limaShellNotice}
                selectedKey={selectedKey}
                emptyInventory={emptyInventory}
                firecrackerImageRequired={firecrackerImageRequired}
                availableProvidersCount={availableProviders.length}
                hasReadyImage={hasReadyImage}
                canCreate={canCreate}
                canImportImages={canImportImages}
                actionReason={actionReason}
                terminalReason={terminalReason}
                terminalPending={
                  openingTerminal === terminalIntent && !data.error
                }
                canCopyLimaShell={canCopyLimaShell}
                copyingLimaShell={copyingLimaShell}
                onSearchChange={setSearch}
                onStateFilterChange={setStateFilter}
                onLifecycle={(action) => void lifecycle(action)}
                onTerminal={() => void terminal()}
                onCopyLimaShell={() => void copyLimaShell()}
                onInspect={inspect}
                onShowActivity={showActivity}
                onOpenImages={() => setTab('images')}
                onShowHost={() => setShowHost(true)}
              />
            </div>
            <div
              hidden={showHost || tab !== 'volumes'}
              inert={showHost || tab !== 'volumes'}
            >
              <VolumeManager
                data={data}
                desktop={desktop}
                windowId={window.id}
                visible={
                  windowVisible !== false && !showHost && tab === 'volumes'
                }
                onShowActivity={showActivity}
              />
            </div>
            <div
              hidden={showHost || tab !== 'images'}
              inert={showHost || tab !== 'images'}
            >
              <ImageManager
                data={data}
                desktop={desktop}
                onShowActivity={showActivity}
              />
            </div>
            <div
              hidden={showHost || tab !== 'operations'}
              inert={showHost || tab !== 'operations'}
            >
              <MachinesActivityTable
                operations={data.operations}
                machines={data.machines}
                volumes={data.volumes}
                selectedActivity={selectedActivity}
                activityFound={activityFound}
                loading={data.loading}
                refreshing={data.refreshing}
                error={data.error}
                activityBodyRef={activityBody}
              />
            </div>
          </div>
        </>
      )}
      {!feedbackInSelection && actionFeedback}
      {!showHost && tab === 'machines' && data.machines.length > 0 && (
        <StatusBar>
          {`${data.machines.length} ${data.machines.length === 1 ? 'VM' : 'VMs'} · ${data.machines.filter((machine) => machine.status === 'running').length} running`}
        </StatusBar>
      )}
    </div>
  );
}
