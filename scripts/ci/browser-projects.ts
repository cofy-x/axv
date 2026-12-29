import type { PlaywrightTestConfig } from '@playwright/test';

const dpr2Tests = [
  '**/startup.spec.ts',
  '**/desktop-icons.spec.ts',
  '**/workstation.spec.ts',
  '**/workflows.spec.ts',
  '**/workflow-registration.spec.ts',
  '**/workflow-progress.spec.ts',
  '**/apps.spec.ts',
  '**/visual.spec.ts',
  '**/codex.visual.spec.ts',
  '**/codex-activity.visual.spec.ts',
];

const touchTests = [
  '**/startup.spec.ts',
  '**/desktop-icons.spec.ts',
  '**/workstation.spec.ts',
  '**/workflows.spec.ts',
  '**/workflow-registration.spec.ts',
  '**/workflow-progress.spec.ts',
  '**/mobile-focus.spec.ts',
  '**/touch.spec.ts',
  '**/terminal-paste.spec.ts',
  '**/codex.touch.spec.ts',
  '**/codex-activity.spec.ts',
  '**/notifications.spec.ts',
  '**/machines.spec.ts',
  '**/vm-project-files.spec.ts',
  '**/vm-project-github.spec.ts',
];

export const browserProjects = [
  { name: 'chromium', use: { browserName: 'chromium' } },
  { name: 'firefox', use: { browserName: 'firefox' } },
  { name: 'webkit', use: { browserName: 'webkit' } },
  {
    name: 'chromium-dpr2',
    testMatch: dpr2Tests,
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
