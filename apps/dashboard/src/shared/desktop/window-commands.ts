import type { MenuItem } from '@cofy-x/axv-nextstep';

export type WindowCommand =
  | 'terminal:new-session'
  | 'terminal:copy'
  | 'terminal:paste'
  | 'terminal:paste-text'
  | 'terminal:clear'
  | 'terminal:interrupt'
  | 'terminal:details'
  | 'terminal:zoom-in'
  | 'terminal:zoom-out'
  | 'terminal:zoom-reset'
  | 'guest-terminal:reconnect'
  | 'guest-terminal:end'
  | 'codex:copy'
  | 'codex:paste'
  | 'codex:paste-text'
  | 'codex:clear'
  | 'codex:interrupt'
  | 'codex:reconnect'
  | 'codex:continue'
  | 'codex:open-running'
  | 'codex:details'
  | 'codex:rename'
  | 'codex:archive'
  | 'codex:unarchive'
  | 'codex:terminal'
  | 'codex:project-files'
  | 'codex:tasks'
  | 'codex:new-session'
  | 'codex:new-in-folder'
  | 'codex:refresh'
  | 'machines:new'
  | 'machines:refresh'
  | `machines:view:${'machines' | 'volumes' | 'images' | 'operations'}`
  | `machines:${'start' | 'stop' | 'restart' | 'force-stop' | 'delete' | 'terminal' | 'inspect'}:${string}`
  | 'codex:end';

export type WindowCommandHandler = () => Promise<boolean>;

type RegisteredCommand = { handler: WindowCommandHandler; enabled: boolean };

/** Each desktop instance owns a command registry, scoped to live window IDs. */
export function createWindowCommands() {
  const windows = new Map<string, Map<WindowCommand, RegisteredCommand>>();
  const listeners = new Set<() => void>();
  let version = 0;

  function notify() {
    version += 1;
    for (const listener of listeners) listener();
  }

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => version,
    canExecute(windowId: string, command: WindowCommand) {
      return windows.get(windowId)?.get(command)?.enabled ?? false;
    },
    register(
      windowId: string,
      command: WindowCommand,
      handler: WindowCommandHandler,
      enabled = true,
    ) {
      const handlers =
        windows.get(windowId) ?? new Map<WindowCommand, RegisteredCommand>();
      windows.set(windowId, handlers);
      const entry = { handler, enabled };
      handlers.set(command, entry);
      notify();
      return () => {
        if (handlers.get(command) !== entry) return;
        handlers.delete(command);
        if (!handlers.size) windows.delete(windowId);
        notify();
      };
    },
    async execute(windowId: string, command: WindowCommand): Promise<boolean> {
      const entry = windows.get(windowId)?.get(command);
      return entry?.enabled ? entry.handler() : false;
    },
  };
}

export type WindowCommands = ReturnType<typeof createWindowCommands>;

export function bindWindowCommandMenu(
  commands: WindowCommands,
  windowId: string,
  { includeId = false } = {},
) {
  return (
    label: string,
    id: WindowCommand,
    onError?: (error: unknown) => void | Promise<void>,
  ): MenuItem => ({
    ...(includeId ? { id } : {}),
    label,
    disabled: !commands.canExecute(windowId, id),
    action: () => {
      const result = commands.execute(windowId, id);
      if (onError) void result.catch(onError);
    },
  });
}
