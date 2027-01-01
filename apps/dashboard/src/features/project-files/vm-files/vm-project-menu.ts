import type { DesktopAPI } from '@cofy-x/axv-nextstep';
import type { VMProjectBinding } from '../../../shared/domains/projects/vm-api';

interface OpenVMProjectMoreMenuOptions {
  desktop: DesktopAPI;
  ownerWindowId: string;
  rect: DOMRect;
  menuTitle: string;
  target: VMProjectBinding | null;
  generation: number;
  path: string;
  unavailable: boolean;
  saving: boolean;
  composing: boolean;
  interactive: boolean;
  hasPendingRecovery: boolean;
  blockedRecovery: boolean;
  isMounted: () => boolean;
  ownsLocation: (
    binding: VMProjectBinding | null,
    generation: number,
  ) => boolean;
  opening: boolean;
  onNewSession: (app: 'terminal' | 'codex') => void;
  onCreate: (kind: 'file' | 'folder') => void;
  onDownloadDraft: (
    binding: VMProjectBinding | null,
    path: string,
    generation: number,
  ) => void;
  onReconnect: (binding: VMProjectBinding | null, generation: number) => void;
}

export function openVMProjectMoreMenu({
  desktop,
  ownerWindowId,
  rect,
  menuTitle,
  target,
  generation,
  path,
  unavailable,
  saving,
  composing,
  interactive,
  hasPendingRecovery,
  blockedRecovery,
  isMounted,
  ownsLocation,
  opening,
  onNewSession,
  onCreate,
  onDownloadDraft,
  onReconnect,
}: OpenVMProjectMoreMenuOptions) {
  desktop.contextMenu(
    [
      ...(['file', 'folder'] as const).map((kind) => ({
        label: kind === 'file' ? 'New File' : 'New Folder',
        disabled: unavailable || saving || composing || !interactive,
        action: () => {
          if (ownsLocation(target, generation)) onCreate(kind);
        },
      })),
      ...(['terminal', 'codex'] as const).map((app) => ({
        label: app === 'terminal' ? 'New Terminal' : 'New Codex Session',
        disabled:
          unavailable || opening || !target || !interactive || composing,
        action: () => {
          if (ownsLocation(target, generation)) onNewSession(app);
        },
      })),
      { separator: true },
      {
        label: 'Download Draft',
        description: path || undefined,
        disabled:
          !interactive ||
          !path ||
          composing ||
          hasPendingRecovery ||
          blockedRecovery,
        action: () => onDownloadDraft(target, path, generation),
      },
      {
        label: 'Reconnect',
        disabled: !interactive || saving || composing,
        action: () => onReconnect(target, generation),
      },
      { separator: true },
      {
        label: 'Projects',
        action: () => {
          if (isMounted()) desktop.openApp('project-files');
        },
      },
    ],
    { x: rect.left, y: rect.bottom },
    { title: menuTitle, ownerWindowId },
  );
}
