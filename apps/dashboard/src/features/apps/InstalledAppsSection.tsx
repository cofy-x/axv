import type { ReactNode } from 'react';
import { Button, PixelIcon } from '@cofy-x/axv-nextstep';
import { formatBytes, summarizeCapabilities } from './package-utils';
import { installedAppId } from './types';
import type { AppRecord } from './types';

interface InstalledAppsSectionProps {
  installed: AppRecord[];
  removed: AppRecord[];
  loading: boolean;
  snapshotError: string;
  disabled: boolean;
  addPanelOpen: boolean;
  onOpenAddPanel: () => void;
  onOpenApplication: (app: AppRecord) => void;
  onToggleEnabled: (app: AppRecord) => void;
  onExportData: (app: AppRecord) => void;
  renderMoreActions: (app: AppRecord) => ReactNode;
  renderDesktopOption: (appId: string, title: string) => ReactNode;
}

function describeServiceTarget(app: AppRecord): string {
  const svc = app.service;
  if (!svc) return 'Service';
  if (svc.targetType === 'local') {
    return `127.0.0.1:${svc.port}${svc.path && svc.path !== '/' ? svc.path : ''}`;
  }
  if (svc.targetType === 'vm') {
    return `VM ${svc.projectName || svc.projectId}:${svc.port}`;
  }
  return svc.url || 'HTTPS URL';
}

function serviceTypeBadge(app: AppRecord): string {
  const svc = app.service;
  if (!svc) return 'Service';
  if (svc.targetType === 'local') return `Local :${svc.port}`;
  if (svc.targetType === 'vm') return `VM :${svc.port}`;
  return 'HTTPS URL';
}

export function InstalledAppsSection({
  installed,
  removed,
  loading,
  snapshotError,
  disabled,
  addPanelOpen,
  onOpenAddPanel,
  onOpenApplication,
  onToggleEnabled,
  onExportData,
  renderMoreActions,
  renderDesktopOption,
}: InstalledAppsSectionProps) {
  return (
    <>
      <section
        className="applications-section"
        aria-labelledby="applications-installed-heading"
      >
        <div className="applications-heading">
          <h2 id="applications-installed-heading">Installed applications</h2>
          <span className="applications-count">{installed.length}</span>
        </div>
        {loading ? (
          <p className="applications-meta" role="status">
            Loading applications…
          </p>
        ) : snapshotError && installed.length === 0 ? (
          <p className="applications-meta">
            Installed applications are unavailable until the catalog refreshes.
          </p>
        ) : installed.length === 0 ? (
          <div className="applications-empty">
            <div className="applications-empty-body">
              <p className="applications-empty-title">No apps installed yet</p>
              <p className="applications-meta">
                Install a `.zip` app bundle or try the built-in Checklist
                example.
              </p>
            </div>
            {!addPanelOpen && (
              <div className="applications-actions">
                <Button disabled={disabled} onClick={onOpenAddPanel}>
                  Install app
                </Button>
              </div>
            )}
          </div>
        ) : (
          <ul className="applications-list">
            {installed.map((app) => (
              <li className="applications-row" key={app.id}>
                <div className="applications-row-head">
                  <div className="applications-identity">
                    <PixelIcon
                      name={app.icon || 'document'}
                      src={app.iconUrl}
                      size={28}
                    />
                    <div className="applications-identity-text">
                      <h3>{app.title}</h3>
                      <p className="applications-meta">
                        {app.id}
                        {app.kind === 'service'
                          ? ` · ${describeServiceTarget(app)}`
                          : ` · v${app.version}`}
                        {app.kind === 'bundle' && app.dataBytes > 0
                          ? ` · ${formatBytes(app.dataBytes)} saved`
                          : ''}
                      </p>
                      {app.description && (
                        <p className="applications-meta">{app.description}</p>
                      )}
                    </div>
                  </div>
                  <div className="applications-actions applications-row-actions">
                    {app.enabled ? (
                      <Button
                        primary
                        disabled={disabled}
                        onClick={() => onOpenApplication(app)}
                      >
                        Open
                      </Button>
                    ) : (
                      <Button
                        disabled={disabled}
                        onClick={() => onToggleEnabled(app)}
                      >
                        Enable
                      </Button>
                    )}
                    {renderMoreActions(app)}
                  </div>
                </div>
                <div className="applications-row-footer">
                  <span className="applications-state">
                    <span
                      className={`applications-pill ${app.enabled ? 'is-enabled' : 'is-disabled'}`}
                    >
                      {app.enabled ? 'Enabled' : 'Disabled'}
                    </span>
                    {app.kind === 'service' ? (
                      <>
                        <span className="applications-pill">
                          {serviceTypeBadge(app)}
                        </span>
                        {app.service?.remoteUrl && (
                          <span className="applications-pill">
                            Remote HTTPS
                          </span>
                        )}
                      </>
                    ) : (
                      summarizeCapabilities(app.grants).map((label) => (
                        <span className="applications-pill" key={label}>
                          {label}
                        </span>
                      ))
                    )}
                  </span>
                  {renderDesktopOption(installedAppId(app.id), app.title)}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {removed.length > 0 && (
        <section
          className="applications-section"
          aria-labelledby="applications-removed-heading"
        >
          <div className="applications-heading">
            <h2 id="applications-removed-heading">Uninstalled data</h2>
            <span className="applications-count">{removed.length}</span>
          </div>
          <ul className="applications-list">
            {removed.map((app) => (
              <li className="applications-row" key={app.id}>
                <div className="applications-row-head">
                  <div className="applications-identity">
                    <PixelIcon name={app.icon || 'document'} size={24} />
                    <div className="applications-identity-text">
                      <h3>{app.title}</h3>
                      <p className="applications-meta">
                        {app.id} · {formatBytes(app.dataBytes)} retained
                      </p>
                    </div>
                  </div>
                  <div className="applications-actions applications-row-actions">
                    <Button
                      disabled={disabled}
                      onClick={() => onExportData(app)}
                    >
                      Export data
                    </Button>
                    {renderMoreActions(app)}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
