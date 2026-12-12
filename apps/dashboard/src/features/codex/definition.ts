import type { AppDefinition, MenuItem } from '@cofy-x/axv-nextstep';
import type {
  WindowCommand,
  WindowCommands,
} from '../../shared/desktop/window-commands';
import { openCodexEnvironment } from '../../shared/desktop/app-launchers';
import { CodexApp } from './CodexApp';
import { codexEditMenu, codexSessionMenu } from './menus';
import { deferWindow } from '../../shared/desktop/defer-window';
import { runCommand } from '../../shared/desktop/dialogs';

const CodexEnvironment = deferWindow(() =>
  import('./CodexEnvironment').then((module) => module.CodexEnvironment),
);

export const codexEnvironmentApp: AppDefinition = {
  id: 'codex-environment',
  title: 'Codex Environment',
  icon: 'sliders',
  kind: 'panel',
  launchable: false,
  component: CodexEnvironment,
  windowKey: () => 'main',
  defaultSize: { width: 430, height: 380 },
  minSize: { width: 300, height: 240 },
};

export function createCodexApp(commands: WindowCommands): AppDefinition {
  return {
    id: 'codex',
    title: 'Codex',
    icon: 'companion',
    component: CodexApp,
    windowKey: (params) =>
      params.sessionId && params.runId
        ? params.target === 'vm' && params.machineId
          ? `vm:${params.hostId || ''}:${params.machineId}:${params.sessionId}:${params.runId}`
          : `${params.sessionId}:${params.runId}`
        : 'manager',
    overviewReference: ({ params }) =>
      params.sessionId && params.runId
        ? `Run ${params.runId.slice(0, 8)}`
        : undefined,
    launch: (desktop) => {
      desktop.openApp('codex');
    },
    defaultSize: { width: 820, height: 580 },
    minSize: { width: 360, height: 320 },
    menu: (window, desktop) => {
      const isRun = !!(window.params.sessionId && window.params.runId);
      const command = (label: string, id: WindowCommand): MenuItem => ({
        id,
        label,
        disabled: !commands.canExecute(window.id, id),
        action: () => {
          void commands.execute(window.id, id);
        },
      });
      return [
        {
          id: 'file',
          label: 'Sessions',
          items: [
            ...(!isRun
              ? [
                  command('New Session', 'codex:new-session'),
                  command('New in Folder', 'codex:new-in-folder'),
                  command('Refresh', 'codex:refresh'),
                  { separator: true },
                ]
              : []),
            {
              label: 'All Sessions',
              checked: !isRun,
              action: () => {
                desktop.openApp('codex');
              },
            },
            {
              label: 'Environment',
              action: () => {
                openCodexEnvironment(desktop);
              },
            },
          ],
        },
        ...(isRun
          ? [
              {
                id: 'edit',
                label: 'Terminal',
                items: codexEditMenu(commands, window.id),
              },
              {
                id: 'session',
                label: 'Session',
                items: codexSessionMenu(commands, window.id),
              },
              {
                id: 'project',
                label: 'Project',
                items: (
                  [
                    ['Project Files', 'codex:project-files'],
                    ['Host Terminal', 'codex:terminal'],
                  ] as const
                ).map(([label, id]) => ({
                  id,
                  label,
                  disabled: !commands.canExecute(window.id, id),
                  action: () => {
                    void runCommand(desktop, async () => {
                      await commands.execute(window.id, id);
                    });
                  },
                })),
              },
            ]
          : []),
      ];
    },
  };
}
