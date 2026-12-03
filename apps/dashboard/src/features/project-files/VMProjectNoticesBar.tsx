import { Button } from '@cofy-x/axv-nextstep';

export type VMProjectSection = 'files' | 'previews' | 'backups' | 'github';

interface VMProjectNoticesBarProps {
  section: VMProjectSection;
  windowInteractive: boolean;
  fileNotice: '' | 'recovery' | 'error';
  previewNotice: '' | 'recovery' | 'error' | 'working';
  backupNotice: '' | 'recovery' | 'error' | 'working';
  githubNotice: '' | 'error' | 'working';
  onSelectSection: (section: VMProjectSection) => void;
}

export function VMProjectNoticesBar({
  section,
  windowInteractive,
  fileNotice,
  previewNotice,
  backupNotice,
  githubNotice,
  onSelectSection,
}: VMProjectNoticesBarProps) {
  const showFile = section !== 'files' && !!fileNotice;
  const showPreview = section !== 'previews' && !!previewNotice;
  const showBackup = section !== 'backups' && !!backupNotice;
  const showGitHub = section !== 'github' && !!githubNotice;
  if (!showFile && !showPreview && !showBackup && !showGitHub) return null;

  return (
    <div className="vm-project-notices" aria-label="Project notices">
      {showFile && (
        <Button
          disabled={!windowInteractive}
          onClick={() => onSelectSection('files')}
        >
          {fileNotice === 'recovery' ? 'File Recovery' : 'File Error'}
        </Button>
      )}
      {showPreview && (
        <Button
          disabled={!windowInteractive}
          onClick={() => onSelectSection('previews')}
        >
          {previewNotice === 'recovery'
            ? 'Preview Recovery'
            : previewNotice === 'error'
              ? 'Preview Error'
              : 'Preview Status'}
        </Button>
      )}
      {showBackup && (
        <Button
          disabled={!windowInteractive}
          onClick={() => onSelectSection('backups')}
        >
          {backupNotice === 'recovery'
            ? 'Backup Recovery'
            : backupNotice === 'error'
              ? 'Backup Error'
              : 'Backup Status'}
        </Button>
      )}
      {showGitHub && (
        <Button
          disabled={!windowInteractive}
          onClick={() => onSelectSection('github')}
        >
          {githubNotice === 'error' ? 'GitHub Error' : 'GitHub Status'}
        </Button>
      )}
    </div>
  );
}
