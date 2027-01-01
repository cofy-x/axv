import { lazy, Suspense, useEffect, useState } from 'react';
import type { DesktopAPI } from '@cofy-x/axv-nextstep';
import { useDraftNamespace } from '../../../shared/drafts/context';
import type { VMProjectBinding } from '../../../shared/domains/projects/vm-api';

const VMProjectBackups = lazy(() =>
  import('../backups/VMProjectBackups').then((module) => ({
    default: module.VMProjectBackups,
  })),
);
const VMProjectGitHub = lazy(() =>
  import('../integrations/VMProjectGitHub').then((module) => ({
    default: module.VMProjectGitHub,
  })),
);
const VMProjectPreviews = lazy(() =>
  import('../integrations/VMProjectPreviews').then((module) => ({
    default: module.VMProjectPreviews,
  })),
);

function hasRecoveryRecord(key: string) {
  try {
    return localStorage.getItem(key) !== null;
  } catch {
    // Mount when storage access fails so blocked recovery notices surface.
    return true;
  }
}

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
  onPreviewNoticeChange: (
    notice: '' | 'recovery' | 'error' | 'working',
  ) => void;
  onBackupNoticeChange: (notice: '' | 'recovery' | 'error' | 'working') => void;
  onGitHubNoticeChange: (notice: '' | 'error' | 'working') => void;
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
  const { databaseId, clientId } = useDraftNamespace();
  const previewRecoveryKey = JSON.stringify([
    'axv-project-preview',
    databaseId,
    clientId,
    hostId,
    id,
  ]);
  const backupRecoveryKey = JSON.stringify([
    'axv-project-backup-request',
    databaseId,
    clientId,
    hostId,
    id,
  ]);
  const [mountedTabs, setMountedTabs] = useState<
    Record<'previews' | 'backups' | 'github', boolean>
  >(() => ({
    previews: section === 'previews' || hasRecoveryRecord(previewRecoveryKey),
    backups: section === 'backups' || hasRecoveryRecord(backupRecoveryKey),
    github: section === 'github',
  }));

  useEffect(() => {
    const needPreviews =
      section === 'previews' || hasRecoveryRecord(previewRecoveryKey);
    const needBackups =
      section === 'backups' || hasRecoveryRecord(backupRecoveryKey);
    const needGitHub = section === 'github';
    setMountedTabs((current) => {
      const nextPreviews = current.previews || needPreviews;
      const nextBackups = current.backups || needBackups;
      const nextGitHub = current.github || needGitHub;
      if (
        nextPreviews === current.previews &&
        nextBackups === current.backups &&
        nextGitHub === current.github
      )
        return current;
      return {
        previews: nextPreviews,
        backups: nextBackups,
        github: nextGitHub,
      };
    });
  }, [section, previewRecoveryKey, backupRecoveryKey]);

  const visible = windowVisible !== false;

  return (
    <>
      <section
        className="vm-project-pane vm-project-tool-pane"
        aria-label="Project previews view"
        hidden={section !== 'previews'}
        inert={!windowInteractive || section !== 'previews'}
      >
        {mountedTabs.previews && (
          <Suspense fallback={<p role="status">Loading previews…</p>}>
            <VMProjectPreviews
              desktop={desktop}
              projectId={id}
              hostId={hostId}
              binding={binding}
              active={section === 'previews' && visible}
              interactive={!!windowInteractive && section === 'previews'}
              onNoticeChange={onPreviewNoticeChange}
            />
          </Suspense>
        )}
      </section>
      <section
        className="vm-project-pane vm-project-tool-pane"
        aria-label="Project backups view"
        hidden={section !== 'backups'}
        inert={!windowInteractive || section !== 'backups'}
      >
        {mountedTabs.backups && (
          <Suspense fallback={<p role="status">Loading backups…</p>}>
            <VMProjectBackups
              projectId={id}
              hostId={hostId}
              desktop={desktop}
              active={section === 'backups' && visible}
              interactive={!!windowInteractive && section === 'backups'}
              dirty={dirty || hasRecovery || saving}
              onNoticeChange={onBackupNoticeChange}
            />
          </Suspense>
        )}
      </section>
      <section
        className="vm-project-pane vm-project-tool-pane"
        aria-label="Project GitHub view"
        hidden={section !== 'github'}
        inert={!windowInteractive || section !== 'github'}
      >
        {mountedTabs.github && (
          <Suspense fallback={<p role="status">Loading GitHub…</p>}>
            <VMProjectGitHub
              desktop={desktop}
              projectId={id}
              hostId={hostId}
              binding={binding}
              active={section === 'github' && visible}
              interactive={!!windowInteractive && section === 'github'}
              onOpenFile={onOpenFile}
              onNoticeChange={onGitHubNoticeChange}
            />
          </Suspense>
        )}
      </section>
    </>
  );
}
