import { Button, Select } from '@cofy-x/axv-nextstep';
import type { DesktopAPI } from '@cofy-x/axv-nextstep';
import type { Machine } from '../../../shared/domains/machines/types';
import type { CodexSessionRecord } from '../../../shared/domains/codex/api';
import { useVMNewSession } from './useVMNewSession';

export { startVMInstallPoller } from './useVMNewSession';

interface VMNewSessionPanelProps {
  desktop: DesktopAPI;
  machines: Machine[];
  initialMachineId?: string;
  initialHostId?: string;
  initialProjectId?: string;
  initialProjectPath?: string;
  onClose: () => void;
  onStarted: (session: CodexSessionRecord) => void;
}

export function VMNewSessionPanel({
  desktop,
  machines,
  initialMachineId,
  initialHostId,
  initialProjectId,
  initialProjectPath,
  onClose,
  onStarted,
}: VMNewSessionPanelProps) {
  const {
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
  } = useVMNewSession({
    desktop,
    machines,
    initialMachineId,
    initialHostId,
    initialProjectId,
    initialProjectPath,
    onStarted,
  });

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
                selectMachine(event.target.value);
              }}
              disabled={starting}
            >
              {!selected && (
                <option value="" disabled>
                  VM unavailable · Choose a VM
                </option>
              )}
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
              disabled={starting || initialLoading || !selected}
            >
              <option value="">/projects (workspace root)</option>
              {projectPath &&
                !projects.some((project) => project.root === projectPath) && (
                  <option value={projectPath}>
                    {projectPath.startsWith('/')
                      ? projectPath
                      : '/projects/' + projectPath}
                  </option>
                )}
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
                    {openingTerminal ? 'Opening…' : 'VM Terminal'}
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
              <Button
                disabled={
                  loadingInfo ||
                  starting ||
                  syncing ||
                  installing ||
                  requestingInstall
                }
                onClick={recheckVM}
              >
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
