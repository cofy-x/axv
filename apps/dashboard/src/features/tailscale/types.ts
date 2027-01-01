export type RemoteState =
  | 'disabled'
  | 'starting'
  | 'needs-login'
  | 'needs-https'
  | 'ready'
  | 'error'
  | 'stopped';

export type RemoteAction = 'enable' | 'disable' | 'retry';
export type HTTPSPhase = 'settings' | 'provisioning';

export interface RemoteInfo {
  enabled: boolean;
  supported: boolean;
  state: RemoteState;
  url?: string;
  message?: string;
}

export interface LocalRemoteStatus {
  instanceId: string;
  enabled: boolean;
  supported: boolean;
  state: RemoteState;
  httpsPhase?: HTTPSPhase;
  hostname?: string;
  authUrl?: string;
  url?: string;
  error?: string;
  ownerUserId?: string;
}

export interface LocalRemoteSnapshot {
  status?: LocalRemoteStatus;
  authUrl?: string;
  authError?: string;
  localError?: string;
  loading: boolean;
  error?: string;
}

export interface ConnectionInfo {
  local: boolean;
  remote: RemoteInfo;
}

export interface ConnectionSnapshot {
  info?: ConnectionInfo;
  loading: boolean;
  error?: string;
  updatedAt?: number;
}
