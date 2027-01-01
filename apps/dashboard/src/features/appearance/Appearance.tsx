import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import './appearance.css';
import { Button, Checkbox, StatusBar, Tabs } from '@cofy-x/axv-nextstep';
import type { AppWindowProps } from '@cofy-x/axv-nextstep';
import { request } from '../../shared/api/http';
import { runCommand } from '../../shared/desktop/dialogs';
import {
  consumeRemoteAccessRequest,
  openNotificationSettings,
} from '../../shared/desktop/app-launchers';
import { useAppearanceData } from './PreferencesContext';
import { SystemDiagnosticsTab } from './SystemDiagnosticsTab';

interface ServiceSummary {
  tailscale?: string;
  cloudflare?: string;
  notifications?: string;
}

function tailscaleStatusLabel(remote?: { enabled?: boolean; state?: string }) {
  if (!remote) return undefined;
  if (!remote.enabled || remote.state === 'disabled') return 'Disabled';
  if (remote.state === 'ready') return 'Ready';
  if (remote.state === 'needs-login') return 'Needs sign-in';
  if (remote.state === 'needs-https') return 'Needs HTTPS';
  if (remote.state === 'starting') return 'Starting…';
  if (remote.state === 'stopped') return 'Stopped';
  return remote.state === 'error' ? 'Needs attention' : 'Enabled';
}

export function Appearance({ desktop, interactive, window }: AppWindowProps) {
  const data = useAppearanceData();
  const [status, setStatus] = useState('');
  const [summary, setSummary] = useState<ServiceSummary>({});
  const [tab, setTab] = useState<'general' | 'system'>('general');
  const saving = status === 'Saving…';
  const sectionId = useId();
  const remoteAccess = useRef<HTMLFieldSetElement>(null);
  const { openApp } = desktop;

  useEffect(() => {
    if (!interactive || tab !== 'general') return;
    const controller = new AbortController();
    void request<{
      remote?: { enabled?: boolean; state?: string };
      cloudflare?: { enabled?: boolean; state?: string };
    }>('/connection', { signal: controller.signal, cache: 'no-store' })
      .then((info) => {
        if (controller.signal.aborted) return;
        setSummary((prev) => ({
          ...prev,
          tailscale: tailscaleStatusLabel(info.remote),
          cloudflare:
            info.cloudflare?.state === 'listening'
              ? 'Active'
              : info.cloudflare?.enabled
                ? 'Enabled'
                : 'Disabled',
        }));
      })
      .catch(() => {});
    void request<{ config?: { enabled?: boolean } }>('/notifications', {
      signal: controller.signal,
      cache: 'no-store',
    })
      .then((info) => {
        if (controller.signal.aborted) return;
        setSummary((prev) => ({
          ...prev,
          notifications: info.config?.enabled ? 'Enabled' : 'Disabled',
        }));
      })
      .catch(() => {});
    return () => controller.abort();
  }, [interactive, tab]);

  // Reopening Preferences also updates the window object for an existing ID.
  useLayoutEffect(() => {
    const section = remoteAccess.current;
    if (
      !interactive ||
      !section ||
      !consumeRemoteAccessRequest(openApp, window.id)
    ) {
      return;
    }
    setTab('general');
    section.scrollIntoView({ block: 'start' });
    section.focus({ preventScroll: true });
  }, [interactive, openApp, window]);

  useEffect(() => {
    if (status !== 'Saved.') return;
    const timeout = setTimeout(() => setStatus(''), 3000);
    return () => clearTimeout(timeout);
  }, [status]);

  function update(patch: Partial<typeof data.preferences>) {
    setStatus('Saving…');
    void runCommand(desktop, async () => {
      try {
        await data.savePreferences(patch);
        setStatus('Saved.');
      } catch (error) {
        setStatus('Not saved.');
        throw error;
      }
    });
  }

  return (
    <div className="settings-app">
      <Tabs
        label="Preferences sections"
        value={tab}
        onChange={(next) => setTab(next === 'system' ? 'system' : 'general')}
        tabs={[
          { id: 'general', label: 'General', disabled: !interactive },
          { id: 'system', label: 'System', disabled: !interactive },
        ]}
      >
        <div
          className="app-pad settings-tab-pane"
          hidden={tab !== 'general'}
          inert={!interactive || tab !== 'general'}
        >
          <fieldset
            className="preferences-section"
            aria-labelledby={`${sectionId}-wallpaper`}
            disabled={saving}
          >
            <h2 id={`${sectionId}-wallpaper`}>Wallpaper</h2>
            <div className="wallpaper-options">
              {(['slate', 'dither', 'solid'] as const).map((wallpaper) => (
                <button
                  type="button"
                  key={wallpaper}
                  aria-pressed={data.preferences.wallpaper === wallpaper}
                  className="wallpaper-swatch"
                  onClick={() => update({ wallpaper })}
                >
                  <span
                    className={`swatch-preview ns-wallpaper-${wallpaper}`}
                    aria-hidden="true"
                  />
                  <span>
                    {wallpaper === 'slate'
                      ? 'Slate'
                      : wallpaper === 'dither'
                        ? 'Dither'
                        : 'Solid Gray'}
                  </span>
                </button>
              ))}
            </div>
          </fieldset>
          <fieldset
            className="preferences-section"
            aria-labelledby={`${sectionId}-desktop`}
            disabled={saving}
          >
            <h2 id={`${sectionId}-desktop`}>Desktop</h2>
            <div className="preferences-row">
              <Checkbox
                label="Snap icons to grid"
                checked={data.preferences.iconSnap}
                onChange={(event) => update({ iconSnap: event.target.checked })}
              />
              <Button onClick={() => desktop.arrangeIcons()}>
                Arrange Icons
              </Button>
            </div>
            <Checkbox
              label="24-hour clock"
              checked={data.preferences.clock24Hour}
              onChange={(event) =>
                update({ clock24Hour: event.target.checked })
              }
            />
          </fieldset>
          <fieldset
            className="preferences-section"
            aria-labelledby={`${sectionId}-remote-access`}
            ref={remoteAccess}
            tabIndex={-1}
          >
            <h2 id={`${sectionId}-remote-access`}>Remote access</h2>
            <div className="preferences-row">
              <span className="preferences-row-label">
                <span>Private network</span>
                {summary.tailscale && (
                  <small className="preferences-row-status">
                    {summary.tailscale}
                  </small>
                )}
              </span>
              <Button onClick={() => desktop.openApp('remote-access')}>
                Open Tailscale
              </Button>
            </div>
            <div className="preferences-row">
              <span className="preferences-row-label">
                <span>Browser access</span>
                {summary.cloudflare && (
                  <small className="preferences-row-status">
                    {summary.cloudflare}
                  </small>
                )}
              </span>
              <Button onClick={() => desktop.openApp('cloudflare')}>
                Open Cloudflare
              </Button>
            </div>
          </fieldset>
          <fieldset
            className="preferences-section"
            aria-labelledby={`${sectionId}-notifications`}
          >
            <div className="preferences-row">
              <span className="preferences-row-label">
                <h2 id={`${sectionId}-notifications`}>Notifications</h2>
                {summary.notifications && (
                  <small className="preferences-row-status">
                    {summary.notifications}
                  </small>
                )}
              </span>
              <Button
                aria-label="Open Notifications"
                onClick={() => openNotificationSettings(desktop)}
              >
                Open
              </Button>
            </div>
          </fieldset>
        </div>
        <div
          className="app-pad settings-tab-pane"
          hidden={tab !== 'system'}
          inert={!interactive || tab !== 'system'}
        >
          <SystemDiagnosticsTab
            interactive={Boolean(interactive) && tab === 'system'}
            onStatus={setStatus}
          />
        </div>
      </Tabs>
      <StatusBar className="preferences-status">{status}</StatusBar>
    </div>
  );
}
