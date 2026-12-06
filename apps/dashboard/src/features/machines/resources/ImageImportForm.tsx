import type { MutableRefObject } from 'react';
import { Button, Field, Select } from '@cofy-x/axv-nextstep';

export function ImageImportForm({
  arch,
  mode,
  locked,
  busy,
  uploading,
  hasError,
  available,
  name,
  url,
  sha256,
  selectedVersion,
  availableVersions,
  validation,
  upload,
  onModeChange,
  onGuestVersionChange,
  onNameChange,
  onURLChange,
  onFileChange,
  onSHA256Change,
  onSubmit,
  onCancel,
}: {
  arch: string;
  mode: 'guest' | 'url' | 'file';
  locked: boolean;
  busy: boolean;
  uploading: boolean;
  hasError: boolean;
  available: boolean;
  name: string;
  url: string;
  sha256: string;
  selectedVersion: string;
  availableVersions: string[];
  validation: string;
  upload: MutableRefObject<AbortController | null>;
  onModeChange: (mode: 'guest' | 'url' | 'file') => void;
  onGuestVersionChange: (version: string) => void;
  onNameChange: (name: string) => void;
  onURLChange: (url: string) => void;
  onFileChange: (file: File | null) => void;
  onSHA256Change: (sha256: string) => void;
  onSubmit: () => void;
  onCancel: () => void;
}) {
  return (
    <form
      className="app-pad machines-form machines-volume-editor"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      <fieldset disabled={locked}>
        <legend>New image version · {arch}</legend>
        <Select
          label="Source"
          value={mode}
          onChange={(event) => onModeChange(event.target.value as typeof mode)}
        >
          <option value="guest">Official AXV Guest</option>
          <option value="url">HTTPS download</option>
          <option value="file">Local image file</option>
        </Select>
        {mode === 'guest' ? (
          <Select
            label="Guest version"
            value={selectedVersion}
            onChange={(event) => onGuestVersionChange(event.target.value)}
          >
            {!selectedVersion && (
              <option value="">No versions available</option>
            )}
            {selectedVersion &&
              !availableVersions.includes(selectedVersion) && (
                <option value={selectedVersion}>
                  {selectedVersion} (unavailable)
                </option>
              )}
            {availableVersions.map((version) => (
              <option key={version} value={version}>
                {version}
              </option>
            ))}
          </Select>
        ) : (
          <>
            <Field
              label="Image name"
              value={name}
              maxLength={80}
              required
              onChange={(event) => onNameChange(event.target.value)}
            />
            {mode === 'url' ? (
              <Field
                label="Image URL"
                type="url"
                value={url}
                required
                onChange={(event) => onURLChange(event.target.value)}
              />
            ) : (
              <Field
                label="Linux cloud image"
                type="file"
                accept=".img,.qcow2,.raw"
                required
                onChange={(event) =>
                  onFileChange(event.target.files?.[0] || null)
                }
              />
            )}
            <Field
              label="Expected SHA-256"
              value={sha256}
              minLength={64}
              maxLength={64}
              pattern="[a-fA-F0-9]{64}"
              required
              onChange={(event) => onSHA256Change(event.target.value.trim())}
            />
            <p className="machines-form-help">
              Use a native {arch} Linux cloud image with cloud-init, systemd and
              apt. Files are limited to 8 GiB. Compare the checksum with the
              publisher’s value. Existing VMs keep their current image version.
            </p>
          </>
        )}
        {validation && <p className="machines-warning">{validation}</p>}
        <div className="machines-form-actions">
          <Button
            type="submit"
            disabled={!!validation || hasError || !available}
          >
            {mode === 'file' ? 'Upload and Verify' : 'Download and Verify'}
          </Button>
          <Button onClick={onCancel}>Cancel</Button>
        </div>
      </fieldset>
      {busy && (
        <p role="status">
          {uploading ? 'Uploading image…' : 'Submitting request…'}{' '}
          {uploading && (
            <Button onClick={() => upload.current?.abort()}>
              Cancel Upload
            </Button>
          )}
        </p>
      )}
    </form>
  );
}
