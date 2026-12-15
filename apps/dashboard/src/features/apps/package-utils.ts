import type { AppCapabilities, BuiltinApplication } from './types';

export interface GroupedBuiltins {
  workstation: BuiltinApplication[];
  system: BuiltinApplication[];
  internal: BuiltinApplication[];
}

export interface CapabilityDiff {
  newStorage: boolean;
  newClipboard: boolean;
  newNotifications: boolean;
  newHTTPDomains: string[];
}

const WORKSTATION_ORDER = [
  'codex',
  'project-files',
  'machines',
  'github-review',
  'terminal',
];

const SYSTEM_ORDER = [
  'remote-access',
  'cloudflare',
  'notifications',
  'applications',
  'appearance',
  'welcome',
  'gallery',
];

const BUILTIN_DESCRIPTIONS: Record<string, string> = {
  codex: 'AI coding sessions across the host and virtual machines',
  'project-files': 'Browse and edit files in host and VM projects',
  machines: 'Create, start and inspect virtual machines',
  'github-review': 'Inspect pull requests, review findings and VM runs',
  terminal: 'Interactive shell sessions on this workstation',
  'remote-access': 'Private tailnet HTTPS access via Tailscale',
  cloudflare: 'Zero Trust desktop access and app publishing',
  notifications: 'Session alerts, review findings and task updates',
  applications: 'Install and manage desktop applications and shortcuts',
  appearance: 'Theme, alerts and workstation preferences',
  welcome: 'Workstation overview and quick launch links',
  gallery: 'NEXTSTEP interface component reference',
};

function orderIndex(order: string[], id: string) {
  const index = order.indexOf(id);
  return index === -1 ? order.length : index;
}

function sortByOrder(apps: BuiltinApplication[], order: string[]) {
  return [...apps].sort((left, right) => {
    const rank = orderIndex(order, left.id) - orderIndex(order, right.id);
    return rank !== 0 ? rank : left.title.localeCompare(right.title);
  });
}

export function describeBuiltin(app: BuiltinApplication): string {
  if (!app.launchable) return 'Opened from its owning application';
  return (
    BUILTIN_DESCRIPTIONS[app.id] ??
    (app.kind === 'panel' ? 'Utility panel' : 'Application')
  );
}

export function groupBuiltins(builtins: BuiltinApplication[]): GroupedBuiltins {
  const workstation: BuiltinApplication[] = [];
  const system: BuiltinApplication[] = [];
  const internal: BuiltinApplication[] = [];
  for (const app of builtins) {
    if (!app.launchable) internal.push(app);
    else if (WORKSTATION_ORDER.includes(app.id)) workstation.push(app);
    else system.push(app);
  }
  return {
    workstation: sortByOrder(workstation, WORKSTATION_ORDER),
    system: sortByOrder(system, SYSTEM_ORDER),
    internal: [...internal].sort((a, b) => a.title.localeCompare(b.title)),
  };
}

export function computeCapabilityDiff(
  requested: AppCapabilities,
  existingGrants?: AppCapabilities,
): CapabilityDiff {
  const prevDomains = new Set(existingGrants?.http?.domains ?? []);
  const reqDomains = requested.http?.domains ?? [];
  return {
    newStorage: !!requested.storage && !existingGrants?.storage,
    newClipboard: !!requested.clipboard && !existingGrants?.clipboard,
    newNotifications:
      !!requested.notifications && !existingGrants?.notifications,
    newHTTPDomains: reqDomains.filter((d) => !prevDomains.has(d)),
  };
}

export function summarizeCapabilities(caps: AppCapabilities): string[] {
  const labels: string[] = [];
  if (caps.storage) labels.push('Storage');
  if (caps.notifications) labels.push('Notifications');
  if (caps.clipboard) labels.push('Clipboard');
  if (caps.http?.domains.length) {
    labels.push(`HTTP (${caps.http.domains.length})`);
  }
  return labels.length ? labels : ['Offline UI only'];
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

export function downloadJSON(name: string, value: unknown) {
  downloadBytes(
    name,
    new TextEncoder().encode(JSON.stringify(value, null, 2) + '\n'),
    'application/json',
  );
}

export function downloadBytes(
  name: string,
  bytes: Uint8Array,
  type = 'application/octet-stream',
) {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const url = URL.createObjectURL(new Blob([copy], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
