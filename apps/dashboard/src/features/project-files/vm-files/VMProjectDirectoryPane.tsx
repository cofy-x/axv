import type { RefObject } from 'react';
import type {
  VMProjectBinding,
  vmProjectsAPI,
} from '../../../shared/domains/projects/vm-api';
import { ProjectDirectoryList } from '../shared/ProjectDirectoryList';

type VMProjectFileListing = Awaited<ReturnType<typeof vmProjectsAPI.files>>;

export interface VMProjectDirectoryPaneProps {
  directoryRef: RefObject<HTMLElement | null>;
  binding: VMProjectBinding | null;
  pendingRecovery: boolean;
  listingData?: VMProjectFileListing | null;
  listingError?: string;
  folder: string;
  file: string;
  cursor: string;
  interactive: boolean;
  saving: boolean;
  composing: boolean;
  onNavigate: (path: string, nextFile?: string) => void;
  onCursorChange: (nextCursor: string) => void;
}

export function VMProjectDirectoryPane({
  directoryRef,
  binding,
  pendingRecovery,
  listingData,
  listingError,
  folder,
  file,
  cursor,
  interactive,
  saving,
  composing,
  onNavigate,
  onCursorChange,
}: VMProjectDirectoryPaneProps) {
  return (
    <ProjectDirectoryList
      ariaLabel="VM project directory"
      directoryRef={directoryRef}
      folder={folder}
      entries={listingData?.entries}
      nextCursor={listingData?.nextCursor}
      truncated={listingData?.truncated}
      loading={!!binding && !pendingRecovery && !listingData && !listingError}
      file={file}
      cursor={cursor}
      entryDisabled={!interactive || saving || composing}
      paginationDisabled={!interactive}
      onNavigateFolder={(path) => onNavigate(path)}
      onSelectEntry={(entry) =>
        onNavigate(
          entry.kind === 'folder' ? entry.path : folder,
          entry.kind === 'file' ? entry.path : '',
        )
      }
      onCursorChange={onCursorChange}
    />
  );
}
