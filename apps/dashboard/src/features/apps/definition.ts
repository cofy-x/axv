import type { AppDefinition, IconName } from '@cofy-x/axv-nextstep';
import { deferWindow } from '../../shared/desktop/defer-window';
import { openWindowExternalUrl, triggerWindowReload } from './runtime';
import type { DefinitionApplication } from './store';
import { installedAppId } from './types';

const ApplicationsManager = deferWindow(() =>
  import('./ApplicationsManager').then((module) => module.ApplicationsManager),
);

/** Declare once at module scope so mounted app windows retain identity across catalog updates. */
export const installedAppWindowComponent = deferWindow(() =>
  import('./AppWindow').then((module) => module.AppWindow),
);

export const applicationsApp: AppDefinition = {
  id: 'applications',
  title: 'Application Manager',
  icon: 'applications',
  defaultPinned: false,
  defaultDesktop: true,
  windowKey: () => 'main',
  component: ApplicationsManager,
  defaultSize: { width: 680, height: 580 },
  minSize: { width: 320, height: 300 },
};

let multiWindowCounter = 0;

export function createInstalledAppDefinitions(
  apps: DefinitionApplication[],
): AppDefinition[] {
  return apps.map((app) => {
    const desktopId = installedAppId(app.id);
    const isMulti = app.window?.mode === 'multi';
    const isService = app.kind === 'service';
    return {
      id: desktopId,
      title: app.title,
      icon: (app.icon as IconName) || 'document',
      ...(app.iconUrl ? { iconSrc: app.iconUrl } : {}),
      defaultPinned: false,
      defaultDesktop: false,
      launchable: app.installed,
      launch: (desktop) => {
        if (isMulti) {
          desktop.openApp(desktopId, {
            instance: `w-${++multiWindowCounter}`,
          });
        } else {
          desktop.openApp(desktopId);
        }
      },
      windowKey: isMulti ? (params) => params.instance || 'main' : () => 'main',
      defaultSize: {
        width: app.window?.defaultWidth || 580,
        height: app.window?.defaultHeight || 460,
      },
      minSize: {
        width: app.window?.minWidth || 300,
        height: app.window?.minHeight || 240,
      },
      menu: (win, desktop) => [
        {
          id: 'app-actions',
          label: 'App',
          items: [
            {
              id: 'reload',
              label: 'Reload',
              action: () => triggerWindowReload(win.id),
            },
            ...(isService
              ? [
                  {
                    id: 'open-external',
                    label: 'Open in Browser',
                    action: () => openWindowExternalUrl(win.id),
                  },
                ]
              : []),
            ...(isMulti
              ? [
                  {
                    id: 'new-window',
                    label: 'New Window',
                    action: () =>
                      desktop.openApp(desktopId, {
                        instance: `w-${++multiWindowCounter}`,
                      }),
                  },
                ]
              : []),
            { separator: true },
            {
              id: 'manage',
              label: 'Application Manager…',
              action: () => desktop.openApp('applications'),
            },
          ],
        },
      ],
      component: installedAppWindowComponent,
    };
  });
}
