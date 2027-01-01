import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { tailscaleApp } from './definition';
import { TailscaleDetails } from './TailscalePanel';
import { connectionPresentation, connectionSteps } from './presentation';
import type {
  ConnectionInfo,
  ConnectionSnapshot,
  LocalRemoteSnapshot,
  RemoteAction,
} from './types';

const info: ConnectionInfo = {
  local: true,
  remote: {
    enabled: false,
    supported: true,
    state: 'disabled',
    message: 'AXV remote access is disabled in this profile.',
  },
};
const snapshot: ConnectionSnapshot = { info, loading: false };

function render(
  candidate: ConnectionSnapshot,
  options?: {
    localStatus?: LocalRemoteSnapshot;
    changing?: RemoteAction;
    interactive?: boolean;
  },
) {
  return renderToStaticMarkup(
    createElement(TailscaleDetails, {
      snapshot: candidate,
      onSetEnabled: vi.fn(),
      onCopy: vi.fn(),
      interactive: options?.interactive,
      changing: options?.changing,
      localStatus: options?.localStatus ?? {
        loading: false,
        authUrl: 'https://login.tailscale.com/a/private-capability',
      },
    }),
  );
}

describe('Tailscale status and controls', () => {
  it('computes setup step progress accurately across starting and stopped states', () => {
    expect(connectionSteps(false, 'disabled').map((s) => s.status)).toEqual([
      'active',
      'pending',
      'pending',
    ]);
    expect(connectionSteps(true, 'starting').map((s) => s.status)).toEqual([
      'done',
      'pending',
      'pending',
    ]);
    expect(connectionSteps(true, 'needs-login').map((s) => s.status)).toEqual([
      'done',
      'active',
      'pending',
    ]);
    expect(connectionSteps(true, 'needs-https').map((s) => s.status)).toEqual([
      'done',
      'done',
      'active',
    ]);
    expect(connectionSteps(true, 'ready').map((s) => s.status)).toEqual([
      'done',
      'done',
      'done',
    ]);
    expect(connectionSteps(true, 'stopped').map((s) => s.status)).toEqual([
      'done',
      'pending',
      'pending',
    ]);
  });

  it('presents explicit in-flight transition labels', () => {
    expect(connectionPresentation(snapshot, 'enable')).toEqual({
      remote: 'Enabling…',
      remoteTone: 'pending',
    });
    expect(connectionPresentation(snapshot, 'disable')).toEqual({
      remote: 'Disabling…',
      remoteTone: 'pending',
    });
    expect(connectionPresentation(snapshot, 'retry')).toEqual({
      remote: 'Retrying…',
      remoteTone: 'pending',
    });
  });

  it('offers embedded access without a system-installation prerequisite', () => {
    expect(connectionPresentation(snapshot)).toMatchObject({
      remote: 'Off',
      remoteTone: 'off',
    });
    const html = render(snapshot);
    expect(html).toContain('<h2 id="tailscale-axv-title">Remote access</h2>');
    expect(html).toContain('Access AXV from your other devices.');
    expect(html).not.toContain(
      'AXV remote access is disabled in this profile.',
    );
    expect(html).toContain('Enabling is saved for future launches.');
    expect(html).toContain('Enable</button>');
    expect(html).toContain('Details</summary>');
    expect(html).toContain('No system installation is needed');
    expect(html).toContain('Connect another device');
    expect(html).toContain('href="https://tailscale.com/download"');
    expect(html).not.toContain('System Tailscale');
    expect(html).not.toContain('private-capability');
  });

  it('shows non-empty summary while starting', () => {
    const html = render({
      ...snapshot,
      info: {
        ...info,
        remote: { ...info.remote, enabled: true, state: 'starting' },
      },
    });
    expect(html).toContain('Starting AXV’s embedded Tailscale node.');
  });

  it('distinguishes DNS setup from active certificate provisioning via explicit httpsPhase', () => {
    const message =
      'AXV is waiting for tailnet HTTPS availability. Check Tailscale HTTPS settings.';
    const dnsHtml = render(
      {
        ...snapshot,
        info: {
          ...info,
          remote: {
            ...info.remote,
            enabled: true,
            state: 'needs-https',
            message,
          },
        },
      },
      {
        localStatus: {
          loading: false,
          status: {
            instanceId: 'inst-1',
            enabled: true,
            supported: true,
            state: 'needs-https',
            httpsPhase: 'settings',
          },
        },
      },
    );
    expect(dnsHtml).not.toContain(message);
    expect(dnsHtml).toContain('Enable MagicDNS and HTTPS certificates');
    expect(dnsHtml).toContain('href="https://login.tailscale.com/admin/dns"');
    expect(dnsHtml).toContain(
      'The hostname appears in public certificate logs. Access stays private.',
    );

    const noPhaseHtml = render(
      {
        ...snapshot,
        info: {
          ...info,
          remote: {
            ...info.remote,
            enabled: true,
            state: 'needs-https',
            message,
          },
        },
      },
      {
        localStatus: {
          loading: false,
          status: {
            instanceId: 'inst-1',
            enabled: true,
            supported: true,
            state: 'needs-https',
          },
        },
      },
    );
    expect(noPhaseHtml).toContain('Enable MagicDNS and HTTPS certificates');

    const provisioningHtml = render(
      {
        ...snapshot,
        info: {
          ...info,
          remote: {
            ...info.remote,
            enabled: true,
            state: 'needs-https',
            message,
          },
        },
      },
      {
        localStatus: {
          loading: false,
          status: {
            instanceId: 'inst-1',
            enabled: true,
            supported: true,
            state: 'needs-https',
            httpsPhase: 'provisioning',
          },
        },
      },
    );
    expect(provisioningHtml).toContain(
      'Requesting a Tailscale HTTPS certificate. AXV continues automatically.',
    );
    expect(provisioningHtml).not.toContain(
      'Enable MagicDNS and HTTPS certificates',
    );
  });

  it('makes stale state unknown, hides setup steps, and prevents actions or retained login links', () => {
    const candidate = { ...snapshot, error: 'Offline' };
    expect(connectionPresentation(candidate)).toMatchObject({
      remote: 'Unknown',
      remoteTone: 'unknown',
    });
    const html = render(candidate);
    expect(html).toContain('disabled=""');
    expect(html).not.toContain('private-capability');
    expect(html).not.toContain('Setup progress');
    expect(connectionPresentation({ loading: true }).remote).toBe('Checking…');
  });

  it('shows a ready HTTPS address and replaces generic warning with local error detail once', () => {
    const candidate: ConnectionSnapshot = {
      ...snapshot,
      info: {
        ...info,
        remote: {
          ...info.remote,
          enabled: true,
          state: 'ready',
          url: 'https://axv.example.ts.net',
          message:
            'AXV remote access is available but needs attention. Check remote status locally.',
        },
      },
    };
    expect(connectionPresentation(candidate)).toMatchObject({
      remote: 'Ready',
      remoteTone: 'pending',
    });
    const html = render(candidate, {
      localStatus: {
        loading: false,
        localError: 'Certificate renewal will retry.',
      },
    });
    expect(html).toContain('Certificate renewal will retry.');
    expect(html).not.toContain('Check remote status locally.');
    expect(html).toContain('href="https://axv.example.ts.net"');
    expect(html).toContain('Copy HTTPS URL');
    expect(html).toContain('Disable</button>');
    expect(html).not.toContain('Authorize</a>');
  });

  it('limits authorization, retry, details and enable controls to a local supported server', () => {
    const login: ConnectionInfo = {
      ...info,
      remote: {
        ...info.remote,
        enabled: true,
        state: 'needs-login',
        message: 'Complete Tailscale enrollment on the computer running AXV.',
      },
    };
    const html = render({ ...snapshot, info: login });
    expect(html).toContain('Authorize</a>');
    expect(html).toContain('Sign in with your Tailscale account.');
    expect(html).not.toContain(login.remote.message);
    expect(html).toContain('referrerPolicy="no-referrer"');
    for (const candidate of [
      { ...snapshot, info: { ...login, local: false } },
      { ...snapshot, error: 'Offline', info: login },
    ]) {
      const hidden = render(candidate);
      expect(hidden).not.toContain('private-capability');
      expect(hidden).not.toContain('Authorize</a>');
    }
    const remote = render({ ...snapshot, info: { ...login, local: false } });
    expect(remote).not.toContain('Disable</button>');
    expect(remote).not.toContain('Details</summary>');
    expect(remote).not.toContain('Setup progress');
    expect(
      remote.match(/Manage remote access on the computer running AXV/g),
    ).toHaveLength(1);
    expect(remote).toContain(
      'Tailscale sign-in must be completed on this workstation.',
    );
    expect(remote).not.toContain('Sign in with your Tailscale account.');
    expect(remote).not.toContain(login.remote.message);
    const unsupported = render({
      ...snapshot,
      info: { ...info, remote: { ...info.remote, supported: false } },
    });
    expect(unsupported).not.toContain('Enable</button>');
    expect(unsupported).not.toContain('Details</summary>');
    expect(unsupported).toContain('macOS or Linux');
    const failed = render(
      {
        ...snapshot,
        info: {
          ...info,
          remote: {
            ...info.remote,
            enabled: true,
            state: 'error',
            message:
              'AXV remote access needs attention. Check remote status locally.',
          },
        },
      },
      {
        localStatus: {
          loading: false,
          localError: 'The listener could not bind port 443.',
          status: {
            instanceId: 'inst-1',
            enabled: true,
            supported: true,
            state: 'error',
            error: 'The listener could not bind port 443.',
          },
        },
      },
    );
    expect(failed).toContain('Retry</button>');
    expect(failed).toContain('Disable</button>');
    expect(
      failed.match(/The listener could not bind port 443\./g),
    ).toHaveLength(1);
    expect(failed).not.toContain('Check remote status locally.');
  });

  it('preserves the singleton utility and existing saved launcher identities', () => {
    expect(tailscaleApp).toMatchObject({
      id: 'remote-access',
      title: 'Tailscale',
      kind: 'panel',
      launchable: true,
      defaultPinned: false,
    });
    expect(tailscaleApp.windowKey!({})).toBe(
      tailscaleApp.windowKey!({ any: 'other' }),
    );
  });
});
