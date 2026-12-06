import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Button, Select } from '@cofy-x/axv-nextstep';
import type { DesktopAPI } from '@cofy-x/axv-nextstep';
import { SerialPoller } from '../../../shared/api/serial-poller';
import { machinesApi } from '../../../shared/domains/machines/api';
import type { Machine } from '../../../shared/domains/machines/types';
import { openGuestTerminal } from '../../../shared/domains/machines/open-terminal';
import { vmProjectsAPI } from '../../../shared/domains/projects/vm-api';
import type { VMProject } from '../../../shared/domains/projects/vm-api';
import type { CodexSessionRecord } from '../../../shared/domains/codex/api';
import { vmCodexAPI } from '../../../shared/domains/codex/vm-api';
import type {
  GuestCodexInfo,
  GuestCodexInstallStatus,
  VMTarget,
} from '../../../shared/domains/codex/vm-api';

interface VMNewSessionPanelProps {
  desktop: DesktopAPI;
  machines: Machine[];
  initialMachineId?: string;
  initialProjectId?: string;
  initialProjectPath?: string;
  onClose: () => void;
  onStarted: (session: CodexSessionRecord) => void;
}

function vmTargetFor(machine: Machine): VMTarget {
  return {
    hostId: machine.hostId,
    machineId: machine.id,
    machineName: machine.spec.name || machine.id,
  };
}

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
  const poller = new SerialPoller({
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
  poller.start();
  return () => poller.stop();
}

export function VMNewSessionPanel({
  desktop,
  machines,
  initialMachineId,
  initialProjectId,
  initialProjectPath,
  onClose,
  onStarted,
}: VMNewSessionPanelProps) {
  const runningMachines = useMemo(
    () =>
      machines.filter(
        (machine) => machine.status === 'running' && machine.ready,
      ),
    [machines],
  );
  const [selectedId, setSelectedId] = useState(
    () =>
      runningMachines.find((m) => m.id === initialMachineId)?.id ||
      runningMachines[0]?.id ||
      '',
  );
  const selected =
    runningMachines.find((m) => m.id === selectedId) ||
    runningMachines[0] ||
    null;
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
      initialMachineId &&
      runningMachines.some((m) => m.id === initialMachineId)
    ) {
      setSelectedId(initialMachineId);
    }
  }, [initialMachineId, runningMachines]);

  useEffect(() => {
    if (initialProjectPath !== undefined) setProjectPath(initialProjectPath);
  }, [initialProjectPath]);

  useEffect(() => {
    if (!initialProjectId || initialProjectPath) return;
    const matched = projects.find((project) => project.id === initialProjectId);
    if (matched) setProjectPath(matched.root);
  }, [initialProjectId, initialProjectPath, projects]);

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
    hasCodexCap && selected && (vmInfo?.ready || canAutoSync),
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
      const session = await vmCodexAPI.create(
        target,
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
        ? 'VM OAuth signed in (~/.codex/auth.json)'
        : vmInfo?.authMode === 'api_key'
          ? 'VM API key configured'
          : 'Sign in required — sign in to Codex on host, run codex login in VM Terminal, or set AXV_VM_CODEX_API_KEY';

  const cliSourceSuffix =
    vmInfo?.codexSource === 'tools_disk'
      ? ' · Shared read-only disk'
      : vmInfo?.codexSource === 'local_bin'
        ? ' · Synced in VM'
        : '';

  const initialLoading = loadingInfo && loadedKey !== selectedKey;

  return (
    <section
      id="codex-vm-picker"
      className="codex-section codex-vm-picker"
      data-testid="codex-vm-picker"
      aria-label="New Codex session in VM"
    >
      <div className="codex-vm-picker-header">
        <strong>Start Codex inside a VM</strong>
        <span className="codex-target-badge codex-target-badge--fullauto">
          VM Full-Auto Sandbox
        </span>
      </div>
      {runningMachines.length === 0 ? (
        <div className="codex-vm-picker-empty">
          <p className="codex-note">
            No running VMs are ready. Start a VM in Virtual Machines first.
          </p>
          <div className="codex-project-choice">
            <Button onClick={onClose}>Cancel</Button>
            <Button primary onClick={() => desktop.openApp('machines')}>
              Open Virtual Machines
            </Button>
          </div>
        </div>
      ) : (
        <>
          <div className="codex-vm-picker-fields">
            <Select
              label="Target VM"
              value={selected?.id || ''}
              onChange={(event) => {
                setSelectedId(event.target.value);
                setProjectPath('');
              }}
              disabled={starting}
            >
              {runningMachines.map((machine) => (
                <option key={machine.id} value={machine.id}>
                  {machine.spec.name || machine.id}
                </option>
              ))}
            </Select>
            <Select
              label="VM Project"
              value={projectPath}
              onChange={(event) => setProjectPath(event.target.value)}
              disabled={starting || initialLoading}
            >
              <option value="">/projects (workspace root)</option>
              {projects.map((project) => (
                <option key={project.id} value={project.root}>
                  {project.name} (/projects/{project.root})
                </option>
              ))}
            </Select>
          </div>

          {!hasCodexCap && selected && (
            <p className="app-error" role="alert">
              This VM image does not declare the <code>codex</code> guest
              capability. Recreate or upgrade the VM with the current AXV guest
              image.
            </p>
          )}

          {hasCodexCap && initialLoading && !vmInfo && (
            <p className="codex-note" role="status">
              Checking Codex CLI and authentication in VM…
            </p>
          )}

          {infoError && (
            <p className="app-error" role="alert">
              {infoError}
            </p>
          )}

          {hasCodexCap && vmInfo && (
            <div className="codex-vm-status-card" data-testid="codex-vm-status">
              <div className="codex-vm-status-row">
                <span>Codex CLI</span>
                <strong>
                  {vmInfo.ready
                    ? `${vmInfo.codexVersion || 'Ready'}${cliSourceSuffix}`
                    : canAutoSync
                      ? `Auto-sync from host (${vmInfo.hostCodexVersion || 'cached CLI'})`
                      : vmInfo.installed
                        ? `Update needed (${vmInfo.codexVersion || 'installed'})`
                        : 'Not installed in VM'}
                </strong>
                {vmInfo.ready && vmInfo.updateAvailable && (
                  <Button
                    disabled={syncing || starting}
                    onClick={() => void syncHostCLI()}
                  >
                    {syncing ? 'Updating…' : 'Update CLI'}
                  </Button>
                )}
                {!vmInfo.ready && !canAutoSync && (
                  <Button
                    disabled={installing || requestingInstall || starting}
                    onClick={() => void startInstall()}
                  >
                    {installing || requestingInstall
                      ? 'Installing…'
                      : vmInfo.installed
                        ? 'Update Codex CLI'
                        : 'Install Codex CLI in VM'}
                  </Button>
                )}
                {!vmInfo.ready && canAutoSync && (
                  <Button
                    disabled={syncing || starting}
                    onClick={() => void syncHostCLI()}
                  >
                    {syncing ? 'Syncing…' : 'Sync CLI now'}
                  </Button>
                )}
              </div>
              {vmInfo.install.state !== 'idle' && vmInfo.install.message && (
                <p className="codex-note" role="status">
                  {vmInfo.install.message}
                </p>
              )}
              <div className="codex-vm-status-row">
                <span>Auth</span>
                <span>{authBadge}</span>
                {vmInfo.authMode === 'none' && (
                  <Button
                    disabled={openingTerminal}
                    onClick={() => void openVMTerminalForSignIn()}
                  >
                    {openingTerminal
                      ? 'Opening…'
                      : 'Open VM Terminal to Sign In'}
                  </Button>
                )}
              </div>
              {vmInfo.reason && !vmInfo.ready && !canAutoSync && (
                <p className="codex-note">{vmInfo.reason}</p>
              )}
            </div>
          )}

          {panelError && (
            <p className="app-error" role="alert">
              {panelError}
            </p>
          )}

          <div className="codex-project-choice">
            <Button disabled={starting} onClick={onClose}>
              Cancel
            </Button>
            {hasCodexCap && selected && (
              <Button disabled={loadingInfo || starting} onClick={recheckVM}>
                {loadingInfo && loadedKey === selectedKey
                  ? 'Checking…'
                  : 'Re-check VM'}
              </Button>
            )}
            <Button
              primary
              disabled={!canStart || starting}
              onClick={() => void startVMSession()}
            >
              {startingStage === 'syncing'
                ? 'Syncing CLI…'
                : startingStage === 'starting'
                  ? 'Starting in VM…'
                  : 'Start in VM'}
            </Button>
          </div>
        </>
      )}
    </section>
  );
}
