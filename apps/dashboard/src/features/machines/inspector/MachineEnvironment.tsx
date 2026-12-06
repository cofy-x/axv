import { useEffect, useRef, useState } from 'react';
import { useGuestVersions } from '../useGuestVersions';
import { Button } from '@cofy-x/axv-nextstep';
import type { DesktopAPI } from '@cofy-x/axv-nextstep';
import type { PreparationPlan } from '../../../shared/domains/machines/api';
import {
  defaultFirecrackerSocket,
  preparationDraft,
  preparationDraftError,
  preparationRequest,
} from '../preparation/preparation-form';
import type { PreparationDraft } from '../preparation/preparation-form';
import { preparationRunning } from '../preparation/preparation-store';
import { operationError } from '../../../shared/domains/machines/operation-requests';
import { humanize } from '../../../shared/domains/machines/presentation';
import type { useCompute } from '../useCompute';
import { openMachineDiagnostics } from './MachineDiagnostics';
import { EnvironmentChecks, HostOverview } from '../HostOverview';
import { PreparationProgress } from '../preparation/PreparationProgress';
import { PreparationReview } from '../preparation/PreparationReview';
import { LinuxPreparationForm } from '../preparation/LinuxPreparationForm';
import { MacOSPreparationForm } from '../preparation/MacOSPreparationForm';
import {
  getHostServiceGuidance,
  HostServiceGuidance,
  hostUpgradeCommand,
} from '../HostServiceGuidance';

const serviceStatusLabel = {
  missing: 'Firecracker service not found',
  permission_denied: 'Firecracker access denied',
  unavailable: 'Firecracker service unavailable',
  ready: 'Firecracker service detected',
};

export function MachineEnvironment({
  data,
  desktop,
  onShowMachines,
}: {
  data: ReturnType<typeof useCompute>;
  desktop: DesktopAPI;
  onShowMachines: () => void;
}) {
  const { environment, info, preparation, prepare } = data;
  const { check, job } = preparation;
  const [draft, setDraft] = useState<PreparationDraft>(() =>
    preparationDraft({}),
  );
  const draftSource = useRef('');
  const [connectionSelected, setConnectionSelected] = useState(false);
  const [connectionEdits, setConnectionEdits] = useState<PreparationDraft>();
  const [plan, setPlan] = useState<PreparationPlan>();
  const [reviewing, setReviewing] = useState(false);
  const [error, setError] = useState('');
  const [reviewedJob, setReviewedJob] = useState('');
  const [stage, setStage] = useState<'settings' | 'review' | 'progress'>(
    'settings',
  );
  const reviewRequest = useRef<AbortController | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const platform = check?.platform || environment?.platform;
  const runtime = environment?.runtime;
  const launcherConnection =
    check?.configurationSource === 'environment' ||
    environment?.configurationSource === 'environment' ||
    (runtime?.mode === 'external' && runtime.readOnly);
  const launcherReady =
    launcherConnection && runtime?.state === 'ready' && !data.error;
  const configured =
    launcherConnection ||
    (check?.configured ?? environment?.configured ?? info?.configured ?? false);
  const guestVersions = useGuestVersions(
    !!check &&
      platform === 'darwin' &&
      !configured &&
      draft.imageSource === 'official',
  );
  const linux = platform === 'linux';
  const linuxSetup = linux && !configured;
  const service = check?.localService;
  const useDetectedSocket = linuxSetup && !connectionSelected;
  const connectionDraft: PreparationDraft = useDetectedSocket
    ? {
        ...draft,
        connection: 'socket',
        socket: service?.socket || check?.defaults.socket || draft.socket,
      }
    : draft;
  const socketConnection = connectionDraft.connection === 'socket';
  const connectionPath = socketConnection
    ? connectionDraft.socket
    : connectionDraft.hostConfig;
  const connectionInput = connectionEdits ?? connectionDraft;
  const serviceCheck =
    socketConnection && service?.socket === connectionDraft.socket
      ? service
      : undefined;
  const running = preparationRunning(job);
  const failed = job?.status === 'failed' || job?.status === 'interrupted';
  const busy = !!preparation.mutation || !!preparation.pending || running;
  const ready =
    configured &&
    !data.error &&
    environment?.runtime?.state !== 'failed' &&
    environment?.runtime?.state !== 'starting' &&
    !!info?.providers?.some((provider) => provider.available);
  const jobVersion = job ? `${job.id}:${job.revision}` : '';
  const showJob =
    !!job &&
    (running || (failed && reviewedJob !== jobVersion) || stage === 'progress');
  const showReview = !!plan && stage === 'review' && !showJob;
  const showHostOverview = launcherConnection
    ? launcherReady
    : !!check && ready && !showJob && !showReview;
  const draftError = preparationDraftError(
    connectionInput,
    platform || '',
    configured,
  );
  const expired = !!plan && Date.parse(plan.expiresAt) <= Date.now();
  const connectionPlan = showReview ? plan : undefined;
  const canConnect = !connectionEdits && !!connectionPlan?.canStart && !expired;
  const directConnect =
    linuxSetup &&
    !connectionEdits &&
    !check?.lockedReason &&
    socketConnection &&
    connectionPath === defaultFirecrackerSocket &&
    serviceCheck?.status === 'ready';
  const connectionFailures =
    connectionPlan?.checks.filter((check) => check.status === 'blocked') ?? [];
  const serviceFailure = connectionFailures.find(
    (check) => check.id === 'local_service',
  );
  const detectedAfterMissingCheck =
    serviceFailure?.code === 'missing' && serviceCheck?.status === 'ready';
  const hostGuidance =
    check &&
    linuxSetup &&
    !showJob &&
    !connectionEdits &&
    !directConnect &&
    !preparation.connectionError &&
    !detectedAfterMissingCheck &&
    socketConnection &&
    connectionPath === defaultFirecrackerSocket &&
    (connectionPlan
      ? serviceFailure?.code === 'missing'
      : serviceCheck?.status === 'missing' || !!serviceCheck?.systemdState)
      ? getHostServiceGuidance(
          serviceCheck?.systemdState,
          check.arch,
          data.error ? undefined : environment?.executablePath,
        )
      : undefined;
  const remainingFailures =
    hostGuidance || detectedAfterMissingCheck
      ? connectionFailures.filter((check) => check !== serviceFailure)
      : connectionFailures;
  const simpleConnect =
    directConnect &&
    !canConnect &&
    !remainingFailures.length &&
    !preparation.connectionError;
  const readyToConnect = simpleConnect && !showJob;
  const connectsService = linux || environment?.runtime?.mode === 'external';
  const startLabel = connectsService
    ? 'Connect'
    : configured
      ? 'Start Service'
      : 'Prepare';
  const title = launcherConnection
    ? launcherReady
      ? 'VM service connected'
      : !data.error && (!runtime || runtime.state === 'starting')
        ? 'Connecting VM service'
        : 'VM service needs attention'
    : !check
      ? preparation.loading
        ? 'Checking VM availability'
        : 'VM environment unavailable'
      : running
        ? linux
          ? 'Connecting VM service'
          : 'Preparing virtual machines'
        : failed && showJob
          ? linux
            ? 'VM service connection failed'
            : job.status === 'interrupted'
              ? 'Preparation interrupted'
              : 'Preparation failed'
          : job?.status === 'cancelled' && showJob
            ? linux
              ? 'Connection cancelled'
              : 'Preparation cancelled'
            : ready
              ? 'VM service connected'
              : environment?.runtime?.state === 'starting'
                ? 'Starting VM service'
                : configured
                  ? 'VM service needs attention'
                  : linuxSetup
                    ? simpleConnect
                      ? serviceStatusLabel.ready
                      : 'Connect VM service'
                    : showReview
                      ? 'Review VM preparation'
                      : 'Enable virtual machines';

  useEffect(() => {
    if (!check) return;
    const source = check.platform;
    if (draftSource.current === source) return;
    draftSource.current = source;
    setDraft(preparationDraft(check.defaults));
    setConnectionSelected(false);
    setConnectionEdits(undefined);
    setPlan(undefined);
    setStage('settings');
  }, [check]);

  useEffect(() => {
    if (running || (plan && job?.planId === plan.id)) setStage('progress');
  }, [running, job?.planId, plan]);

  useEffect(() => () => reviewRequest.current?.abort(), []);

  function change<Key extends keyof PreparationDraft>(
    key: Key,
    value: PreparationDraft[Key],
  ) {
    setDraft((current) => ({ ...current, [key]: value }));
    setPlan(undefined);
    setError('');
  }

  async function review(connectAfterCheck = false) {
    if (!check || draftError || busy || preparation.connectionError) return;
    reviewRequest.current?.abort();
    const controller = new AbortController();
    reviewRequest.current = controller;
    setReviewing(true);
    setError('');
    if (connectionEdits || useDetectedSocket) {
      setDraft(connectionInput);
      setConnectionSelected(true);
    }
    if (connectionEdits) {
      setConnectionEdits(undefined);
      setPlan(undefined);
      setStage('settings');
    }
    try {
      const result = await prepare.review(
        preparationRequest(
          connectionInput,
          check.platform,
          configured,
          check.defaults,
        ),
        controller.signal,
      );
      if (controller.signal.aborted) return;
      setPlan(result);
      setStage('review');
      if (connectAfterCheck && result.canStart) {
        const latest = prepare.getSnapshot();
        if (latest.check?.instanceId !== check.instanceId) {
          setPlan(undefined);
          setStage('settings');
          setError(
            'The desktop changed during connection. Check the VM service again.',
          );
          return;
        }
        if (!latest.check.configured && !latest.connectionError)
          await start(result);
      } else {
        heading.current?.focus();
      }
    } catch (failure) {
      if (!controller.signal.aborted) setError(operationError(failure));
    } finally {
      if (reviewRequest.current === controller) {
        reviewRequest.current = null;
        setReviewing(false);
      }
    }
  }

  async function start(selectedPlan = plan) {
    const latest = prepare.getSnapshot();
    if (
      !selectedPlan?.canStart ||
      Date.parse(selectedPlan.expiresAt) <= Date.now() ||
      latest.mutation ||
      latest.pending ||
      preparationRunning(latest.job) ||
      (selectedPlan === plan && reviewing)
    )
      return;
    await prepare.start(selectedPlan);
    if (prepare.getSnapshot().job?.planId === selectedPlan.id)
      setStage('progress');
  }

  function showDiagnostics() {
    const defaults = check?.defaults;
    const connection = launcherConnection
      ? undefined
      : linuxSetup
        ? {
            label: socketConnection ? 'Socket' : 'Host configuration',
            value: connectionPath,
          }
        : defaults?.socket
          ? { label: 'Socket', value: defaults.socket }
          : defaults?.hostConfig
            ? { label: 'Host configuration', value: defaults.hostConfig }
            : undefined;
    const failedCheck = connectionFailures[0];
    const checked = connectionPlan?.canStart && !expired;
    const status =
      linuxSetup && !showJob && !simpleConnect
        ? checked
          ? 'Connection verified'
          : failedCheck?.label ||
            (serviceCheck && serviceStatusLabel[serviceCheck.status]) ||
            title
        : title;
    const detail =
      linuxSetup && !showJob && !checked
        ? failedCheck?.detail || serviceCheck?.detail
        : undefined;
    void openMachineDiagnostics(desktop, data, { status, detail, connection });
  }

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
              {platform === 'darwin'
                ? 'macOS'
                : platform === 'linux'
                  ? 'Linux'
                  : humanize(platform || 'Local host')}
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
      {environment?.hostService?.versionDrift && (
        <HostServiceGuidance
          instruction={`The installed Linux VM service runs AXV ${environment.hostService.installedVersion || 'an older build'} while this desktop runs ${environment.hostService.currentVersion || 'a newer build'}. Upgrade the service to stay in sync (running VMs are preserved).`}
          command={hostUpgradeCommand(environment.executablePath)}
          desktop={desktop}
        />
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
    </section>
  );
}
