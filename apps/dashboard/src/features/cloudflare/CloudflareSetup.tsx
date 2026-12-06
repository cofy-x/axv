import { useRef, useState } from 'react';
import { Button, ButtonGroup, IconButton } from '@cofy-x/axv-nextstep';
import type { DesktopAPI } from '@cofy-x/axv-nextstep';
import { CloudflareAccountWizard } from './CloudflareAccountWizard';
import { CloudflareDesktopSetupCard } from './CloudflareDesktopSetupCard';
import { CloudflareTokenRotation } from './CloudflareTokenRotation';
import { SetupGuide } from './SetupGuide';
import { useCloudflareSetupActions } from './useCloudflareSetupActions';

export function CloudflareSetup({
  active,
  present,
  allowed,
  desktop,
  enabled,
  onSaved,
  onDirtyChange,
  section,
  onSectionChange,
}: {
  active: boolean;
  present: boolean;
  allowed: boolean;
  desktop: DesktopAPI;
  enabled: boolean;
  onSaved: () => void;
  onDirtyChange: (dirty: boolean) => void;
  section?: 'desktop' | 'account';
  onSectionChange: (section: 'desktop' | 'account') => void;
}) {
  const [guide, setGuide] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const {
    resource,
    baseline,
    draft,
    wizard,
    setWizard,
    result,
    setResult,
    choices,
    busy,
    error,
    setError,
    message,
    rotating,
    setRotating,
    replacementToken,
    setReplacementToken,
    wizardHeading,
    selectedSection,
    configDirty,
    edit,
    validate,
    save,
    reload,
    rotateToken,
  } = useCloudflareSetupActions({
    active,
    present,
    allowed,
    desktop,
    enabled,
    onSaved,
    onDirtyChange,
    section,
  });

  if (!allowed)
    return (
      <div className="cloudflare-card">
        <p className="cloudflare-empty-line">
          Configure Cloudflare on the computer running AXV. Publishing and
          traffic remain available to authorized remote owners.
        </p>
      </div>
    );
  if (!draft || !baseline)
    return (
      <div className="cloudflare-card">
        <p className="cloudflare-empty-line">
          {resource.loading
            ? 'Loading saved settings…'
            : 'Settings are unavailable.'}
        </p>
        {resource.error && (
          <p className="app-error" role="alert">
            {resource.error}
          </p>
        )}
        <div className="cloudflare-actions">
          <Button
            disabled={!active || resource.loading}
            onClick={resource.refresh}
          >
            Retry settings
          </Button>
        </div>
      </div>
    );

  const disabled = !active || busy;
  const wizardOpen = selectedSection === 'account' && wizard !== undefined;
  const saveBlocked = configDirty && enabled;
  const changedElsewhere =
    resource.value && resource.value.revision !== baseline.revision;

  return (
    <div className={`cloudflare-setup ${wizardOpen ? 'is-wizard-open' : ''}`}>
      <div className="cloudflare-setup-toolbar">
        <ButtonGroup label="Setup area" className="cloudflare-setup-areas">
          <Button
            aria-pressed={selectedSection === 'desktop'}
            disabled={disabled}
            onClick={() => onSectionChange('desktop')}
          >
            Desktop access
          </Button>
          <Button
            aria-pressed={selectedSection === 'account'}
            disabled={disabled}
            onClick={() => onSectionChange('account')}
          >
            App publishing
          </Button>
        </ButtonGroup>
        <IconButton
          icon="refresh"
          label="Reload saved settings"
          disabled={disabled}
          onClick={() => void reload()}
        />
      </div>
      {(resource.error || error) && (
        <p className="app-error" role="alert">
          {error || resource.error}
        </p>
      )}
      {changedElsewhere && (
        <p className="cloudflare-notice" role="status">
          Saved settings changed elsewhere. Your draft is kept. Reload saved
          settings to replace it explicitly.
        </p>
      )}
      {message && (
        <p className="cloudflare-status-banner" role="status">
          {message}
        </p>
      )}
      <CloudflareDesktopSetupCard
        visible={selectedSection === 'desktop'}
        active={active}
        disabled={disabled}
        draft={draft}
        onEdit={edit}
        onValidate={() => void validate('access')}
      />
      <fieldset
        className="cloudflare-card"
        hidden={selectedSection !== 'account'}
        inert={selectedSection !== 'account' || !active}
      >
        <legend>
          App publishing <span className="fine-print">Optional</span>
        </legend>
        <div
          hidden={wizard !== undefined}
          inert={!active || wizard !== undefined}
        >
          <p>Connect Cloudflare to publish VM services.</p>
          <dl className="info-list">
            <dt>API token</dt>
            <dd>
              {baseline.account.hasToken
                ? 'Saved on this computer'
                : 'Not saved'}
            </dd>
            <dt>Base domain</dt>
            <dd>{draft.account.domain || 'Not configured'}</dd>
          </dl>
          <div className="cloudflare-actions">
            <Button
              primary={!baseline.account.configured}
              disabled={disabled}
              onClick={() => {
                if (!baseline.account.hasToken && draft.tokenAction === 'keep')
                  edit({ ...draft, tokenAction: 'replace' });
                setWizard(0);
                setResult(undefined);
                setError('');
              }}
            >
              {baseline.account.configured
                ? 'Change connection'
                : 'Connect account'}
            </Button>
            {baseline.account.hasToken && !rotating && (
              <Button disabled={disabled} onClick={() => setRotating(true)}>
                Rotate token
              </Button>
            )}
          </div>
          {baseline.account.hasToken && rotating && (
            <CloudflareTokenRotation
              disabled={disabled}
              rotating={rotating}
              replacementToken={replacementToken}
              onStart={() => setRotating(true)}
              onChangeToken={setReplacementToken}
              onRotate={() => void rotateToken()}
              onCancel={() => {
                setRotating(false);
                setReplacementToken('');
              }}
            />
          )}
        </div>
        {wizard !== undefined && (
          <CloudflareAccountWizard
            wizard={wizard}
            wizardHeading={wizardHeading}
            baseline={baseline}
            draft={draft}
            choices={choices}
            disabled={disabled}
            busy={busy}
            configDirty={configDirty}
            enabled={enabled}
            saveBlocked={saveBlocked}
            onEdit={edit}
            onBack={() => {
              setWizard(wizard - 1);
              setResult(undefined);
            }}
            onValidate={(step) => void validate(step, true)}
            onSave={() => void save()}
            onClose={() => {
              setWizard(undefined);
              setResult(undefined);
            }}
          />
        )}
      </fieldset>
      {result && (
        <div className="cloudflare-status-banner" role="status">
          <p>{result.message}</p>
          {result.warnings?.map((warning) => (
            <p className="cloudflare-notice" key={warning}>
              {warning}
            </p>
          ))}
        </div>
      )}
      {!wizardOpen && (
        <>
          {saveBlocked && (
            <p
              id="cloudflare-settings-save-blocker"
              className="cloudflare-notice"
            >
              Disable desktop access in Overview to save these settings.
            </p>
          )}
          <div className="cloudflare-actions">
            <Button
              primary
              disabled={disabled || !configDirty || enabled}
              aria-describedby={
                saveBlocked ? 'cloudflare-settings-save-blocker' : undefined
              }
              onClick={() => void save()}
            >
              Save settings
            </Button>
            {configDirty && (
              <span className="fine-print">Unsaved settings</span>
            )}
          </div>
        </>
      )}
      <details
        className="cloudflare-disclosure"
        open={guide}
        hidden={wizardOpen}
        inert={wizardOpen || !active}
        onToggle={(event) => setGuide(event.currentTarget.open)}
      >
        <summary>Manual setup guide</summary>
        {guide && active && (
          <div className="cloudflare-disclosure-body">
            <SetupGuide
              headingRef={heading}
              interactive={active}
              onClose={() => setGuide(false)}
            />
          </div>
        )}
      </details>
    </div>
  );
}
