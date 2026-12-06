import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Button, IconButton } from '@cofy-x/axv-nextstep';
import type { AppWindowProps } from '@cofy-x/axv-nextstep';
import { machinesApi } from '../../../shared/domains/machines/api';
import type { GuestTerminal } from '../../../shared/domains/machines/api';
import { useCompute } from '../useCompute';
import { RequestDetails, VMOperationNotice } from '../OperationFeedback';
import {
  currentGuestTerminalTarget,
  guestTerminalRequests,
  openGuestTerminal,
} from '../../../shared/domains/machines/open-terminal';
import { computeStore } from '../../../shared/domains/machines/compute-store';
import { MachineActions } from '../MachineActions';
import { MachineInspectorDetails } from './MachineInspectorDetails';
import { MachineInspectorHero } from './MachineInspectorHero';
import { MachineInspectorTerminals } from './MachineInspectorTerminals';
import { useGuestTerminals } from '../terminal/useGuestTerminals';
import { canOpenVMProjectVolume } from '../../../shared/domains/machines/vm-project-volume';
import {
  activeVMOperation,
  confirmVMAction,
  machineActionRequests,
  machineActionReason,
} from '../../../shared/domains/machines/lifecycle';
import type { VMAction } from '../../../shared/domains/machines/lifecycle';
import {
  canCopyLocalLimaShell,
  guestTerminalReason,
  humanize,
  latestVMFailure,
  machineGuidance,
  machineTransition,
} from '../../../shared/domains/machines/presentation';

function showGuestTerminals(details: HTMLDetailsElement | null) {
  if (!details) return;
  details.open = true;
  details.querySelector('summary')?.focus();
}

export function MachineInspector({
  desktop,
  window,
  visible,
  interactive,
}: AppWindowProps) {
  const { setTitle, updateWindowState } = desktop;
  const data = useCompute(visible);
  const id = window.params.machineId || '';
  const hostId = window.params.hostId || '';
  const originalSnapshot = useRef(data);
  if (hostId && data.info?.hostId === hostId) originalSnapshot.current = data;
  const snapshot =
    data.info?.hostId === hostId ? data : originalSnapshot.current;
  const machine = snapshot.machines.find(
    (item) =>
      !!hostId &&
      item.id === id &&
      item.hostId === hostId &&
      item.status !== 'deleted',
  );
  const name = machine?.spec.name;
  useEffect(() => {
    if (name) setTitle(window.id, `${name} — Inspector`);
  }, [name, setTitle, window.id]);
  const connected = !!hostId && data.info?.hostId === hostId && !data.error;
  const hasIdentity = !!hostId && !!id;
  const otherHost =
    !!hostId && !!data.info?.hostId && data.info.hostId !== hostId;
  const terminalReason = !connected
    ? 'Reconnect to the original host before opening a guest terminal.'
    : guestTerminalReason(machine);
  const ready = !!machine && !terminalReason;
  const terminalDetails = useRef<HTMLDetailsElement>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [copyingLimaShell, setCopyingLimaShell] = useState(false);
  const [limaShellNotice, setLimaShellNotice] = useState<{
    copied: boolean;
    command: string;
  }>();
  const pending = useSyncExternalStore(machineActionRequests.subscribe, () =>
    machineActionRequests.getPending(hostId, id),
  );
  const activeOperation =
    machine && activeVMOperation(machine, snapshot.operations);
  const transition =
    machine &&
    machineTransition(
      machine,
      activeOperation,
      pending && !pending.uncertain ? pending.action : undefined,
    );
  const active = busy || !!pending || !!transition;
  const failure =
    machine && !transition
      ? latestVMFailure(machine, snapshot.operations)
      : undefined;
  const notice = activeOperation || failure;
  const { roster, refresh: refreshTerminals } = useGuestTerminals({
    id,
    hostId,
    revision: machine?.revision,
    generation: data.environment?.runtime?.generation,
    enabled: ready && !transition && visible !== false,
  });
  const terminals = roster?.terminals ?? [];
  const liveTerminals = terminals.filter(
    (session) => session.status === 'running',
  );
  const provider = snapshot.info?.providers?.find(
    (item) => item.provider === machine?.spec.provider,
  );
  const volume = snapshot.volumes.find(
    (item) => item.id === machine?.spec.volumeId,
  );
  const reason = (action: VMAction) =>
    !machine
      ? 'VM unavailable.'
      : busy
        ? 'Waiting for the current request.'
        : pending
          ? 'Resolve the original request before changing this VM.'
          : !connected
            ? 'Reconnect to the host before changing this VM.'
            : machineActionReason(
                machine,
                action,
                snapshot.operations,
                snapshot.volumes,
                provider,
              );
  const guidance =
    machine &&
    connected &&
    !transition &&
    !pending &&
    (!failure || machine.status === 'unknown')
      ? (machine.status === 'stopped' ? reason('start') : undefined) ||
        machineGuidance(machine)
      : undefined;

  const showCopyLimaShell =
    connected &&
    !transition &&
    canCopyLocalLimaShell(machine, Boolean(data.preparation.check));

  async function copyLimaShell() {
    if (!machine || !showCopyLimaShell) return;
    setCopyingLimaShell(true);
    setError('');
    try {
      const info = await machinesApi.limaShell(machine.id);
      let copied = false;
      try {
        if (navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(info.command);
          copied = true;
        }
      } catch {
        copied = false;
      }
      setLimaShellNotice({ copied, command: info.command });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setCopyingLimaShell(false);
    }
  }

  async function lifecycle(action: VMAction, retry = false) {
    const target = retry ? pending?.machine : machine;
    if (
      !target ||
      !connected ||
      target.hostId !== hostId ||
      target.id !== id ||
      (!retry &&
        (reason(action) || !(await confirmVMAction(desktop, target, action))))
    )
      return;
    const latest = computeStore.getSnapshot();
    if (latest.error || latest.info?.hostId !== hostId) return;
    setBusy(true);
    setError('');
    try {
      const result = await machineActionRequests.execute(target, action);
      computeStore.receiveMachineOperation(result.machine, result.operation);
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  async function newTerminal() {
    const target = currentGuestTerminalTarget({ id, hostId });
    if (!target || !ready || active) return;
    setBusy(true);
    setError('');
    try {
      const session = await guestTerminalRequests.execute(
        target.id,
        target.hostId,
      );
      openGuestTerminal(desktop, target, session);
      refreshTerminals();
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  function openSession(session: GuestTerminal) {
    const target = currentGuestTerminalTarget({ id, hostId });
    if (!target || target.revision !== machine?.revision || !roster || active)
      return;
    openGuestTerminal(desktop, target, session);
  }

  function resumeTerminal() {
    if (liveTerminals.length === 1) {
      openSession(liveTerminals[0]);
    } else showGuestTerminals(terminalDetails.current);
  }

  const revealGuestTerminals = window.viewState.revealGuestTerminals === true;
  useEffect(() => {
    if (!revealGuestTerminals || interactive === false || !roster) return;
    if (terminals.length) showGuestTerminals(terminalDetails.current);
    updateWindowState(window.id, { revealGuestTerminals: false });
  }, [
    revealGuestTerminals,
    interactive,
    roster,
    terminals.length,
    updateWindowState,
    window.id,
  ]);

  function showActivity(operationId: string) {
    if (computeStore.getSnapshot().info?.hostId !== hostId) return;
    const managerId = desktop.openApp('machines');
    desktop.updateWindowState(managerId, {
      vmTab: 'operations',
      vmEnvironment: false,
      operationId,
      operationHostId: hostId,
      revealActivity: true,
    });
  }

  return (
    <div className="machines-app">
      <div className="app-toolbar machines-toolbar">
        <IconButton
          icon="back"
          label="Back to Virtual Machines"
          onClick={() => desktop.openApp('machines')}
        />
        <div className="machines-toolbar-actions">
          <IconButton
            icon="refresh"
            label="Refresh"
            disabled={data.refreshing}
            onClick={() => {
              data.refresh();
              refreshTerminals();
            }}
          />
        </div>
      </div>
      <div className="app-pad machines-scroll machines-inspector-body">
        {machine && data.error && (
          <p className="machines-error" role="alert">
            VM service unavailable. {data.error} Showing the last known VM
            state.
          </p>
        )}
        {machine && otherHost && (
          <p className="machines-warning" role="alert">
            Original host unavailable. This window is read-only until its host
            reconnects.
          </p>
        )}
        {pending?.uncertain && !busy && (
          <div className="machines-operation-feedback" role="status">
            <span>
              The response to {humanize(pending.action)} for “
              {pending.machine.spec.name}” is unresolved. Retry the original
              request before making another change.
            </span>
            <Button
              disabled={!connected}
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
        {machine ? (
          <>
            <MachineInspectorHero machine={machine} transition={transition}>
              <MachineActions
                desktop={desktop}
                windowId={window.id}
                machine={machine}
                reason={reason}
                transition={transition}
                terminalReason={
                  active ? 'Wait for the current VM operation.' : terminalReason
                }
                terminalLabel={
                  !roster || roster.error ? 'New Terminal' : undefined
                }
                onAction={(action) => void lifecycle(action)}
                onTerminal={() => void newTerminal()}
                onResume={liveTerminals.length ? resumeTerminal : undefined}
                onCopyLimaShell={
                  showCopyLimaShell ? () => void copyLimaShell() : undefined
                }
                limaShellPending={copyingLimaShell}
                onProjectFiles={
                  connected &&
                  !transition &&
                  volume &&
                  canOpenVMProjectVolume(machine, volume)
                    ? () =>
                        desktop.openApp(
                          'project-files',
                          {
                            hostId,
                            machineId: id,
                            vmProjectVolumeId: volume.id,
                          },
                          { title: `${machine.spec.name} — Project Files` },
                        )
                    : undefined
                }
              />
            </MachineInspectorHero>
            {!transition &&
              machine.reason &&
              !(failure && machine.status === 'unknown') &&
              machine.reason !== (failure?.error || guidance) && (
                <p className="machines-error">{machine.reason}</p>
              )}
            {guidance && <p className="machines-form-help">{guidance}</p>}
            {limaShellNotice && (
              <p className="machines-form-help" role="status">
                {limaShellNotice.copied
                  ? 'Copied local Lima shell command: '
                  : 'Run on this Mac: '}
                <code>{limaShellNotice.command}</code>
              </p>
            )}
            {error && (
              <p className="machines-error" role="alert">
                {error}
              </p>
            )}
            {notice && (
              <VMOperationNotice
                className="machines-inspector-notice"
                operation={notice}
                onShowActivity={connected ? showActivity : undefined}
              />
            )}
            <MachineInspectorTerminals
              error={roster?.error}
              terminals={terminals}
              terminalDetails={terminalDetails}
              active={active}
              openSession={openSession}
            />
            <MachineInspectorDetails
              volume={volume}
              machine={machine}
              snapshot={snapshot}
              active={active}
              connected={connected}
              onSaved={data.refresh}
            />
          </>
        ) : (
          <div className="machines-empty-status">
            <h2>
              {!hasIdentity
                ? 'VM identity unavailable'
                : otherHost
                  ? 'Original host unavailable'
                  : data.loading && !data.error
                    ? 'Loading VM…'
                    : connected
                      ? 'VM not found'
                      : 'VM host unavailable'}
            </h2>
            {!hasIdentity && <p>Open the VM from Virtual Machines.</p>}
            {!otherHost && hasIdentity && data.error && (
              <p role="alert">{data.error}</p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
