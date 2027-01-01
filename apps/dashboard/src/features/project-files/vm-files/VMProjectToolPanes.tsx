import { lazy, Suspense, useEffect, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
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
  const { databaseId, clientId } = useDraftNamespace();
  const [mountedTabs, setMountedTabs] = useState<
    Record<'previews' | 'backups' | 'github', boolean>
  >(() => ({
    previews:
      section === 'previews' ||
      hasRecoveryRecord(
        JSON.stringify([
          'axv-project-preview',
          databaseId,
          clientId,
          hostId,
          id,
        ]),
      ),
    backups:
      section === 'backups' ||
      hasRecoveryRecord(
        JSON.stringify([
          'axv-project-backup-request',
          databaseId,
          clientId,
          hostId,
          id,
        ]),
      ),
    github: section === 'github',
  }));

  useEffect(() => {
    if (section === 'previews' || section === 'backups' || section === 'github')
      setMountedTabs((current) =>
        current[section] ? current : { ...current, [section]: true },
      );
  }, [section]);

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
