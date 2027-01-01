import type { RefObject } from 'react';
import { Button, PixelIcon } from '@cofy-x/axv-nextstep';
import type { ProjectFile } from '../../../shared/domains/projects/api';

export interface ProjectDirectoryListProps {
  ariaLabel: string;
  directoryRef: RefObject<HTMLElement | null>;
  entries?: ProjectFile[];
  nextCursor?: string;
  truncated?: boolean;
  loading: boolean;
  file: string;
  cursor: string;
  entryDisabled?: boolean;
  paginationDisabled?: boolean;
  showSymlinkTitle?: boolean;
  onSelectEntry: (entry: ProjectFile) => void;
  onCursorChange: (nextCursor: string) => void;
}

export function ProjectDirectoryList({
  ariaLabel,
  directoryRef,
  entries,
  nextCursor,
  truncated,
  loading,
  file,
  cursor,
  entryDisabled = false,
  paginationDisabled = false,
  showSymlinkTitle = false,
  onSelectEntry,
  onCursorChange,
}: ProjectDirectoryListProps) {
  return (
    <nav
      className="project-directory"
      aria-label={ariaLabel}
      ref={directoryRef}
      tabIndex={-1}
    >
      <ul>
        {entries?.map((entry) => (
          <li key={entry.path}>
            <button
              className={entry.path === file ? 'is-selected' : ''}
              aria-current={entry.path === file ? 'true' : undefined}
              title={
                showSymlinkTitle
                  ? entry.kind === 'symlink'
                    ? `${entry.name} (symlink)`
                    : entry.name
                  : undefined
              }
              disabled={entryDisabled || entry.kind === 'symlink'}
              onClick={(event) => {
                event.currentTarget.focus({ preventScroll: true });
                onSelectEntry(entry);
              }}
            >
              <PixelIcon
                size={16}
                name={entry.kind === 'folder' ? 'folder' : 'document'}
              />
              <span>
                {entry.name}
                {entry.kind === 'symlink' && ' (symlink)'}
              </span>
            </button>
          </li>
        ))}
      </ul>
      {loading && <p role="status">Loading directory…</p>}
      {entries?.length === 0 && <p>This directory is empty.</p>}
      <div className="project-pagination">
        {cursor && (
          <Button
            disabled={paginationDisabled}
            onClick={() => onCursorChange('')}
          >
            First page
          </Button>
        )}
        {nextCursor && (
          <Button
            disabled={paginationDisabled}
            onClick={() => onCursorChange(nextCursor)}
          >
            Next page
          </Button>
        )}
        {truncated && !nextCursor && <p>Directory limit reached.</p>}
      </div>
    </nav>
  );
}
