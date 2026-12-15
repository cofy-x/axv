import { Button, Checkbox, Field } from '@cofy-x/axv-nextstep';
import {
  computeCapabilityDiff,
  downloadBytes,
  formatBytes,
} from './package-utils';
import { getChecklistBundleZip } from './sample';
import type { AppCapabilities, AppRecord, BundleInspection } from './types';

export interface StagedBundle {
  zipBytes: Uint8Array;
  inspection: BundleInspection;
  grants: AppCapabilities;
  storeId: string;
  expectedGeneration: number;
}

interface AddBundlePanelProps {
  panelId: string;
  open: boolean;
  disabled: boolean;
  busy: boolean;
  staged?: StagedBundle;
  currentApp?: AppRecord;
  reviewStale: boolean;
  onClose: () => void;
  onSelectFile: (file: File) => void;
  onStageZip: (zipBytes: Uint8Array) => void;
  onChangeGrants: (next: AppCapabilities) => void;
  onCancelReview: () => void;
  onInstall: () => void;
}

export function AddBundlePanel({
  panelId,
  open,
  disabled,
  busy,
  staged,
  currentApp,
  reviewStale,
  onClose,
  onSelectFile,
  onStageZip,
  onChangeGrants,
  onCancelReview,
  onInstall,
}: AddBundlePanelProps) {
  const manifest = staged?.inspection.summary.manifest;
  const reqCaps = manifest?.capabilities;
  const diff =
    staged && reqCaps
      ? computeCapabilityDiff(
          reqCaps,
          staged.inspection.existing?.installed
            ? staged.inspection.existing.grants
            : undefined,
        )
      : undefined;

  const isUpgrade = !!currentApp?.installed;

  function toggleDomain(domain: string, enabled: boolean) {
    if (!staged) return;
    const current = new Set(staged.grants.http?.domains ?? []);
    if (enabled) current.add(domain);
    else current.delete(domain);
    const nextDomains = [...current].sort();
    onChangeGrants({
      ...staged.grants,
      http: nextDomains.length ? { domains: nextDomains } : undefined,
    });
  }

  return (
    <section
      className="applications-add-panel"
      id={panelId}
      hidden={!open}
      aria-labelledby={`${panelId}-heading`}
    >
      <div className="applications-panel-heading">
        <h2 id={`${panelId}-heading`}>Install an app bundle</h2>
        <Button onClick={onClose}>Close</Button>
      </div>
      <p className="applications-meta">
        Upload a `.zip` bundle containing <code>axv-app.json</code> and static
        web assets (ESM, CSS, WASM, icons).
      </p>
      <Field
        label="App bundle (.zip)"
        className="applications-package-input"
        type="file"
        accept=".zip,application/zip"
        disabled={disabled}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (file) onSelectFile(file);
        }}
      />
      <div className="applications-actions applications-example-actions">
        <Button
          disabled={disabled}
          onClick={() => onStageZip(getChecklistBundleZip())}
        >
          Install Checklist
        </Button>
        <Button
          onClick={() =>
            downloadBytes(
              'local.checklist-2.0.0.zip',
              getChecklistBundleZip(),
              'application/zip',
            )
          }
        >
          Download example (.zip)
        </Button>
      </div>

      {staged && manifest && reqCaps && (
        <div className="applications-review">
          <h3>
            {isUpgrade
              ? `Upgrade ${manifest.title}`
              : `Review ${manifest.title}`}
          </h3>
          {manifest.description && (
            <p className="applications-meta">{manifest.description}</p>
          )}
          <dl className="info-list">
            <dt>App ID</dt>
            <dd>{manifest.id}</dd>
            <dt>Version</dt>
            <dd>
              {currentApp?.installed && `${currentApp.version} → `}
              {manifest.version}
            </dd>
            <dt>Bundle</dt>
            <dd>
              {staged.inspection.summary.fileCount} files ·{' '}
              {formatBytes(staged.inspection.summary.totalBytes)} ·{' '}
              {manifest.window.mode === 'multi'
                ? 'Multi-window'
                : 'Single window'}
            </dd>
          </dl>

          <div className="applications-permissions">
            <h4>Permissions</h4>
            {!reqCaps.storage &&
            !reqCaps.notifications &&
            !reqCaps.clipboard &&
            !reqCaps.http?.domains.length ? (
              <p className="applications-meta">
                No special permissions requested (offline UI + theme sync only).
              </p>
            ) : (
              <div className="applications-permission-list">
                {reqCaps.storage && (
                  <Checkbox
                    checked={!!staged.grants.storage}
                    onChange={(event) =>
                      onChangeGrants({
                        ...staged.grants,
                        storage: event.currentTarget.checked || undefined,
                      })
                    }
                  >
                    Private app storage (KV + blobs, up to 32 MiB)
                    {isUpgrade && diff?.newStorage && (
                      <span className="applications-pill is-new">New</span>
                    )}
                  </Checkbox>
                )}
                {reqCaps.notifications && (
                  <Checkbox
                    checked={!!staged.grants.notifications}
                    onChange={(event) =>
                      onChangeGrants({
                        ...staged.grants,
                        notifications: event.currentTarget.checked || undefined,
                      })
                    }
                  >
                    Desktop notifications
                    {isUpgrade && diff?.newNotifications && (
                      <span className="applications-pill is-new">New</span>
                    )}
                  </Checkbox>
                )}
                {reqCaps.clipboard && (
                  <Checkbox
                    checked={!!staged.grants.clipboard}
                    onChange={(event) =>
                      onChangeGrants({
                        ...staged.grants,
                        clipboard: event.currentTarget.checked || undefined,
                      })
                    }
                  >
                    Clipboard access (when window is active)
                    {isUpgrade && diff?.newClipboard && (
                      <span className="applications-pill is-new">New</span>
                    )}
                  </Checkbox>
                )}
                {reqCaps.http?.domains.map((domain) => {
                  const granted = (staged.grants.http?.domains ?? []).includes(
                    domain,
                  );
                  const isNew =
                    isUpgrade && (diff?.newHTTPDomains ?? []).includes(domain);
                  return (
                    <Checkbox
                      key={domain}
                      checked={granted}
                      onChange={(event) =>
                        toggleDomain(domain, event.currentTarget.checked)
                      }
                    >
                      HTTPS proxy access to <code>{domain}</code>
                      {isNew && (
                        <span className="applications-pill is-new">New</span>
                      )}
                    </Checkbox>
                  );
                })}
              </div>
            )}
          </div>

          <p className="applications-meta">
            {isUpgrade
              ? 'Replacing the bundle keeps saved KV and blob data and reloads open windows.'
              : 'The app runs in an opaque sandboxed runtime and will be enabled after installation.'}
          </p>

          {reviewStale && (
            <p role="alert">
              This application changed since the bundle was inspected. Review
              again before installing.
            </p>
          )}

          <div className="applications-actions">
            <Button disabled={busy} onClick={onCancelReview}>
              Cancel
            </Button>
            {reviewStale ? (
              <Button
                disabled={disabled}
                onClick={() => onStageZip(staged.zipBytes)}
              >
                Review again
              </Button>
            ) : (
              <Button primary disabled={disabled} onClick={onInstall}>
                {isUpgrade ? 'Replace bundle' : 'Install'}
              </Button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
