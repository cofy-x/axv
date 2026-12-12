import type { PlaywrightTestConfig } from '@playwright/test';

const highDensityTests = [
  '**/startup.spec.ts',
  '**/online-install.spec.ts',
  '**/client-identity.spec.ts',
  '**/feature-loading.spec.ts',
  '**/extensions.spec.ts',
  '**/extensions-drafts.spec.ts',
  '**/extensions-security.spec.ts',
  '**/codex-activity.visual.spec.ts',
  '**/codex-activity.spec.ts',
  '**/codex-manager.spec.ts',
  '**/codex-recent-projects.spec.ts',
  '**/desktop-icons.spec.ts',
  '**/workstation.spec.ts',
  '**/tailscale.spec.ts',
  '**/cloudflare.spec.ts',
  '**/cloudflare-setup.spec.ts',
  '**/cloudflare-publish.spec.ts',
  '**/notifications.spec.ts',
  '**/webpush.spec.ts',
  '**/vm-project-files.spec.ts',
  '**/vm-project-files-drafts.spec.ts',
  '**/vm-project-files-observation.spec.ts',
  '**/vm-project-github.spec.ts',
  '**/github-review.spec.ts',
  '**/github-review-evidence.spec.ts',
  '**/github-review-comparison.spec.ts',
  '**/github-review-dual-checkout.spec.ts',
  '**/github-review-inbox.spec.ts',
  '**/github-review-automation.spec.ts',
  '**/vm-project-backups.spec.ts',
  '**/vm-project-initialize.spec.ts',
  '**/vm-project-codex.spec.ts',
  '**/project-files.spec.ts',
  '**/vm-project-tasks.spec.ts',
  '**/vm-project-tasks-logs.spec.ts',
  '**/machines.spec.ts',
  '**/machines-experience.spec.ts',
  '**/machines-inspector.spec.ts',
  '**/machines-inspector-recovery.spec.ts',
  '**/machines-forms.spec.ts',
  '**/machines-preparation.spec.ts',
  '**/machines-preparation-linux.spec.ts',
];

const touchTests = [
  ...highDensityTests,
  '**/touch.spec.ts',
  '**/terminal-paste.spec.ts',
  '**/codex.touch.spec.ts',
];

export const browserProjects = [
  { name: 'chromium', use: { browserName: 'chromium' } },
  { name: 'firefox', use: { browserName: 'firefox' } },
  { name: 'webkit', use: { browserName: 'webkit' } },
  {
    name: 'chromium-dpr2',
    testMatch: [
      ...highDensityTests,
      '**/visual.spec.ts',
      '**/codex.visual.spec.ts',
    ],
    use: {
      browserName: 'chromium',
      deviceScaleFactor: 2,
      launchOptions: {
        // Match native and emulated DPR for sandboxed iframe hit testing.
        args: ['--force-device-scale-factor=2'],
      },
    },
  },
  {
    name: 'chromium-touch',
    testMatch: touchTests,
    use: {
      browserName: 'chromium',
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 2,
      launchOptions: { args: ['--force-device-scale-factor=2'] },
      hasTouch: true,
      isMobile: true,
    },
  },
  {
    name: 'webkit-touch',
    testMatch: touchTests,
    use: {
      browserName: 'webkit',
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 3,
      hasTouch: true,
      isMobile: true,
    },
  },
] satisfies NonNullable<PlaywrightTestConfig['projects']>;
