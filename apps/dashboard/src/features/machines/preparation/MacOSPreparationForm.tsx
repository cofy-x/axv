import { Button, Field, Select } from '@cofy-x/axv-nextstep';
import type { GuestRelease } from '../../../shared/domains/machines/api';
import type { PreparationDraft } from './preparation-form';

interface MacOSPreparationFormProps {
  platform: 'darwin' | 'linux';
  configured: boolean;
  officialImageAvailable: boolean;
  draft: PreparationDraft;
  guestVersions: {
    versions: GuestRelease[];
    error?: string;
  };
  busy: boolean;
  reviewing: boolean;
  failed: boolean;
  cancelled: boolean;
  draftError: string;
  hasConnectionError: boolean;
  onChange: <Key extends keyof PreparationDraft>(
    key: Key,
    value: PreparationDraft[Key],
  ) => void;
  onReview: () => void;
}

export function MacOSPreparationForm({
  platform,
  configured,
  officialImageAvailable,
  draft,
  guestVersions,
  busy,
  reviewing,
  failed,
  cancelled,
  draftError,
  hasConnectionError,
  onChange,
  onReview,
}: MacOSPreparationFormProps) {
  return (
    <form
      className="machines-form"
      onSubmit={(event) => {
        event.preventDefault();
        onReview();
      }}
    >
      {configured ? (
        <p className="machines-form-help">
          The existing configuration and storage will be preserved.
        </p>
      ) : (
        <ol className="machines-preparation-stages" aria-label="Setup steps">
          <li aria-current="step">1. Settings</li>
          <li>2. Review</li>
          <li>3. Prepare</li>
        </ol>
      )}
      {!configured && platform === 'darwin' && (
        <fieldset disabled={busy || reviewing}>
          <legend>Storage and resource limits</legend>
          <Select
            label="Image source"
            value={draft.imageSource}
            onChange={(event) =>
              onChange(
                'imageSource',
                event.target.value as PreparationDraft['imageSource'],
              )
            }
          >
            <option value="official">
              {officialImageAvailable
                ? 'Official AXV image (recommended; browser terminal)'
                : 'Official AXV image'}
            </option>
            <option value="bundle">Advanced: local custom bundle</option>
            <option value="ubuntu-base">
              {officialImageAvailable
                ? 'Ubuntu base (basic VM; no browser terminal)'
                : 'Ubuntu base (default; basic VM)'}
            </option>
          </Select>
          {draft.imageSource === 'official' && (
            <>
              <Select
                label="Guest version"
                value={draft.guestVersion}
                onChange={(event) =>
                  onChange('guestVersion', event.target.value)
                }
              >
                <option value="latest">Latest compatible</option>
                {draft.guestVersion !== 'latest' &&
                  !guestVersions.versions.some(
                    ({ version }) => version === draft.guestVersion,
                  ) && (
                    <option value={draft.guestVersion}>
                      {draft.guestVersion}
                    </option>
                  )}
                {guestVersions.versions.map(({ version }) => (
                  <option key={version} value={version}>
                    {version}
                  </option>
                ))}
              </Select>
              {guestVersions.error && (
                <p role="status" className="machines-warning">
                  {guestVersions.error.charAt(0).toUpperCase() +
                    guestVersions.error.slice(1) +
                    (/[.!?]$/.test(guestVersions.error) ? '' : '.')}
                </p>
              )}
            </>
          )}
          {draft.imageSource === 'bundle' && (
            <Field
              label="Custom bundle manifest"
              value={draft.imageBundle}
              required
              spellCheck={false}
              onChange={(event) => onChange('imageBundle', event.target.value)}
            />
          )}
          <p className="machines-form-help">
            {officialImageAvailable
              ? 'The recommended official AXV image includes the preinstalled Guest service for browser terminals, SSH, and project tools. Ubuntu base provides basic VM lifecycle only.'
              : 'Official AXV image publication is pending for this architecture. The default Ubuntu base provides basic VM management without guest enhancements.'}
          </p>
          <div className="machines-path-fields">
            <Field
              label="VM storage directory"
              value={draft.storageRoot}
              required
              spellCheck={false}
              onChange={(event) => onChange('storageRoot', event.target.value)}
            />
            <Field
              label="Lima state directory"
              value={draft.limaHome}
              required
              spellCheck={false}
              onChange={(event) => onChange('limaHome', event.target.value)}
            />
          </div>
          <p className="machines-form-help">Use absolute paths on this host.</p>
          <div className="machines-resource-fields">
            <Field
              label="CPU budget"
              type="number"
              min={1}
              max={4096}
              value={draft.cpus}
              required
              onChange={(event) => onChange('cpus', event.target.value)}
            />
            <Field
              label="Memory budget (MiB)"
              type="number"
              min={256}
              value={draft.memoryMiB}
              required
              onChange={(event) => onChange('memoryMiB', event.target.value)}
            />
            <Field
              label="Disk budget (GiB)"
              type="number"
              min={1}
              value={draft.diskGiB}
              required
              onChange={(event) => onChange('diskGiB', event.target.value)}
            />
            <Field
              label="VM limit"
              type="number"
              min={1}
              max={100}
              value={draft.machines}
              required
              onChange={(event) => onChange('machines', event.target.value)}
            />
          </div>
          <p className="machines-form-help">
            Allocation limits; leave capacity for the host and image copies.
          </p>
        </fieldset>
      )}
      {draftError && <p className="machines-warning">{draftError}</p>}
      {failed && (
        <p className="machines-form-help">
          Previous preparation is kept. Review creates a new plan for the
          current environment.
        </p>
      )}
      {cancelled && (
        <p className="machines-form-help">
          Preparation cancelled. Verified files are kept for the next plan.
        </p>
      )}
      <div className="machines-form-actions">
        <Button
          type="submit"
          primary={!configured}
          disabled={busy || reviewing || !!draftError || hasConnectionError}
        >
          {reviewing ? 'Checking plan…' : 'Review'}
        </Button>
      </div>
    </form>
  );
}
