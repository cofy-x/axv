import { codexSessions } from '../../../shared/domains/codex/session-api';
import { useState } from 'react';
import type { MutableRefObject } from 'react';
import type { DesktopAPI } from '@cofy-x/axv-nextstep';
import {
  guestTerminalRequests,
  openGuestTerminal,
} from '../../../shared/domains/machines/open-terminal';
import {
  openCodexNewVMSession,
  openCodexSession,
} from '../../../shared/desktop/app-launchers';
import { vmCodexAPI } from '../../../shared/domains/codex/vm-api';
import type { VMProjectBinding } from '../../../shared/domains/projects/vm-api';

interface UseVMProjectLaunchersOptions {
  desktop: DesktopAPI;
  binding: VMProjectBinding | null;
  project?: { name: string; root?: string };
  folder: string;
  mounted: MutableRefObject<boolean>;
  onFeedback: (feedback: { kind: 'action'; message: string } | null) => void;
}

const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

export function useVMProjectLaunchers({
  desktop,
  binding,
  project,
  folder,
  mounted,
  onFeedback,
}: UseVMProjectLaunchersOptions) {
  const [openingTerminal, setOpeningTerminal] = useState(false);
  const [openingCodex, setOpeningCodex] = useState(false);

  const openProjectCodex = async () => {
    if (!binding || openingCodex) return;
    setOpeningCodex(true);
    onFeedback(null);
    const relativePath = [project?.root, folder].filter(Boolean).join('/');
    const target = {
      hostId: binding.hostId,
      machineId: binding.machineId,
      machineName: project?.name || binding.machineId,
    };
    try {
      const info = await vmCodexAPI.info(target);
      if (!mounted.current) return;
      if (!info.ready) {
        openCodexNewVMSession(desktop, {
          hostId: binding.hostId,
          machineId: binding.machineId,
          projectPath: relativePath,
        });
        return;
      }
      const session = await codexSessions(target).create(
        crypto.randomUUID(),
        relativePath ? `/projects/${relativePath}` : undefined,
      );
      if (mounted.current) openCodexSession(desktop, session);
    } catch {
      if (mounted.current) {
        openCodexNewVMSession(desktop, {
          hostId: binding.hostId,
          machineId: binding.machineId,
          projectPath: relativePath,
        });
      }
    } finally {
      if (mounted.current) setOpeningCodex(false);
    }
  };

  const openProjectTerminal = async () => {
    if (!binding || openingTerminal) return;
    setOpeningTerminal(true);
    onFeedback(null);
    try {
      const directory =
        [project?.root, folder].filter(Boolean).join('/') || undefined;
      const session = await guestTerminalRequests.execute(
        binding.machineId,
        binding.hostId,
        directory,
      );
      if (mounted.current) {
        openGuestTerminal(
          desktop,
          {
            id: binding.machineId,
            hostId: binding.hostId,
            spec: { name: project?.name || binding.machineId },
          },
          session,
        );
      }
    } catch (err) {
      if (mounted.current) {
        onFeedback({ kind: 'action', message: errorMessage(err) });
      }
    } finally {
      if (mounted.current) setOpeningTerminal(false);
    }
  };

  return {
    openingTerminal,
    openingCodex,
    openProjectCodex,
    openProjectTerminal,
  };
}
