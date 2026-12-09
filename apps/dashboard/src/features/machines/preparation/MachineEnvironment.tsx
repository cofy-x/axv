import { Button } from '@cofy-x/axv-nextstep';
import type { DesktopAPI } from '@cofy-x/axv-nextstep';
import type { useCompute } from '../useCompute';
import { EnvironmentChecks, HostOverview } from './HostOverview';
import { PreparationProgress } from './PreparationProgress';
import { PreparationReview } from './PreparationReview';
import { LinuxPreparationForm } from './LinuxPreparationForm';
import { MacOSPreparationForm } from './MacOSPreparationForm';
import {
  displayServiceVersions,
  HostServiceGuidance,
  hostUpgradeCommand,
} from './HostServiceGuidance';
import { useMachineEnvironment } from './useMachineEnvironment';

export function MachineEnvironment({
  data,
  desktop,
  onShowMachines,
}: {
  data: ReturnType<typeof useCompute>;
  desktop: DesktopAPI;
  onShowMachines: () => void;
}) {
  const env = useMachineEnvironment({ data, desktop });
  const {
    environment,
    info,
    preparation,
    prepare,
    check,
    job,
    draft,
    connectionEdits,
    setConnectionEdits,
    plan,
    setPlan,
    reviewing,
    error,
    setReviewedJob,
    setStage,
    heading,
    platform,
    runtime,
    launcherConnection,
    launcherReady,
    configured,
    guestVersions,
    linux,
    linuxSetup,
    socketConnection,
    connectionPath,
    connectionDraft,
    serviceCheck,
    running,
    failed,
    busy,
    canDisconnect,
    disconnecting,
    disconnectError,
    disconnect,
    ready,
    jobVersion,
    showJob,
    showReview,
    showHostOverview,
    draftError,
    expired,
    connectionPlan,
    canConnect,
    directConnect,
    hostGuidance,
    remainingFailures,
    simpleConnect,
    readyToConnect,
    startLabel,
    title,
    change,
    review,
    start,
    showDiagnostics,
    eyebrow,
  } = env;

  const hostCapacity = (
    <HostOverview
      info={info}
      platform={platform}
      arch={check?.arch}
      runtime={runtime}
      machines={data.machines}
      volumes={data.volumes}
      images={data.images}
    />
  );
  const providerWarnings = info?.providers
    ?.filter(
      (provider) =>
        !provider.available &&
        (!runtime?.error || provider.reason !== runtime.error),
    )
    .map((provider) => (
      <p className="machines-warning" key={provider.provider}>
        {provider.reason || `${provider.provider} is unavailable.`}
      </p>
    ));
  const versions = displayServiceVersions(
    environment?.hostService?.installedVersion,
    environment?.hostService?.currentVersion,
  );
  const upgradeCommand = hostUpgradeCommand(environment?.executablePath);

  return (
    <section
      className="machines-environment"
      aria-label="VM host"
      data-linux-setup={linuxSetup && !showJob}
      data-ready-to-connect={readyToConnect}
    >
      <header
        className="machines-section-heading machines-host-heading"
        data-connected={showHostOverview}
      >
        <div>
          {!launcherConnection && !linuxSetup && !ready && (
            <span className="machines-eyebrow">
              {eyebrow}
              {check?.arch && ` · ${check.arch}`}
            </span>
          )}
          <h2
            ref={heading}
            tabIndex={-1}
            aria-live={linuxSetup ? 'polite' : undefined}
          >
            {hostGuidance?.title ?? title}
          </h2>
        </div>
        {(!check || !linuxSetup || showJob) && (
          <Button onClick={showDiagnostics}>Diagnostics</Button>
        )}
      </header>
      {environment?.loggingError && (
        <p className="machines-error" role="alert">
          Desktop logging needs attention. {environment.loggingError}{' '}
          {environment.logPath && <code>{environment.logPath}</code>} Check the
          profile’s disk space and permissions.
        </p>
      )}
      {canDisconnect && !showJob && !showReview && (
        <div className="machines-host-connection">
          <h3>Desktop connection</h3>
          {check?.defaults.socket && (
            <p>
              <code>{check.defaults.socket}</code>
            </p>
          )}
          <p>
            Disconnecting this desktop leaves the VM service and its VMs
            running.
          </p>
          <Button
            disabled={disconnecting || busy || reviewing}
            onClick={() => void disconnect()}
          >
            {disconnecting ? 'Disconnecting…' : 'Disconnect this desktop'}
          </Button>
        </div>
      )}
      {disconnectError && (
        <p className="machines-error" role="alert">
          {disconnectError}
        </p>
      )}
      {launcherConnection ? (
        <>
          {launcherReady && hostCapacity}
          {runtime?.error && runtime.error !== data.error && (
            <p className="machines-error" role="alert">
              {runtime.error}
            </p>
          )}
          {launcherReady && providerWarnings}
        </>
      ) : !check ? (
        <>
          <p role="status">
            {preparation.loading
              ? 'Checking the VM environment…'
              : 'Environment checks could not be completed.'}
          </p>
          {preparation.connectionError && (
            <>
              <p className="machines-error" role="alert">
                {preparation.connectionError}
              </p>
              <Button disabled={preparation.refreshing} onClick={data.refresh}>
                Check again
              </Button>
            </>
          )}
        </>
      ) : (
        <>
          {preparation.connectionError && (
            <p className="machines-error" role="alert">
              Connection interrupted: {preparation.connectionError}{' '}
              {job && 'The preparation job remains on the AXV machine.'}
            </p>
          )}
          {check.lockedReason && (
            <p className="machines-warning">{check.lockedReason}</p>
          )}
          {(error || preparation.error) && (
            <p className="machines-error" role="alert">
              {error || preparation.error}
            </p>
          )}
          {preparation.pending && (
            <div className="machines-preparation-notice" role="status">
              <p>
                The response to “{preparation.pending.label}” was interrupted.
                Resolve that exact request before submitting another action.
              </p>
              <Button
                disabled={!!preparation.mutation}
                onClick={() => void prepare.resolve()}
              >
                Retry Original Request
              </Button>
            </div>
          )}
          {showJob && job ? (
            <PreparationProgress
              job={job}
              linux={linux}
              running={running}
              failed={failed}
              busy={busy}
              ready={ready}
              configured={configured}
              hasMutation={!!preparation.mutation}
              hasPending={!!preparation.pending}
              hasConnectionError={!!preparation.connectionError}
              onRetry={() => void prepare.retry(job)}
              onCancel={() => void prepare.cancel(job)}
              onSettings={() => {
                setStage('settings');
                setPlan(undefined);
                setReviewedJob(jobVersion);
              }}
              onShowMachines={onShowMachines}
            />
          ) : linuxSetup ? (
            <LinuxPreparationForm
              desktop={desktop}
              busy={busy}
              reviewing={reviewing}
              refreshing={preparation.refreshing}
              hasConnectionError={!!preparation.connectionError}
              simpleConnect={simpleConnect}
              readyToConnect={readyToConnect}
              canConnect={canConnect}
              directConnect={directConnect}
              expired={expired}
              socketConnection={socketConnection}
              connectionPath={connectionPath}
              connectionDraft={connectionDraft}
              connectionEdits={connectionEdits}
              connectionPlan={connectionPlan}
              serviceCheck={serviceCheck}
              hostGuidance={hostGuidance}
              remainingFailures={remainingFailures}
              draftError={draftError}
              onConnectionEditsChange={setConnectionEdits}
              onSubmit={() => {
                if (preparation.connectionError) {
                  data.refresh();
                  return;
                }
                void (canConnect ? start() : review(directConnect));
              }}
              onShowDiagnostics={showDiagnostics}
            />
          ) : showReview && plan ? (
            <PreparationReview
              plan={plan}
              expired={expired}
              busy={busy}
              reviewing={reviewing}
              hasConnectionError={!!preparation.connectionError}
              startLabel={startLabel}
              onStart={() => void start()}
              onRefresh={() => void review()}
              onBack={() => setStage('settings')}
            />
          ) : ready ? (
            <>
              {hostCapacity}
              {providerWarnings}
              <EnvironmentChecks checks={check.checks} />
            </>
          ) : (
            <>
              <EnvironmentChecks checks={check.checks} />
              {environment?.runtime?.error && (
                <p className="machines-error">{environment.runtime.error}</p>
              )}
              {providerWarnings}
              {platform === 'darwin' || platform === 'linux' ? (
                <MacOSPreparationForm
                  platform={platform}
                  configured={configured}
                  officialImageAvailable={!!check.officialImageAvailable}
                  draft={draft}
                  guestVersions={guestVersions}
                  busy={busy}
                  reviewing={reviewing}
                  failed={failed}
                  cancelled={job?.status === 'cancelled'}
                  draftError={draftError}
                  hasConnectionError={!!preparation.connectionError}
                  onChange={change}
                  onReview={() => void review()}
                />
              ) : (
                <p>VM hosting requires macOS or Linux.</p>
              )}
            </>
          )}
        </>
      )}
      {environment?.hostService?.versionDrift && (
        <details className="machines-service-advisory">
          <summary className="ns-disclosure">
            VM service version differs · Upgrade recommended
          </summary>
          <div className="machines-service-advisory-content">
            <dl className="machines-service-versions">
              <div>
                <dt>VM service</dt>
                <dd>{versions.service}</dd>
              </div>
              <div>
                <dt>Desktop</dt>
                <dd>{versions.desktop}</dd>
              </div>
            </dl>
            <HostServiceGuidance
              instruction={
                upgradeCommand
                  ? 'Upgrade the VM service to match this desktop. Running VMs stay in place.'
                  : 'AXV could not identify a usable path to its running executable. Choose Machines → Refresh before upgrading the VM service.'
              }
              command={upgradeCommand}
              desktop={desktop}
              secondary
            />
          </div>
        </details>
      )}
    </section>
  );
}
