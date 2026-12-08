import type { Dispatch, SetStateAction } from 'react';
import type { DesktopAPI } from '@cofy-x/axv-nextstep';
import type { VMProjectBinding } from '../../../shared/domains/projects/vm-api';
import { VMProjectBackups } from '../backups/VMProjectBackups';
import { VMProjectGitHub } from '../integrations/VMProjectGitHub';
import { VMProjectPreviews } from '../integrations/VMProjectPreviews';

interface VMProjectToolPanesProps {
  desktop: DesktopAPI;
  id: string;
  hostId: string;
  binding: VMProjectBinding | null;
  section: string;
  windowInteractive?: boolean;
  windowVisible?: boolean;
  dirty: boolean;
  hasRecovery: boolean;
  saving: boolean;
  onOpenFile: (path: string) => void;
  onPreviewNoticeChange: Dispatch<
    SetStateAction<'' | 'recovery' | 'error' | 'working'>
  >;
  onBackupNoticeChange: Dispatch<
    SetStateAction<'' | 'recovery' | 'error' | 'working'>
  >;
  onGitHubNoticeChange: Dispatch<SetStateAction<'' | 'error' | 'working'>>;
}

export function VMProjectToolPanes({
  desktop,
  id,
  hostId,
  binding,
  section,
  windowInteractive,
  windowVisible,
  dirty,
  hasRecovery,
  saving,
  onOpenFile,
  onPreviewNoticeChange,
  onBackupNoticeChange,
  onGitHubNoticeChange,
}: VMProjectToolPanesProps) {
  return (
    <>
      <section
        className="vm-project-pane vm-project-tool-pane"
        aria-label="Project previews view"
        hidden={section !== 'previews'}
        inert={!windowInteractive || section !== 'previews'}
      >
        <VMProjectPreviews
          desktop={desktop}
          projectId={id}
          hostId={hostId}
          binding={binding}
          active={section === 'previews'}
          interactive={!!windowInteractive && section === 'previews'}
          onNoticeChange={onPreviewNoticeChange}
        />
      </section>
      <section
        className="vm-project-pane vm-project-tool-pane"
        aria-label="Project backups view"
        hidden={section !== 'backups'}
        inert={!windowInteractive || section !== 'backups'}
      >
        <VMProjectBackups
          projectId={id}
          hostId={hostId}
          desktop={desktop}
          active={section === 'backups'}
          interactive={!!windowInteractive && section === 'backups'}
          dirty={dirty || hasRecovery || saving}
          onNoticeChange={onBackupNoticeChange}
        />
      </section>
      <section
        className="vm-project-pane vm-project-tool-pane"
        aria-label="Project GitHub view"
        hidden={section !== 'github'}
        inert={!windowInteractive || section !== 'github'}
      >
        <VMProjectGitHub
          desktop={desktop}
          projectId={id}
          hostId={hostId}
          binding={binding}
          active={section === 'github' && windowVisible !== false}
          interactive={!!windowInteractive && section === 'github'}
          onOpenFile={onOpenFile}
          onNoticeChange={onGitHubNoticeChange}
        />
      </section>
    </>
  );
}
