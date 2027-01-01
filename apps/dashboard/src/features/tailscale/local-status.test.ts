import { describe, expect, it } from 'vitest';
import {
  beginLocalRemoteFetch,
  deriveLocalRemoteSnapshot,
  needsLocalRemoteStatus,
} from './local-status';
import type { ConnectionInfo, LocalRemoteStatus } from './types';

const baseInfo: ConnectionInfo = {
  local: true,
  remote: { enabled: true, supported: true, state: 'needs-login' },
};

const baseStatus: LocalRemoteStatus = {
  instanceId: 'inst-1',
  enabled: true,
  supported: true,
  state: 'needs-login',
  hostname: 'axv-home',
};

describe('local remote status helpers', () => {
  it('enforces local, supported, interactive, and error guards before fetching', () => {
    const base = {
      interactive: true,
      info: baseInfo,
      changing: false,
      hasConnectionError: false,
      diagnosticsOpen: false,
    };
    expect(needsLocalRemoteStatus(base)).toBe(true);
    expect(needsLocalRemoteStatus({ ...base, interactive: false })).toBe(false);
    expect(needsLocalRemoteStatus({ ...base, changing: true })).toBe(false);
    expect(needsLocalRemoteStatus({ ...base, hasConnectionError: true })).toBe(
      false,
    );
    expect(
      needsLocalRemoteStatus({ ...base, info: { ...baseInfo, local: false } }),
    ).toBe(false);
    expect(
      needsLocalRemoteStatus({
        ...base,
        info: {
          ...baseInfo,
          remote: { ...baseInfo.remote, supported: false },
        },
      }),
    ).toBe(false);
    expect(
      needsLocalRemoteStatus({
        ...base,
        info: {
          ...baseInfo,
          remote: { ...baseInfo.remote, state: 'disabled' },
        },
      }),
    ).toBe(false);
    expect(
      needsLocalRemoteStatus({
        ...base,
        diagnosticsOpen: true,
        info: {
          ...baseInfo,
          remote: { ...baseInfo.remote, state: 'disabled' },
        },
      }),
    ).toBe(true);
  });

  it('avoids loading flash on background refreshes and strips auth fields outside needs-login', () => {
    expect(beginLocalRemoteFetch({ loading: false }, 'needs-login')).toEqual({
      loading: true,
      error: undefined,
    });
    expect(
      beginLocalRemoteFetch(
        {
          loading: false,
          status: baseStatus,
          authUrl: 'https://login.tailscale.com/a/valid',
        },
        'needs-login',
      ),
    ).toEqual({
      loading: false,
      status: baseStatus,
      authUrl: 'https://login.tailscale.com/a/valid',
      error: undefined,
    });
    expect(
      beginLocalRemoteFetch(
        {
          loading: false,
          status: baseStatus,
          authUrl: 'https://login.tailscale.com/a/valid',
          authError: 'old error',
        },
        'needs-https',
      ),
    ).toEqual({
      loading: false,
      status: baseStatus,
      authUrl: undefined,
      authError: undefined,
      error: undefined,
    });
  });

  it('validates authUrl strictly only during matching needs-login and aligns localError by state', () => {
    expect(
      deriveLocalRemoteSnapshot('needs-login', {
        ...baseStatus,
        authUrl: 'https://login.tailscale.com/a/abc123',
      }),
    ).toEqual({
      status: {
        ...baseStatus,
        authUrl: 'https://login.tailscale.com/a/abc123',
      },
      authUrl: 'https://login.tailscale.com/a/abc123',
      authError: undefined,
      localError: undefined,
      loading: false,
    });

    const invalidAuth = deriveLocalRemoteSnapshot('needs-login', {
      ...baseStatus,
      authUrl: 'https://evil.example/a/abc123',
    });
    expect(invalidAuth.authUrl).toBeUndefined();
    expect(invalidAuth.authError).toMatch(/authorization address/i);

    const wrongState = deriveLocalRemoteSnapshot('needs-https', {
      ...baseStatus,
      state: 'needs-login',
      authUrl: 'https://login.tailscale.com/a/abc123',
      error: 'Stale error',
    });
    expect(wrongState.authUrl).toBeUndefined();
    expect(wrongState.localError).toBeUndefined();

    const matchedError = deriveLocalRemoteSnapshot('error', {
      ...baseStatus,
      state: 'error',
      error: 'Listener stopped.',
    });
    expect(matchedError.localError).toBe('Listener stopped.');
    expect(deriveLocalRemoteSnapshot('error', undefined)).toEqual({
      loading: false,
    });
  });
});
