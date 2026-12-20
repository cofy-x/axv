import { useRef, useState, useSyncExternalStore } from 'react';
import type { MutableRefObject } from 'react';
import type { DesktopAPI } from '@cofy-x/axv-nextstep';
import { computeStore } from '../../../shared/domains/machines/compute-store';
import {
  openFolderCodex,
  openFolderTerminal,
  useVMFolderWindow,
} from '../../../shared/desktop/vm-project-navigation';
import type {
  VMProject,
  VMProjectBinding,
} from '../../../shared/domains/projects/vm-api';

interface UseVMProjectLaunchersOptions {
  desktop: DesktopAPI;
  windowId: string;
  binding: VMProjectBinding | null;
  project?: VMProject;
  folder: string;
  mounted: MutableRefObject<boolean>;
  onFeedback: (feedback: { kind: 'action'; message: string } | null) => void;
}

export function useVMProjectLaunchers({
  desktop,
  windowId,
  binding,
  project,
  folder,
  mounted,
  onFeedback,
}: UseVMProjectLaunchersOptions) {
  const [opening, setOpening] = useState<'terminal' | 'codex'>();
  const inventory = useSyncExternalStore(
    computeStore.subscribeDesktop,
    computeStore.getDesktopSnapshot,
  );
  const machineName = inventory.machines.find(
    (machine) =>
      machine.id === binding?.machineId && machine.hostId === binding.hostId,
  )?.spec.name;
  const directory = [project?.root, folder].filter(Boolean).join('/');
  const target =
    binding && project
      ? {
          ...binding,
          binding,
          machineName,
          projectPath: directory ? '/projects/' + directory : '/projects',
        }
      : undefined;
  useVMFolderWindow(desktop, windowId, target);

  const location = useRef({ binding, directory });
  location.current = { binding, directory };
  const open = async (app: 'terminal' | 'codex', create = false) => {
    if (!target || opening) return;
    const isCurrent = () =>
      mounted.current &&
      location.current.binding === binding &&
      location.current.directory === directory;
    setOpening(app);
    onFeedback(null);
    try {
      const launch = app === 'terminal' ? openFolderTerminal : openFolderCodex;
      await launch(desktop, target, { create, isCurrent });
    } catch (err) {
      if (isCurrent())
        onFeedback({
          kind: 'action',
          message: err instanceof Error ? err.message : String(err),
        });
    } finally {
      if (mounted.current) setOpening(undefined);
    }
  };
  return { machineName, projectPath: target?.projectPath, opening, open };
}
