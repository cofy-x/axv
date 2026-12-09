import { Button, Field, Select } from '@cofy-x/axv-nextstep';
import type { DesktopAPI } from '@cofy-x/axv-nextstep';
import type {
  PreparationCheck,
  PreparationPlan,
} from '../../../shared/domains/machines/api';
import type { PreparationDraft } from './preparation-form';
import { linuxVMSetupGuide } from '../../../shared/domains/machines/presentation';
import { HostServiceGuidance } from '../preparation/HostServiceGuidance';

type LocalServiceCheck = NonNullable<PreparationCheck['localService']>;
type PreparationCheckItem = PreparationPlan['checks'][number];

const serviceStatusLabel: Record<LocalServiceCheck['status'], string> = {
  missing: 'Firecracker service not found',
  permission_denied: 'Firecracker access denied',
  unavailable: 'Firecracker service unavailable',
  ready: 'Firecracker service detected',
};

interface LinuxPreparationFormProps {
  desktop: DesktopAPI;
  busy: boolean;
  reviewing: boolean;
  refreshing: boolean;
  hasConnectionError: boolean;
  simpleConnect: boolean;
  readyToConnect: boolean;
  canConnect: boolean;
  directConnect: boolean;
  expired: boolean;
  socketConnection: boolean;
  connectionPath: string;
  connectionDraft: PreparationDraft;
  connectionEdits?: PreparationDraft;
  connectionPlan?: PreparationPlan;
  serviceCheck?: LocalServiceCheck;
  hostGuidance?: { instruction: string; command?: string };
  remainingFailures: PreparationCheckItem[];
  draftError: string;
  onConnectionEditsChange: (next?: PreparationDraft) => void;
  onSubmit: () => void;
  onShowDiagnostics: () => void;
}

export function LinuxPreparationForm({
  desktop,
  busy,
  reviewing,
  refreshing,
  hasConnectionError,
  simpleConnect,
  readyToConnect,
  canConnect,
  directConnect,
  expired,
  socketConnection,
  connectionPath,
  connectionDraft,
  connectionEdits,
  connectionPlan,
  serviceCheck,
  hostGuidance,
  remainingFailures,
  draftError,
  onConnectionEditsChange,
  onSubmit,
  onShowDiagnostics,
}: LinuxPreparationFormProps) {
  return (
    <form
      className="machines-form machines-linux-setup"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      {hostGuidance && (
        <HostServiceGuidance
          instruction={hostGuidance.instruction}
          command={hostGuidance.command}
          desktop={desktop}
        />
      )}
      {simpleConnect && !connectionEdits && (
        <dl className="machines-connection-summary">
          <div>
            <dt>Service</dt>
            <dd>Local Firecracker · ready</dd>
          </div>
          <div>
            <dt>Connection</dt>
            <dd>
              <code>{connectionPath}</code>
            </dd>
          </div>
        </dl>
      )}
      {!simpleConnect &&
        !hostGuidance &&
        (connectionEdits ? (
          <div className="machines-connection-fields">
            <Select
              label="Read connection from"
              value={connectionEdits.connection}
              disabled={busy || reviewing}
              autoFocus
              onChange={(event) =>
                onConnectionEditsChange({
                  ...connectionEdits,
                  connection:
                    event.target.value === 'socket'
                      ? 'socket'
                      : 'configuration',
                })
              }
            >
              <option value="socket">Local Unix socket</option>
              <option value="configuration">Local configuration file</option>
            </Select>
            {connectionEdits.connection === 'socket' ? (
              <Field
                label="Local service socket"
                value={connectionEdits.socket}
                required
                spellCheck={false}
                disabled={busy || reviewing}
                onChange={(event) =>
                  onConnectionEditsChange({
                    ...connectionEdits,
                    socket: event.target.value,
                  })
                }
              />
            ) : (
              <Field
                label="Local service configuration"
                value={connectionEdits.hostConfig}
                required
                spellCheck={false}
                disabled={busy || reviewing}
                onChange={(event) =>
                  onConnectionEditsChange({
                    ...connectionEdits,
                    hostConfig: event.target.value,
                  })
                }
              />
            )}
          </div>
        ) : (
          <dl className="info-list machines-details">
            <dt>{socketConnection ? 'Socket' : 'Host configuration'}</dt>
            <dd>
              <code>{connectionPath}</code>
            </dd>
            {!socketConnection && connectionPlan?.request.socket && (
              <>
                <dt>Resolved socket</dt>
                <dd>
                  <code>{connectionPlan.request.socket}</code>
                </dd>
              </>
            )}
          </dl>
        ))}
      {!simpleConnect &&
        !connectionEdits &&
        (connectionPlan && !connectionPlan.canStart ? (
          <div role="status">
            {hostGuidance && (
              <p>Connection checked. The default socket is missing.</p>
            )}
            {remainingFailures.map((check) => (
              <div key={check.id}>
                <strong>{check.label}</strong>
                <p className="machines-form-help">{check.detail}</p>
              </div>
            ))}
          </div>
        ) : expired ? (
          <p className="machines-warning" role="status">
            Connection check expired. Check again to connect.
          </p>
        ) : canConnect ? (
          <p role="status">Connection verified</p>
        ) : null)}
      {!simpleConnect &&
        !connectionEdits &&
        serviceCheck &&
        (hostGuidance
          ? serviceCheck.status === 'permission_denied'
          : !connectionPlan) && (
          <div role="status">
            <strong>{serviceStatusLabel[serviceCheck.status]}</strong>
            <p className="machines-form-help">{serviceCheck.detail}</p>
          </div>
        )}
      {!hostGuidance &&
        !connectionEdits &&
        !canConnect &&
        serviceCheck?.status !== 'ready' && (
          <p className="machines-form-help">
            <a href={linuxVMSetupGuide} target="_blank" rel="noreferrer">
              Linux VM setup guide
            </a>
          </p>
        )}
      {draftError && <p className="machines-warning">{draftError}</p>}
      <div className="machines-form-actions machines-connection-actions">
        <Button
          type="submit"
          primary={!hostGuidance}
          disabled={
            busy ||
            reviewing ||
            (hasConnectionError ? refreshing : !!draftError)
          }
        >
          {hasConnectionError
            ? 'Check again'
            : reviewing
              ? 'Checking connection…'
              : canConnect || directConnect
                ? 'Connect'
                : 'Check connection'}
        </Button>
        <Button
          className={readyToConnect ? 'machines-text-button' : undefined}
          disabled={busy || reviewing}
          onClick={() =>
            onConnectionEditsChange(
              connectionEdits ? undefined : connectionDraft,
            )
          }
        >
          {connectionEdits ? 'Cancel' : 'Edit connection'}
        </Button>
        <Button
          className={readyToConnect ? 'machines-text-button' : undefined}
          onClick={onShowDiagnostics}
        >
          Diagnostics
        </Button>
      </div>
    </form>
  );
}
