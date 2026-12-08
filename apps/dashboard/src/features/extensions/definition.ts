import type { AppDefinition } from '@cofy-x/axv-nextstep';
import { deferWindow } from '../../shared/desktop/defer-window';
import { extensionAppId } from './types';
import type { ExtensionRecord } from './types';

const ApplicationsManager = deferWindow(() =>
  import('./ApplicationsManager').then((module) => module.ApplicationsManager),
);

/** Declare once at module scope so mounted extension windows retain identity across catalog updates. */
export const extensionWindowComponent = deferWindow(() =>
  import('./ExtensionWindow').then((module) => module.ExtensionWindow),
);

export const applicationsApp: AppDefinition = {
  id: 'applications',
  title: 'Application Manager',
  icon: 'applications',
  defaultPinned: false,
  defaultDesktop: true,
  windowKey: () => 'main',
  component: ApplicationsManager,
  defaultSize: { width: 660, height: 560 },
  minSize: { width: 320, height: 300 },
};

export function createExtensionDefinitions(
  apps: Pick<ExtensionRecord, 'id' | 'title' | 'icon' | 'installed'>[],
): AppDefinition[] {
  return apps.map((app) => ({
    id: extensionAppId(app.id),
    title: app.title,
    icon: app.icon || 'document',
    defaultPinned: false,
    defaultDesktop: false,
    launchable: app.installed,
    launch: (desktop) => {
      desktop.openApp(extensionAppId(app.id));
    },
    windowKey: () => 'main',
    defaultSize: { width: 560, height: 470 },
    minSize: { width: 300, height: 280 },
    component: extensionWindowComponent,
  }));
}
