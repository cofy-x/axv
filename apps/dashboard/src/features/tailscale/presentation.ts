import type { ConnectionSnapshot, RemoteAction, RemoteState } from './types';

export type ConnectionTone = 'off' | 'ready' | 'pending' | 'error' | 'unknown';
export type StepStatus = 'done' | 'active' | 'pending';

export interface ConnectionStep {
  id: string;
  label: string;
  status: StepStatus;
}

const remoteLabels: Record<RemoteState, string> = {
  disabled: 'Off',
  starting: 'Starting',
  'needs-login': 'Sign in',
  'needs-https': 'HTTPS required',
  ready: 'Ready',
  error: 'Needs attention',
  stopped: 'Stopped',
};

const changingLabels: Record<RemoteAction, string> = {
  enable: 'Enabling…',
  disable: 'Disabling…',
  retry: 'Retrying…',
};

export function connectionSteps(
  enabled: boolean,
  state: RemoteState,
): ConnectionStep[] {
  const enableStatus: StepStatus = enabled ? 'done' : 'active';
  const signedIn = enabled && (state === 'needs-https' || state === 'ready');
  const signInStatus: StepStatus = signedIn
    ? 'done'
    : enabled && state === 'needs-login'
      ? 'active'
      : 'pending';
  const httpsStatus: StepStatus =
    state === 'ready' ? 'done' : state === 'needs-https' ? 'active' : 'pending';
  return [
    { id: 'enable', label: 'Enable', status: enableStatus },
    { id: 'signin', label: 'Sign in', status: signInStatus },
    { id: 'https', label: 'HTTPS', status: httpsStatus },
  ];
}

export function connectionPresentation(
  snapshot: ConnectionSnapshot,
  changing?: RemoteAction,
) {
  if (changing) {
    return {
      remote: changingLabels[changing],
      remoteTone: 'pending' as ConnectionTone,
    };
  }
  const { info, error } = snapshot;
  const remote = error
    ? 'Unknown'
    : info
      ? (remoteLabels[info.remote.state] ?? 'Unknown')
      : 'Checking…';
  const remoteTone: ConnectionTone = error
    ? 'unknown'
    : info?.remote.state === 'ready'
      ? info.remote.message
        ? 'pending'
        : 'ready'
      : info?.remote.state === 'error'
        ? 'error'
        : info?.remote.state === 'disabled' || info?.remote.state === 'stopped'
          ? 'off'
          : 'pending';
  return { remote, remoteTone };
}
