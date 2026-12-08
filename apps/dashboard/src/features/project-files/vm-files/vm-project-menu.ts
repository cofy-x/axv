import type { DesktopAPI } from '@cofy-x/axv-nextstep';
import type { VMProjectBinding } from '../../../shared/domains/projects/vm-api';

interface OpenVMProjectMoreMenuOptions {
  desktop: DesktopAPI;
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
    { title: menuTitle },
  );
}
