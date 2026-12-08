import type { ExtensionDraft } from './types';

const maxDataBytes = 128 * 1024;

export function extensionErrorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

export function cloneExtensionValue(value: unknown): unknown {
  const raw = JSON.stringify(value);
  if (raw === undefined || new TextEncoder().encode(raw).length > maxDataBytes)
    throw new Error('Application data must be JSON no larger than 128 KiB.');
  return JSON.parse(raw) as unknown;
}

export function draftKey(storeId: string, clientId: string, windowId: string) {
  return `axv-extension-draft:${storeId}:${clientId}:${windowId}`;
}

export function readDraft(key: string): ExtensionDraft | undefined {
  const raw = localStorage.getItem(key);
  if (!raw || raw === 'null') return;
  const value = JSON.parse(raw) as ExtensionDraft;
  if (
    !value ||
    !Number.isSafeInteger(value.expectedRevision) ||
    value.expectedRevision < 0 ||
    typeof value.digest !== 'string'
  )
    throw new Error('The recovered application draft cannot be read.');
  return { ...value, value: cloneExtensionValue(value.value) };
}

export function loadInitialDraft(key: string, recoveryKey?: string) {
  return (
    readDraft(key) ??
    (localStorage.getItem(key) === null && recoveryKey
      ? readDraft(recoveryKey)
      : undefined)
  );
}

export function persistDraftStorage(
  key: string,
  recoveryKey: string | undefined,
  draft: ExtensionDraft | undefined,
) {
  if (draft) localStorage.setItem(key, JSON.stringify(draft));
  else if (recoveryKey) localStorage.setItem(key, 'null');
  else localStorage.removeItem(key);
}

export function readStoredDraftRaw(key: string, recoveryKey?: string) {
  return (
    localStorage.getItem(key) ??
    (recoveryKey ? localStorage.getItem(recoveryKey) : null)
  );
}

export function parseStorageMutationParams(params: unknown): {
  value: unknown;
  expectedRevision: number;
} {
  if (!params || typeof params !== 'object')
    throw new Error('Provide application data and its saved revision.');
  const input = params as Record<string, unknown>;
  if (
    Object.keys(input).some(
      (key) => key !== 'value' && key !== 'expectedRevision',
    )
  )
    throw new Error('Provide only application data and its saved revision.');
  if (
    !Number.isSafeInteger(input.expectedRevision) ||
    (input.expectedRevision as number) < 0
  )
    throw new Error('A valid saved revision is required.');
  return {
    value: input.value,
    expectedRevision: input.expectedRevision as number,
  };
}

export function validateExtensionContentUrl(
  contentUrl: string,
  appId: string,
  storeId: string,
  digest: string,
): string {
  const url = new URL(contentUrl, location.origin);
  const expected = `/api/extensions/${encodeURIComponent(appId)}/content/${encodeURIComponent(storeId)}/${digest}`;
  if (
    url.origin !== location.origin ||
    url.pathname !== expected ||
    url.search ||
    url.hash
  )
    throw new Error('The application returned an unexpected content address.');
  return url.pathname;
}

export function isValidRpcRequestId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9._-]{1,64}$/.test(value);
}
