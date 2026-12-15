import type { IconName } from '@cofy-x/axv-nextstep';

export interface AppWindowConfig {
  mode: 'single' | 'multi';
  defaultWidth: number;
  defaultHeight: number;
  minWidth: number;
  minHeight: number;
}

export interface AppHTTPGrant {
  domains: string[];
}

export type ServiceTargetType = 'local' | 'vm' | 'url';

export interface AppServiceConfig {
  targetType: ServiceTargetType;
  port?: number;
  path?: string;
  projectId?: string;
  projectName?: string;
  url?: string;
  remoteUrl?: string;
}

export interface UpsertServiceInput {
  id: string;
  title: string;
  description?: string;
  icon?: IconName;
  window?: Partial<AppWindowConfig>;
  service: AppServiceConfig;
  expectedGeneration?: number;
}

export interface ServiceLaunchResult {
  mode: 'embed' | 'remote-fallback' | 'local-only' | 'unavailable';
  embedUrl?: string;
  externalUrl?: string;
  localUrl?: string;
  reachable: boolean;
  note?: string;
  error?: string;
}

export interface AppCapabilities {
  storage?: boolean;
  clipboard?: boolean;
  notifications?: boolean;
  http?: AppHTTPGrant;
}

export interface AppManifest {
  schemaVersion: 2;
  apiVersion: 2;
  id: string;
  title: string;
  description?: string;
  version: string;
  entry?: string;
  icon?: IconName;
  iconFile?: string;
  window: AppWindowConfig;
  capabilities: AppCapabilities;
}

export interface AppRecord {
  id: string;
  kind: 'bundle' | 'service';
  title: string;
  description?: string;
  version: string;
  apiVersion: number;
  entry?: string;
  icon?: IconName;
  hasIconFile?: boolean;
  iconUrl?: string;
  window: AppWindowConfig;
  capabilities: AppCapabilities;
  grants: AppCapabilities;
  service?: AppServiceConfig;
  digest?: string;
  generation: number;
  enabled: boolean;
  installed: boolean;
  dataBytes: number;
  updatedAt: string;
}

export interface AppCatalog {
  storeId: string;
  apps: AppRecord[];
}

export interface BundleSummary {
  manifest: AppManifest;
  digest: string;
  fileCount: number;
  totalBytes: number;
}

export interface BundleInspection {
  summary: BundleSummary;
  existing?: AppRecord;
}

export interface AppSessionResponse {
  sessionId: string;
  bundleUrl: string;
  expiresAt: string;
}

export interface AppDataExport {
  appId: string;
  exportedAt: string;
  kv: {
    key: string;
    value: unknown;
    revision: number;
    sizeBytes: number;
    updatedAt: string;
  }[];
  blobs: {
    key: string;
    contentType: string;
    sizeBytes: number;
    revision: number;
    updatedAt: string;
    dataBase64: string;
  }[];
}

export interface BuiltinApplication {
  id: string;
  title: string;
  icon: IconName;
  launchable: boolean;
  kind: 'application' | 'panel';
}

export const INSTALLED_APP_PREFIX = 'app.';

export function installedAppId(id: string) {
  return `${INSTALLED_APP_PREFIX}${id}`;
}

export function extractAppId(desktopAppId: string) {
  return desktopAppId.startsWith(INSTALLED_APP_PREFIX)
    ? desktopAppId.slice(INSTALLED_APP_PREFIX.length)
    : desktopAppId;
}
