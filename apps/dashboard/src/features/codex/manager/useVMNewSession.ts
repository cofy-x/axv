import { codexSessions } from '../../../shared/domains/codex/session-api';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { DesktopAPI } from '@cofy-x/axv-nextstep';
import { startPollingTask } from '../../../shared/api/polling-task';
import { machinesApi } from '../../../shared/domains/machines/api';
import type { Machine } from '../../../shared/domains/machines/types';
import { openGuestTerminal } from '../../../shared/domains/machines/open-terminal';
import { vmProjectsAPI } from '../../../shared/domains/projects/vm-api';
import type { VMProject } from '../../../shared/domains/projects/vm-api';
import type { CodexSessionRecord } from '../../../shared/domains/codex/api';
import { vmCodexAPI, vmTargetFor } from '../../../shared/domains/codex/vm-api';
import type {
  GuestCodexInfo,
  GuestCodexInstallStatus,
} from '../../../shared/domains/codex/vm-api';
import type { VMTarget } from '../../../shared/domains/codex/session-api';

function vmSelectionKey(machine: Machine | null): string {
  if (!machine) return '';
  return `${machine.hostId}:${machine.id}:${machine.spec.volumeId || ''}:${machine.guestCapabilities?.includes('codex') ? '1' : '0'}`;
}

export function startVMInstallPoller(
  target: VMTarget,
  isSelected: () => boolean,
  onStatus: (status: GuestCodexInstallStatus) => void,
  onError: (message: string) => void,
) {
  return startPollingTask({
    intervalMs: 2000,
    timeoutMs: 15000,
    read: async ({ signal, isCurrent }) => {
      const status = await vmCodexAPI.installStatus(target, signal);
      if (isCurrent() && !signal.aborted && isSelected()) onStatus(status);
    },
    onError: (error, { signal }) => {
      if (
        (!signal.aborted || signal.reason?.name === 'TimeoutError') &&
        isSelected() &&
        !(error instanceof Error && error.name === 'AbortError')
      )
        onError(
          error instanceof Error
            ? error.message
            : 'Could not check Codex CLI installation in VM.',
        );
    },
  });
}

export function useVMNewSession({
  desktop,
  machines,
  initialMachineId,
  initialHostId,
  initialProjectId,
  initialProjectPath,
  onStarted,
}: {
  desktop: DesktopAPI;
  machines: Machine[];
  initialMachineId?: string;
  initialHostId?: string;
  initialProjectId?: string;
  initialProjectPath?: string;
  onStarted: (session: CodexSessionRecord) => void;
}) {
  const runningMachines = useMemo(
    () =>
      machines.filter(
        (machine) => machine.status === 'running' && machine.ready,
      ),
    [machines],
  );
  const [choice, setChoice] = useState<{
    machineId: string;
    hostId?: string;
  } | null>(
    initialMachineId
      ? { machineId: initialMachineId, hostId: initialHostId }
      : null,
  );
  const selected =
    (choice
      ? runningMachines.find(
          (m) =>
            m.id === choice.machineId &&
            (!choice.hostId || choice.hostId === m.hostId),
        )
      : runningMachines[0]) || null;
  const selectMachine = (id: string) => {
    const machine = runningMachines.find((m) => m.id === id);
    if (!machine) return;
    setChoice({ machineId: id, hostId: machine.hostId });
    setProjectPath('');
  };
  const hasCodexCap = !!selected?.guestCapabilities?.includes('codex');
  const selectedKey = vmSelectionKey(selected);
  const selectedRef = useRef(selected);
  useLayoutEffect(() => {
    selectedRef.current = selected;
  }, [selected]);

  const [loadedKey, setLoadedKey] = useState('');
  const [vmInfo, setVmInfo] = useState<GuestCodexInfo | null>(null);
  const [loadingInfo, setLoadingInfo] = useState(false);
  const [infoError, setInfoError] = useState('');
  const [projects, setProjects] = useState<VMProject[]>([]);
  const [projectPath, setProjectPath] = useState(initialProjectPath || '');
  const [installing, setInstalling] = useState(false);
  const [requestingInstall, setRequestingInstall] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [startingStage, setStartingStage] = useState<
    null | 'syncing' | 'starting'
  >(null);
  const [openingTerminal, setOpeningTerminal] = useState(false);
  const [panelError, setPanelError] = useState('');
  const requestController = useRef<AbortController | null>(null);
  const selectionController = useRef<AbortController | null>(null);
  const starting = startingStage !== null;

  useEffect(() => {
    if (
      !initialProjectId ||
      initialProjectPath ||
      selected?.id !== initialMachineId
    )
      return;
    const matched = projects.find((project) => project.id === initialProjectId);
    if (matched) setProjectPath(matched.root);
  }, [
    initialMachineId,
    initialProjectId,
    initialProjectPath,
    projects,
    selected?.id,
  ]);

  const loadVMDetails = useCallback(
    async (
      machine: Machine,
      key: string,
      owner: AbortSignal,
      preserveCurrent = false,
    ) => {
      const isSelected = () =>
        !owner.aborted && vmSelectionKey(selectedRef.current) === key;
      if (!isSelected()) return;
      requestController.current?.abort();
      const controller = new AbortController();
      requestController.current = controller;
      const signal = AbortSignal.any([owner, controller.signal]);
      const current = () => !signal.aborted && isSelected();
      if (!preserveCurrent) {
        setVmInfo(null);
        setProjects([]);
      }
      setLoadingInfo(true);
      setInfoError('');
      setPanelError('');
      const target = vmTargetFor(machine);
      try {
        const [infoResult, projectsResult] = await Promise.all([
          machine.guestCapabilities?.includes('codex')
            ? vmCodexAPI.info(target, signal)
            : Promise.resolve(null),
          vmProjectsAPI
            .list(machine.hostId, signal)
            .catch(() => ({ projects: [] })),
        ]);
        if (!current()) return;
        setVmInfo(infoResult);
        const bound = (projectsResult.projects || []).filter(
          (project) =>
            !machine.spec.volumeId ||
            project.volumeId === machine.spec.volumeId,
        );
        setProjects(bound);
        setLoadedKey(key);
        setInstalling(infoResult?.install?.state === 'running');
      } catch (error) {
        if (!current()) return;
        if (!preserveCurrent) setVmInfo(null);
        setInfoError(
          error instanceof Error
            ? error.message
            : 'Could not check Codex inside this VM.',
        );
      } finally {
        if (current()) setLoadingInfo(false);
      }
    },
    [],
  );

  useLayoutEffect(() => {
    const machine = selectedRef.current;
    const controller = new AbortController();
    selectionController.current = controller;
    setInstalling(false);
    setRequestingInstall(false);
    setSyncing(false);
    setOpeningTerminal(false);
    setStartingStage(null);
    if (machine) {
      void loadVMDetails(machine, selectedKey, controller.signal);
    } else {
      setLoadedKey('');
      setVmInfo(null);
      setProjects([]);
      setLoadingInfo(false);
      setPanelError('');
    }
    return () => {
      controller.abort();
      selectionController.current = null;
    };
  }, [selectedKey, loadVMDetails]);

  useLayoutEffect(() => {
    const machine = selectedRef.current;
    const owner = selectionController.current?.signal;
    if (
      !installing ||
      !machine ||
      !owner ||
      loadedKey !== selectedKey ||
      !hasCodexCap
    )
      return;
    let pollError = '';
    return startVMInstallPoller(
      vmTargetFor(machine),
      () =>
        !owner.aborted && vmSelectionKey(selectedRef.current) === selectedKey,
      (status) => {
        setVmInfo((prev) => (prev ? { ...prev, install: status } : prev));
        if (status.state === 'failed') {
          setPanelError(status.message || 'Codex CLI installation failed.');
        } else if (pollError) {
          const recovered = pollError;
          setPanelError((message) => (message === recovered ? '' : message));
        }
        pollError = '';
        if (status.state !== 'running') setInstalling(false);
        if (status.state === 'succeeded')
          void loadVMDetails(machine, selectedKey, owner, true);
      },
      (message) => {
        pollError = message;
        setPanelError(message);
      },
    );
  }, [installing, selectedKey, loadedKey, hasCodexCap, loadVMDetails]);

  const recheckVM = () => {
    const owner = selectionController.current?.signal;
    if (!selected || !owner || loadingInfo || starting) return;
    void loadVMDetails(selected, selectedKey, owner, loadedKey === selectedKey);
  };

  const syncHostCLI = async () => {
    const owner = selectionController.current?.signal;
    if (
      !selected ||
      !owner ||
      syncing ||
      installing ||
      requestingInstall ||
      starting
    )
      return;
    setSyncing(true);
    setPanelError('');
    try {
      const status = await vmCodexAPI.sync(vmTargetFor(selected));
      if (owner.aborted) return;
      setVmInfo((prev) => (prev ? { ...prev, install: status } : prev));
      await loadVMDetails(selected, selectedKey, owner, true);
    } catch (error) {
      if (owner.aborted) return;
      setPanelError(
        error instanceof Error
          ? error.message
          : 'Could not sync Codex CLI from host to VM.',
      );
    } finally {
      if (!owner.aborted) setSyncing(false);
    }
  };

  const startInstall = async () => {
    const owner = selectionController.current?.signal;
    if (!selected || !owner || installing || requestingInstall || syncing)
      return;
    setRequestingInstall(true);
    setPanelError('');
    try {
      const status = await vmCodexAPI.install(vmTargetFor(selected));
      if (owner.aborted) return;
      setVmInfo((prev) => (prev ? { ...prev, install: status } : prev));
      if (status.state === 'succeeded') {
        setInstalling(false);
        await loadVMDetails(selected, selectedKey, owner, true);
      } else if (status.state === 'failed') {
        setInstalling(false);
        if (status.message) setPanelError(status.message);
      } else {
        setInstalling(true);
      }
    } catch (error) {
      if (owner.aborted) return;
      setInstalling(false);
      setPanelError(
        error instanceof Error
          ? error.message
          : 'Could not start Codex CLI installation in VM.',
      );
    } finally {
      if (!owner.aborted) setRequestingInstall(false);
    }
  };

  const openVMTerminalForSignIn = async () => {
    const owner = selectionController.current?.signal;
    if (!selected || !owner || openingTerminal) return;
    setOpeningTerminal(true);
    setPanelError('');
    try {
      const terminal = await machinesApi.createTerminal(
        selected.id,
        crypto.randomUUID(),
        selected.hostId,
      );
      if (!owner.aborted) openGuestTerminal(desktop, selected, terminal);
    } catch (error) {
      if (owner.aborted) return;
      setPanelError(
        error instanceof Error ? error.message : 'Could not open VM terminal.',
      );
    } finally {
      if (!owner.aborted) setOpeningTerminal(false);
    }
  };

  const canAutoSync = Boolean(
    vmInfo && !vmInfo.ready && vmInfo.hostBinaryAvailable,
  );
  const canStart = Boolean(
    hasCodexCap &&
    selected &&
    loadedKey === selectedKey &&
    !syncing &&
    !installing &&
    !requestingInstall &&
    (vmInfo?.ready || canAutoSync),
  );

  const startVMSession = async () => {
    const owner = selectionController.current?.signal;
    if (!selected || !owner || !canStart || starting) return;
    setPanelError('');
    const target = vmTargetFor(selected);
    try {
      if (!vmInfo?.ready && canAutoSync) {
        setStartingStage('syncing');
        await vmCodexAPI.sync(target);
        if (owner.aborted) return;
      }
      setStartingStage('starting');
      const resolvedPath = projectPath
        ? projectPath.startsWith('/')
          ? projectPath
          : `/projects/${projectPath}`
        : undefined;
      const session = await codexSessions(target).create(
        crypto.randomUUID(),
        resolvedPath,
      );
      if (!owner.aborted) onStarted(session);
    } catch (error) {
      if (owner.aborted) return;
      setPanelError(
        error instanceof Error
          ? error.message
          : 'Could not start Codex in this VM.',
      );
    } finally {
      if (!owner.aborted) setStartingStage(null);
    }
  };

  const authBadge =
    vmInfo?.authMode === 'proxy'
      ? vmInfo.hostProxyMode === 'oauth'
        ? 'Zero-credential Host OAuth Proxy (no tokens in VM)'
        : 'Zero-credential Host API Proxy (no keys in VM)'
      : vmInfo?.authMode === 'oauth'
        ? 'Signed in on VM · OAuth'
        : vmInfo?.authMode === 'api_key'
          ? 'VM API key configured'
          : 'Run codex login in the VM, then re-check.';

  const cliSourceSuffix =
    vmInfo?.codexSource === 'tools_disk'
      ? ' · Shared read-only disk'
      : vmInfo?.codexSource === 'local_bin'
        ? ' · Synced in VM'
        : '';

  const initialLoading = loadingInfo && loadedKey !== selectedKey;

  return {
    runningMachines,
    selected,
    hasCodexCap,
    selectedKey,
    loadedKey,
    vmInfo,
    loadingInfo,
    initialLoading,
    infoError,
    projects,
    projectPath,
    setProjectPath,
    selectMachine,
    installing,
    requestingInstall,
    syncing,
    startingStage,
    starting,
    openingTerminal,
    panelError,
    canAutoSync,
    canStart,
    authBadge,
    cliSourceSuffix,
    recheckVM,
    syncHostCLI,
    startInstall,
    openVMTerminalForSignIn,
    startVMSession,
  };
}
