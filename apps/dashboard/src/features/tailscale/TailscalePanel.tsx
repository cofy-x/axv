import { useEffect, useRef, useState } from 'react';
import './tailscale.css';
import { Button, IconButton } from '@cofy-x/axv-nextstep';
import type { AppWindowProps } from '@cofy-x/axv-nextstep';
import { confirmDialog } from '../../shared/desktop/dialogs';
import { canAuthorize, connectionAPI, readyURL } from './api';
import { useLocalRemoteStatus } from './local-status';
import { useConnectionStatus } from './useConnectionStatus';
import { connectionPresentation, connectionSteps } from './presentation';
import type {
  ConnectionSnapshot,
  LocalRemoteSnapshot,
  RemoteAction,
} from './types';

interface CopyStatus {
  message: string;
  error: boolean;
}

const changingSummaries: Record<RemoteAction, string> = {
  enable: 'Starting AXV’s embedded Tailscale node.',
  retry: 'Restarting AXV’s embedded Tailscale node.',
  disable: 'Stopping AXV’s embedded Tailscale node.',
};

export function TailscaleDetails({
  snapshot,
  localStatus = { loading: false },
  interactive = true,
  changing,
  copyStatus = { message: '', error: false },
  diagnosticsOpen = false,
  onDiagnosticsToggle,
  onSetEnabled,
  onCopy,
}: {
  snapshot: ConnectionSnapshot;
  localStatus?: LocalRemoteSnapshot;
  interactive?: boolean;
  changing?: RemoteAction;
  copyStatus?: CopyStatus;
  diagnosticsOpen?: boolean;
  onDiagnosticsToggle?: (open: boolean) => void;
  onSetEnabled?: (enabled: boolean) => void;
  onCopy: (label: string, value: string) => void;
}) {
  const { info, error } = snapshot;
  const status = connectionPresentation(snapshot, changing);
  const url = !error && !changing ? readyURL(info) : undefined;
  const authorize = interactive && !error && !changing && canAuthorize(info);
  if (!info)
    return (
      <div className="tailscale-card">
        <p className="tailscale-empty">
          {snapshot.loading
            ? 'Checking…'
            : 'Status unavailable. Refresh to check.'}
        </p>
      </div>
    );
  const { remote } = info;
  const showSteps = !error && remote.supported && info.local;
  const steps = showSteps ? connectionSteps(remote.enabled, remote.state) : [];
  const certProvisioning =
    info.local &&
    remote.state === 'needs-https' &&
    localStatus.status?.state === 'needs-https' &&
    localStatus.status.httpsPhase === 'provisioning';
  const errorDetail =
    (info.local && localStatus.localError) ||
    remote.message ||
    'Remote access encountered an error.';
  const readyWarning =
    (info.local && localStatus.localError) || remote.message || '';
  const showDiagnostics = info.local && remote.supported;
  return (
    <section
      aria-labelledby="tailscale-axv-title"
      className="tailscale-section"
    >
      <div className="tailscale-card">
        <div className="tailscale-heading">
          <h2 id="tailscale-axv-title">Remote access</h2>
          <p
            className={`tailscale-state is-${status.remoteTone}`}
            role="status"
            aria-atomic="true"
          >
            <span
              className={`tailscale-status-dot is-${status.remoteTone}`}
              aria-hidden="true"
            />
            {status.remote}
          </p>
        </div>
        {steps.length > 0 && (
          <ol className="tailscale-steps" aria-label="Setup progress">
            {steps.map((step, index) => (
              <li
                key={step.id}
                className={`tailscale-step is-${step.status}`}
                aria-current={step.status === 'active' ? 'step' : undefined}
              >
                <span className="tailscale-step-marker" aria-hidden="true">
                  {step.status === 'done' ? '✓' : index + 1}
                </span>
                {step.status === 'done' && (
                  <span className="visually-hidden">Completed</span>
                )}
                <span>{step.label}</span>
              </li>
            ))}
          </ol>
        )}
        <div className="tailscale-summary">
          {changing ? (
            <p>{changingSummaries[changing]}</p>
          ) : error ? (
            <p>Refresh to check the current connection state.</p>
          ) : !remote.supported ? (
            <p>Requires an AXV server running macOS or Linux.</p>
          ) : remote.state === 'disabled' ? (
            <p>Access AXV from your other devices.</p>
          ) : remote.state === 'starting' ? (
            <p>Starting AXV’s embedded Tailscale node.</p>
          ) : remote.state === 'needs-login' ? (
            info.local ? (
              <div className="tailscale-callout">
                <p>Sign in with your Tailscale account.</p>
                {authorize && localStatus.loading && !localStatus.authUrl && (
                  <p role="status">Loading authorization…</p>
                )}
                {authorize && (localStatus.authError || localStatus.error) && (
                  <p className="app-error" role="alert">
                    {localStatus.authError || localStatus.error}
                  </p>
                )}
              </div>
            ) : (
              <p>Tailscale sign-in must be completed on this workstation.</p>
            )
          ) : remote.state === 'needs-https' ? (
            <div className="tailscale-callout">
              {certProvisioning ? (
                localStatus.localError ? (
                  <p>
                    {localStatus.localError}{' '}
                    <a
                      href="https://login.tailscale.com/admin/dns"
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      Tailscale DNS settings
                    </a>
                  </p>
                ) : (
                  <p>
                    Requesting a Tailscale HTTPS certificate. AXV continues
                    automatically.
                  </p>
                )
              ) : (
                <p>
                  Enable MagicDNS and HTTPS certificates in{' '}
                  <a
                    href="https://login.tailscale.com/admin/dns"
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Tailscale DNS settings
                  </a>
                  . AXV continues automatically.
                </p>
              )}
              <p className="fine-print">
                The hostname appears in public certificate logs. Access stays
                private.
              </p>
            </div>
          ) : remote.state === 'ready' ? (
            readyWarning ? (
              <div className="tailscale-callout" role="status">
                <p>{readyWarning}</p>
              </div>
            ) : null
          ) : remote.state === 'stopped' ? (
            <p>
              {info.local
                ? 'Remote access is stopped. Retry to reconnect.'
                : 'Remote access is stopped.'}
            </p>
          ) : (
            <>
              <div className="tailscale-callout is-error" role="alert">
                <p>{errorDetail}</p>
              </div>
              {info.local && <p>Retry to reconnect.</p>}
            </>
          )}
        </div>
        {url && (
          <div className="tailscale-url-card">
            <dl className="info-list">
              <dt>HTTPS URL</dt>
              <dd>
                <div className="tailscale-url">
                  <a href={url} target="_blank" rel="noopener noreferrer">
                    {url}
                  </a>
                  <IconButton
                    icon="copy"
                    label="Copy HTTPS URL"
                    disabled={!interactive}
                    onClick={() => onCopy('HTTPS URL', url)}
                  />
                </div>
              </dd>
            </dl>
          </div>
        )}
        {(url || copyStatus.message) && (
          <p
            className={`tailscale-copy-status${copyStatus.error ? ' app-error' : ''}`}
            role={copyStatus.error ? 'alert' : 'status'}
          >
            {copyStatus.message}
          </p>
        )}
        {info.local && remote.supported && onSetEnabled && (
          <div className="tailscale-controls">
            <div className="tailscale-actions">
              {authorize && localStatus.authUrl && (
                <a
                  className="ns-button ns-default tailscale-authorize"
                  href={localStatus.authUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  referrerPolicy="no-referrer"
                >
                  Authorize
                </a>
              )}
              {remote.enabled &&
                (remote.state === 'error' || remote.state === 'stopped') && (
                  <Button
                    primary
                    disabled={!interactive || !!error || !!changing}
                    onClick={() => onSetEnabled(true)}
                  >
                    Retry
                  </Button>
                )}
              <Button
                primary={!remote.enabled}
                disabled={!interactive || !!error || !!changing}
                onClick={() => onSetEnabled(!remote.enabled)}
              >
                {remote.enabled ? 'Disable' : 'Enable'}
              </Button>
            </div>
            <p className="fine-print">
              {remote.enabled
                ? 'Starts with AXV. Disabling keeps authorization.'
                : 'Enabling is saved for future launches.'}
            </p>
          </div>
        )}
        {!info.local && (
          <p className="fine-print tailscale-remote-note">
            Manage remote access on the computer running AXV.
          </p>
        )}
      </div>
      {showDiagnostics && (
        <details
          className="tailscale-disclosure"
          open={diagnosticsOpen}
          onToggle={(event) => onDiagnosticsToggle?.(event.currentTarget.open)}
        >
          <summary className="ns-disclosure">Details</summary>
          <div className="tailscale-disclosure-body">
            {error ? (
              <p>Refresh connection status before loading details.</p>
            ) : localStatus.error && !localStatus.status ? (
              <p className="app-error" role="alert">
                {localStatus.error}
              </p>
            ) : localStatus.status ? (
              <>
                {localStatus.error && (
                  <p className="app-error" role="alert">
                    {localStatus.error}
                  </p>
                )}
                <dl className="info-list">
                  <dt>Hostname</dt>
                  <dd>{localStatus.status.hostname || 'axv'}</dd>
                  <dt>Owner user ID</dt>
                  <dd>
                    {localStatus.status.ownerUserId || 'Not enrolled yet'}
                  </dd>
                  <dt>State</dt>
                  <dd>{localStatus.status.state}</dd>
                  <dt>Instance</dt>
                  <dd>{localStatus.status.instanceId}</dd>
                </dl>
              </>
            ) : (
              <p role="status">Loading details…</p>
            )}
          </div>
        </details>
      )}
      <details className="tailscale-disclosure">
        <summary className="ns-disclosure">Connect another device</summary>
        <div className="tailscale-disclosure-body">
          <ol>
            <li>
              <a
                href="https://tailscale.com/download"
                target="_blank"
                rel="noopener noreferrer"
              >
                Install Tailscale
              </a>{' '}
              on the device you want to connect from.
            </li>
            <li>
              Connect with the same Tailscale account that authorized AXV.
            </li>
            <li>When AXV is ready, open its HTTPS URL on that device.</li>
          </ol>
          <p>
            Tailscale is built into AXV. No system installation is needed on the
            AXV server; its DNS, routes and firewall stay unchanged.
          </p>
          <p>The desktop uses this workstation’s files, agents and VMs.</p>
        </div>
      </details>
    </section>
  );
}

export function TailscalePanel({
  interactive = true,
  window,
  desktop,
}: AppWindowProps) {
  const { setTitle } = desktop;
  useEffect(() => setTitle(window.id, 'Tailscale'), [setTitle, window.id]);
  const snapshot = useConnectionStatus(interactive);
  const [revision, setRevision] = useState(0);
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  const [changing, setChanging] = useState<RemoteAction>();
  const [changeError, setChangeError] = useState('');
  const [copyStatus, setCopyStatus] = useState<CopyStatus>({
    message: '',
    error: false,
  });
  const mutation = useRef<AbortController | null>(null);
  const actionPending = useRef(false);
  const latest = useRef({ interactive, snapshot });
  latest.current = { interactive, snapshot };
  useEffect(() => () => mutation.current?.abort(), []);
  const currentURL = readyURL(snapshot.info);
  useEffect(() => {
    setCopyStatus({ message: '', error: false });
  }, [currentURL]);
  const localStatus = useLocalRemoteStatus({
    interactive,
    info: snapshot.info,
    changing: !!changing,
    hasConnectionError: !!snapshot.error,
    diagnosticsOpen,
    revision,
    updatedAt: snapshot.updatedAt,
  });
  const setEnabled = async (enabled: boolean) => {
    if (actionPending.current) return;
    actionPending.current = true;
    try {
      if (!enabled && snapshot.info?.remote.state === 'ready') {
        const confirmed = await confirmDialog(desktop, {
          title: 'Disable remote access?',
          message:
            'Remote browsers will disconnect and their host shells will end. Codex views will detach; Codex runs and VMs will continue. Local work stays open, and node authorization is kept.',
          confirmLabel: 'Disable',
          defaultButton: 'cancel',
        });
        if (!confirmed) return;
      }
      const current = latest.current;
      const info = current.snapshot.info;
      if (
        !current.interactive ||
        current.snapshot.error ||
        !info?.local ||
        !info.remote.supported
      )
        return;
      const action: RemoteAction = !enabled
        ? 'disable'
        : info.remote.enabled
          ? 'retry'
          : 'enable';
      const controller = new AbortController();
      mutation.current = controller;
      setChanging(action);
      setChangeError('');
      setCopyStatus({ message: '', error: false });
      const signal = AbortSignal.any([
        controller.signal,
        AbortSignal.timeout(30000),
      ]);
      try {
        const updated = await connectionAPI.setEnabled(info, enabled, signal);
        signal.throwIfAborted();
        if (!controller.signal.aborted && updated) {
          latest.current.snapshot.accept({ ...info, remote: updated });
        }
      } catch (error) {
        if (!controller.signal.aborted)
          setChangeError(
            signal.aborted
              ? 'Could not confirm the change in time. Refresh to check the current state.'
              : error instanceof Error
                ? error.message
                : 'Could not save remote access. Refresh to retry.',
          );
      } finally {
        mutation.current = null;
        if (!controller.signal.aborted) {
          setChanging(undefined);
          latest.current.snapshot.refresh();
        }
      }
    } finally {
      actionPending.current = false;
    }
  };
  const copy = async (label: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopyStatus({ message: `${label} copied.`, error: false });
    } catch {
      setCopyStatus({
        message: `Could not copy ${label}. Select the address and copy it manually.`,
        error: true,
      });
    }
  };
  return (
    <div className="tailscale-app">
      <div className="app-toolbar">
        <span className="toolbar-caption">
          {!snapshot.info && snapshot.loading
            ? 'Checking…'
            : snapshot.error
              ? 'Status unavailable'
              : 'Connection status'}
        </span>
        <IconButton
          icon="refresh"
          label="Refresh"
          disabled={!interactive || snapshot.loading || !!changing}
          onClick={() => {
            setChangeError('');
            snapshot.refresh();
            setRevision((value) => value + 1);
          }}
        />
      </div>
      <div className="app-pad tailscale-content" aria-busy={!!changing}>
        {snapshot.error && (
          <p className="app-error" role="alert">
            {snapshot.error}
          </p>
        )}
        {snapshot.error && snapshot.info && (
          <p className="tailscale-stale-note">
            Showing previous details. Current connection state is unknown.
          </p>
        )}
        {changeError && (
          <p className="app-error" role="alert">
            {changeError}
          </p>
        )}
        <TailscaleDetails
          snapshot={snapshot}
          localStatus={localStatus}
          interactive={interactive}
          changing={changing}
          copyStatus={copyStatus}
          diagnosticsOpen={diagnosticsOpen}
          onDiagnosticsToggle={setDiagnosticsOpen}
          onSetEnabled={(enabled) => void setEnabled(enabled)}
          onCopy={(label, value) => void copy(label, value)}
        />
      </div>
    </div>
  );
}
