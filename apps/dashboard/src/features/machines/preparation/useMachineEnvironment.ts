import { useEffect, useRef, useState } from 'react';
import type { DesktopAPI } from '@cofy-x/axv-nextstep';
import { useGuestVersions } from './useGuestVersions';
import { machinesApi } from '../../../shared/domains/machines/api';
import { computeStore } from '../../../shared/domains/machines/compute-store';
import { preparationStore } from './preparation-store';
import type { PreparationPlan } from '../../../shared/domains/machines/api';
import {
  defaultFirecrackerSocket,
  preparationDraft,
  preparationDraftError,
  preparationRequest,
} from './preparation-form';
import type { PreparationDraft } from './preparation-form';
import { preparationRunning } from './preparation-store';
import { operationError } from '../../../shared/domains/machines/operation-requests';
import { humanize } from '../../../shared/domains/machines/presentation';
import type { useCompute } from '../useCompute';
import { openMachineDiagnostics } from './MachineDiagnostics';
import { getHostServiceGuidance } from './HostServiceGuidance';

const serviceStatusLabel = {
  missing: 'Firecracker service not found',
  permission_denied: 'Firecracker access denied',
  unavailable: 'Firecracker service unavailable',
  ready: 'Firecracker service detected',
};

export function useMachineEnvironment({
  data,
  desktop,
}: {
  data: ReturnType<typeof useCompute>;
  desktop: DesktopAPI;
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
  const [disconnecting, setDisconnecting] = useState(false);
  const [disconnectError, setDisconnectError] = useState('');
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
  const canDisconnect =
    check?.configured === true &&
    !!check?.instanceId &&
    environment?.configurationSource !== 'environment' &&
    runtime?.mode === 'external' &&
    !runtime.readOnly &&
    !!runtime.hostId &&
    runtime.generation > 0;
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

  useEffect(() => {
    setDisconnectError('');
  }, [runtime?.hostId, runtime?.generation]);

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

  async function disconnect() {
    if (
      !canDisconnect ||
      busy ||
      reviewing ||
      disconnecting ||
      !runtime?.hostId ||
      !check?.instanceId
    )
      return;
    const { hostId, generation } = runtime;
    const answer = await desktop.dialog({
      title: 'Disconnect VM host from this desktop?',
      message:
        'This stops this AXV desktop from sending VM commands and detaches guest terminals. The VM service, running VMs and volumes remain in place.',
      buttons: [
        { label: 'Cancel', value: 'cancel', default: true, cancel: true },
        { label: 'Disconnect', value: 'disconnect' },
      ],
    });
    if (answer?.button !== 'disconnect') return;
    const latest = computeStore.getSnapshot().environment?.runtime;
    if (latest?.hostId !== hostId || latest.generation !== generation) {
      setDisconnectError(
        'The VM host connection changed. Refresh and try again.',
      );
      return;
    }
    setDisconnecting(true);
    setDisconnectError('');
    try {
      await machinesApi.disconnectHost(hostId, generation, check.instanceId);
      setStage('settings');
      setPlan(undefined);
      setError('');
      setConnectionEdits(undefined);
      setReviewedJob(jobVersion);
      computeStore.clearConnection();
      preparationStore.clearConnection();
    } catch (failure) {
      setDisconnectError(operationError(failure));
      data.refresh();
    } finally {
      setDisconnecting(false);
    }
  }

  return {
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
    eyebrow:
      platform === 'darwin'
        ? 'macOS'
        : platform === 'linux'
          ? 'Linux'
          : humanize(platform || 'Local host'),
  };
}
