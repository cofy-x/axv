import { Button, Checkbox } from '@cofy-x/axv-nextstep';
import type { AppCapabilities, AppRecord } from './types';

interface AppPermissionsPanelProps {
  app: AppRecord;
  grants: AppCapabilities;
  disabled: boolean;
  busy: boolean;
  onChangeGrants: (next: AppCapabilities) => void;
  onClose: () => void;
  onSave: () => void;
}

export function AppPermissionsPanel({
  app,
  grants,
  disabled,
  busy,
  onChangeGrants,
  onClose,
  onSave,
}: AppPermissionsPanelProps) {
  const { capabilities } = app;
  const hasCapabilities =
    capabilities.storage ||
    capabilities.notifications ||
    capabilities.clipboard ||
    !!capabilities.http?.domains.length;

  function toggleDomain(domain: string, enabled: boolean) {
    const current = new Set(grants.http?.domains ?? []);
    if (enabled) current.add(domain);
    else current.delete(domain);
    const nextDomains = [...current].sort();
    onChangeGrants({
      ...grants,
      http: nextDomains.length ? { domains: nextDomains } : undefined,
    });
  }

  return (
    <section
      className="applications-add-panel"
      aria-label={`Permissions for ${app.title}`}
    >
      <div className="applications-panel-heading">
        <h2>Permissions · {app.title}</h2>
        <Button disabled={busy} onClick={onClose}>
          Close
        </Button>
      </div>
      {!hasCapabilities ? (
        <p className="applications-meta">
          No special permissions requested by this application.
        </p>
      ) : (
        <div className="applications-permission-list">
          {capabilities.storage && (
            <Checkbox
              disabled={disabled}
              checked={!!grants.storage}
              onChange={(event) =>
                onChangeGrants({
                  ...grants,
                  storage: event.currentTarget.checked || undefined,
                })
              }
            >
              Private app storage (KV + blobs, up to 32 MiB)
            </Checkbox>
          )}
          {capabilities.notifications && (
            <Checkbox
              disabled={disabled}
              checked={!!grants.notifications}
              onChange={(event) =>
                onChangeGrants({
                  ...grants,
                  notifications: event.currentTarget.checked || undefined,
                })
              }
            >
              Desktop notifications
            </Checkbox>
          )}
          {capabilities.clipboard && (
            <Checkbox
              disabled={disabled}
              checked={!!grants.clipboard}
              onChange={(event) =>
                onChangeGrants({
                  ...grants,
                  clipboard: event.currentTarget.checked || undefined,
                })
              }
            >
              Clipboard access (when window is active)
            </Checkbox>
          )}
          {capabilities.http?.domains.map((domain) => (
            <Checkbox
              key={domain}
              disabled={disabled}
              checked={(grants.http?.domains ?? []).includes(domain)}
              onChange={(event) =>
                toggleDomain(domain, event.currentTarget.checked)
              }
            >
              HTTPS proxy access to <code>{domain}</code>
            </Checkbox>
          ))}
        </div>
      )}
      <div className="applications-actions">
        <Button disabled={busy} onClick={onClose}>
          Cancel
        </Button>
        <Button primary disabled={disabled} onClick={onSave}>
          Save permissions
        </Button>
      </div>
    </section>
  );
}
