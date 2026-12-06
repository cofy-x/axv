import { useCallback, useState } from 'react';
import type { DesktopAPI } from '@cofy-x/axv-nextstep';
import { machinesApi } from '../../shared/domains/machines/api';
import type { GuestTerminal, Machine } from '../../shared/domains/machines/api';
import {
  currentGuestTerminalTarget,
  guestTerminalRequests,
  openGuestTerminal,
} from '../../shared/domains/machines/open-terminal';
import {
  activeVMOperation,
  confirmVMAction,
  machineActionReason,
  machineActionRequests,
} from '../../shared/domains/machines/lifecycle';
import type { VMAction } from '../../shared/domains/machines/lifecycle';
import { computeStore } from '../../shared/domains/machines/compute-store';
import { openMachineInspector } from '../../shared/desktop/app-launchers';
import type { useCompute } from './useCompute';
import {
  canCopyLocalLimaShell,
  guestTerminalReason,
  latestVMFailure,
  machineGuidance,
  machineTransition,
} from '../../shared/domains/machines/presentation';

interface UseMachineActionsOptions {
  desktop: DesktopAPI;
  data: ReturnType<typeof useCompute>;
  selected?: Machine;
  pending?: ReturnType<typeof machineActionRequests.getPending>;
  terminalIntent?: string;
  terminalScope: React.MutableRefObject<AbortController | null>;
}

export function useMachineActions({
  desktop,
  data,
  selected,
  pending,
  terminalIntent,
  terminalScope,
}: UseMachineActionsOptions) {
  const { updateWindowState } = desktop;
  const refreshData = data.refresh;
  const [busy, setBusy] = useState(false);
  const [openingTerminal, setOpeningTerminal] = useState<string>();
  const [copyingLimaShell, setCopyingLimaShell] = useState(false);
  const [limaShellNotice, setLimaShellNotice] = useState<{
    key: string;
    copied: boolean;
    command: string;
  }>();
  const [lastAction, setLastAction] = useState<{
    hostId: string;
    id: string;
  }>();
  const [error, setError] = useState('');

  const provider = data.info?.providers?.find(
    (item) => item.provider === selected?.spec.provider,
  );
  const actionReason = useCallback(
    (action: VMAction) =>
      !selected
        ? 'Select a VM first.'
        : busy
          ? 'Waiting for the current request.'
          : pending
            ? 'Resolve the original request before changing this VM.'
            : data.error
              ? 'Refresh the host connection before changing a VM.'
              : machineActionReason(
                  selected,
                  action,
                  data.operations,
                  data.volumes,
                  provider,
                ),
    [
      selected,
      busy,
      pending,
      data.error,
      data.operations,
      data.volumes,
      provider,
    ],
  );

  const selectedOperation =
    selected && activeVMOperation(selected, data.operations);
  const transition =
    selected &&
    machineTransition(
      selected,
      selectedOperation,
      pending && !pending.uncertain ? pending.action : undefined,
    );
  const selectedFailure =
    selected && !transition
      ? latestVMFailure(selected, data.operations)
      : undefined;
  const terminalReason = !selected
    ? 'Select a VM first.'
    : busy || data.error || pending
      ? 'Wait for the host connection.'
      : transition
        ? 'Wait for the current VM operation.'
        : guestTerminalReason(selected);
  const guidance =
    selected &&
    !data.error &&
    !transition &&
    !pending &&
    (!selectedFailure || selected.status === 'unknown')
      ? (selected.status === 'stopped' ? actionReason('start') : undefined) ||
        machineGuidance(selected)
      : undefined;
  const notice = selectedFailure || selectedOperation;

  const run = useCallback(async (action: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  }, []);

  const inspect = useCallback(() => {
    if (selected) openMachineInspector(desktop, selected);
  }, [desktop, selected]);

  const newVM = useCallback(() => {
    desktop.openApp('machine-create');
  }, [desktop]);

  const lifecycle = useCallback(
    async (action: VMAction, retry = false) => {
      const target = retry ? pending?.machine : selected;
      if (
        !target ||
        data.error ||
        data.info?.hostId !== target.hostId ||
        (!retry && actionReason(action))
      )
        return;
      if (!retry && !(await confirmVMAction(desktop, target, action))) return;
      const latest = computeStore.getSnapshot();
      if (latest.error || latest.info?.hostId !== target.hostId) return;
      await run(async () => {
        const result = await machineActionRequests.execute(target, action);
        setLastAction({ hostId: target.hostId, id: result.operation.id });
        computeStore.receiveMachineOperation(result.machine, result.operation);
      });
    },
    [
      pending,
      selected,
      data.error,
      data.info?.hostId,
      actionReason,
      desktop,
      run,
    ],
  );

  const localOwner = Boolean(data.preparation.check);
  const canCopyLimaShell =
    !transition && !data.error && canCopyLocalLimaShell(selected, localOwner);

  const copyLimaShell = useCallback(async () => {
    if (!selected || !canCopyLimaShell) return;
    const key = `${selected.hostId}:${selected.id}`;
    setCopyingLimaShell(true);
    setError('');
    try {
      const info = await machinesApi.limaShell(selected.id);
      let copied = false;
      try {
        if (navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(info.command);
          copied = true;
        }
      } catch {
        copied = false;
      }
      setLimaShellNotice({ key, copied, command: info.command });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setCopyingLimaShell(false);
    }
  }, [selected, canCopyLimaShell]);

  const terminal = useCallback(async () => {
    const scope = terminalScope.current;
    if (!scope || !selected || !terminalIntent || terminalReason) return;
    const target = currentGuestTerminalTarget(selected);
    if (!target) return;
    const { id, hostId } = target;
    setOpeningTerminal(terminalIntent);
    try {
      await run(async () => {
        try {
          let session: GuestTerminal | Promise<GuestTerminal> | undefined =
            guestTerminalRequests.retryPending(id, hostId);
          if (!session) {
            const { terminals } = await machinesApi.terminals(
              id,
              hostId,
              AbortSignal.any([scope.signal, AbortSignal.timeout(15000)]),
            );
            if (scope.signal.aborted) return;
            const current = currentGuestTerminalTarget(target);
            if (!current)
              throw new Error(
                'The selected VM is no longer ready for terminal access.',
              );
            session = guestTerminalRequests.retryPending(id, hostId);
            if (!session) {
              const running = terminals.filter(
                (item) => item.status === 'running',
              );
              if (running.length > 1) {
                const inspectorId = openMachineInspector(desktop, current);
                updateWindowState(inspectorId, { revealGuestTerminals: true });
                return;
              }
              session = running[0] ?? guestTerminalRequests.execute(id, hostId);
            }
          }
          const result = await session;
          const current = currentGuestTerminalTarget(target);
          if (!scope.signal.aborted && current)
            openGuestTerminal(desktop, current, result);
          refreshData();
        } catch (err) {
          if (!scope.signal.aborted) throw err;
        }
      });
    } finally {
      setOpeningTerminal(undefined);
    }
  }, [
    terminalScope,
    selected,
    terminalIntent,
    terminalReason,
    run,
    desktop,
    refreshData,
    updateWindowState,
  ]);

  return {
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
  };
}
