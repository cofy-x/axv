import type { AppDefinition } from '@cofy-x/axv-nextstep';
import type { WindowCommands } from '../shared/desktop/window-commands';
import { welcomeApp, aboutApp } from '../features/welcome/definition';
import { projectFilesApp } from '../features/project-files/definition';
import { workflowsApp } from '../features/workflows/definition';
import { githubReviewApp } from '../features/github-review/definition';
import { appearanceApp } from '../features/appearance/definition';
import { galleryApp } from '../features/gallery/definition';
import { createTerminalApp } from '../features/terminal/definition';
import { tailscaleApp } from '../features/tailscale/definition';
import { cloudflareApp } from '../features/cloudflare/definition';
import {
  notificationsApp,
  notificationWorkApp,
} from '../features/notifications/definition';
import { applicationsApp } from '../features/apps/definition';
import {
  createCodexApp,
  codexEnvironmentApp,
} from '../features/codex/definition';

import {
  createMachinesApp,
  createMachineApp,
  machineInspectorApp,
  createGuestTerminalApp,
} from '../features/machines/definition';

export function createAppRegistry(commands: WindowCommands): AppDefinition[] {
  return [
    welcomeApp,
    aboutApp,
    projectFilesApp,
    workflowsApp,
    githubReviewApp,
    createTerminalApp(commands),
    createMachinesApp(commands),
    createMachineApp,
    machineInspectorApp,
    createGuestTerminalApp(commands),
    createCodexApp(commands),
    codexEnvironmentApp,
    tailscaleApp,
    cloudflareApp,
    notificationsApp,
    notificationWorkApp,
    applicationsApp,
    appearanceApp,
    galleryApp,
  ];
}
