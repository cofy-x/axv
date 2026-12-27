import { lazy, Suspense, useId } from 'react';
import { Button, IconButton, PixelIcon } from '@cofy-x/axv-nextstep';
import type { AppWindowProps } from '@cofy-x/axv-nextstep';
import { openRemoteAccessPreferences } from '../../shared/desktop/app-launchers';
import { useRuntimeInfo } from '../../shared/desktop/RuntimeInfoContext';

const WelcomeWorkspace = lazy(() =>
  import('./WelcomeWorkspace').then((module) => ({
    default: module.WelcomeWorkspace,
  })),
);

export function Welcome({ desktop, window, visible }: AppWindowProps) {
  const linkDescriptions = useId();

  return (
    <div className="welcome-app">
      <div className="welcome-banner">
        <img src="/favicon.svg" alt="" width={48} height={48} />
        <div>
          <strong>AXV</strong>
          <span>Your personal cloud for VMs and coding agents.</span>
        </div>
      </div>
      <div className="welcome-copy">
        <div
          className="welcome-links"
          role="group"
          aria-label="Work applications"
        >
          {[
            {
              app: 'codex',
              icon: 'companion' as const,
              name: 'Codex',
              text: 'Start or resume coding sessions.',
              open: () => desktop.openApp('codex'),
            },
            {
              app: 'machines',
              icon: 'virtual-machines' as const,
              name: 'Virtual Machines',
              text: 'Create and manage VMs.',
              open: () => desktop.openApp('machines'),
            },
            {
              app: 'project-files',
              icon: 'project' as const,
              name: 'Project Files',
              text: 'Browse host and VM files.',
              open: () => desktop.openApp('project-files'),
            },
            {
              app: 'terminal',
              icon: 'terminal' as const,
              name: 'Terminal',
              text: 'Open a shell on the host.',
              open: () => desktop.launchApp('terminal'),
            },
          ].map((link) => (
            <button
              key={link.app}
              className="welcome-link"
              aria-label={link.name}
              aria-describedby={`${linkDescriptions}-${link.app}`}
              onClick={link.open}
            >
              <PixelIcon name={link.icon} size={32} />
              <span>
                <strong>{link.name}</strong>
                <small id={`${linkDescriptions}-${link.app}`}>
                  {link.text}
                </small>
              </span>
            </button>
          ))}
        </div>
        <Suspense fallback={null}>
          <WelcomeWorkspace
            desktop={desktop}
            windowId={window.id}
            visible={visible}
          />
        </Suspense>
      </div>
      <div className="app-toolbar welcome-footer">
        <IconButton
          icon="more"
          label="More welcome actions"
          aria-haspopup="menu"
          onClick={(event) => {
            const rect = event.currentTarget.getBoundingClientRect();
            desktop.contextMenu(
              [
                {
                  label: 'Application Manager',
                  action: () => {
                    desktop.openApp('applications');
                  },
                },
                {
                  label: 'Browser installation guide',
                  action: () => {
                    void desktop.dialog({
                      title: 'Browser installation guide',
                      message: (
                        <div className="welcome-install-guide">
                          <p>Open the stable AXV address you plan to keep.</p>
                          <p>
                            <strong>Desktop</strong> — In Chrome or Edge, choose
                            the install option in the browser menu.
                          </p>
                          <p>
                            <strong>iPhone Safari</strong> — Open AXV’s
                            Tailscale HTTPS address, then choose{' '}
                            <strong>Share → Add to Home Screen</strong>. Keep{' '}
                            <strong>Open as Web App</strong> on if shown.
                          </p>
                          <p>
                            Keep AXV running and reachable. Unsaved drafts stay
                            in the browser that created them.
                          </p>
                        </div>
                      ),
                      buttons: [{ label: 'OK', value: 'ok', default: true }],
                    });
                  },
                },
                ...(import.meta.env.DEV
                  ? [
                      {
                        label: 'Developer Tools',
                        children: [
                          {
                            label: 'Component Gallery',
                            action: () => {
                              desktop.openApp('gallery');
                            },
                          },
                        ],
                      },
                    ]
                  : []),
                {
                  label: 'Preferences',
                  action: () => {
                    desktop.openApp('appearance');
                  },
                },
                {
                  label: 'About AXV',
                  action: () => {
                    desktop.openApp('about');
                  },
                },
              ],
              { x: rect.left, y: rect.bottom },
              { title: 'Welcome', ownerWindowId: window.id },
            );
          }}
        />
        <Button onClick={() => openRemoteAccessPreferences(desktop)}>
          Remote access
        </Button>
        <Button primary onClick={() => void desktop.closeWindow(window.id)}>
          Show Desktop
        </Button>
      </div>
    </div>
  );
}

export function About() {
  const { version } = useRuntimeInfo();
  return (
    <div className="about-app app-pad">
      <img
        className="brand-mark"
        src="/favicon.svg"
        alt=""
        width={64}
        height={64}
      />
      <h1>AXV</h1>
      <p>Your personal cloud for VMs and coding agents.</p>
      <hr />
      <dl className="info-list">
        <dt>Name</dt>
        <dd>Agents × Virtualization</dd>
        <dt>Version</dt>
        <dd>{version || 'Development'}</dd>
        <dt>By</dt>
        <dd>cofy-x</dd>
      </dl>
      <p className="fine-print">
        Notification history and desktop layout live on the AXV host. Project
        files stay in their host directories or VM volumes. Browser recovery
        copies stay on this device. VM project GitHub review uses explicitly
        configured guest credentials. Browser push is opt-in and requires this
        device’s notification permission.
      </p>
    </div>
  );
}
