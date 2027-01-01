import { useEffect, useState } from 'react';
import type { RefObject } from 'react';
import { Button, PixelIcon } from '@cofy-x/axv-nextstep';
import type { ProjectFile } from '../../../shared/domains/projects/api';

const DEFAULT_PAGE_SIZE = 100;

export interface ProjectDirectoryListProps {
  ariaLabel: string;
  directoryRef: RefObject<HTMLElement | null>;
  folder: string;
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
  onNavigateFolder: (path: string) => void;
  onCursorChange: (nextCursor: string) => void;
}

export function ProjectDirectoryList({
  ariaLabel,
  directoryRef,
  folder,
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
  onNavigateFolder,
  onCursorChange,
}: ProjectDirectoryListProps) {
  const [filter, setFilter] = useState('');
  useEffect(() => {
    setFilter('');
  }, [folder, cursor]);

  const segments = folder ? folder.split('/').filter(Boolean) : [];
  const normalizedFilter = filter.trim().toLowerCase();
  const showFilter = (entries?.length ?? 0) > 10 || filter.length > 0;
  const visibleEntries = normalizedFilter
    ? entries?.filter((entry) =>
        entry.name.toLowerCase().includes(normalizedFilter),
      )
    : entries;

  const cursorOffset = cursor ? Number(cursor) : 0;
  const hasPrevious = Number.isInteger(cursorOffset) && cursorOffset > 0;
  const previousOffset = Math.max(0, cursorOffset - DEFAULT_PAGE_SIZE);

  return (
    <nav
      className="project-directory"
      aria-label={ariaLabel}
      ref={directoryRef}
      tabIndex={-1}
    >
      {segments.length > 0 && (
        <div
          className="project-breadcrumbs"
          role="group"
          aria-label="Folder path"
        >
          <button
            type="button"
            disabled={entryDisabled}
            onClick={() => onNavigateFolder('')}
          >
            Root
          </button>
          {segments.map((segment, index) => {
            const segmentPath = segments.slice(0, index + 1).join('/');
            const current = index === segments.length - 1;
            return (
              <span key={segmentPath} className="project-breadcrumb-segment">
                <span aria-hidden="true">/</span>
                <button
                  type="button"
                  disabled={entryDisabled || current}
                  aria-current={current ? 'page' : undefined}
                  onClick={() => onNavigateFolder(segmentPath)}
                >
                  {segment}
                </button>
              </span>
            );
          })}
        </div>
      )}
      {showFilter && (
        <div className="project-directory-filter">
          <input
            type="search"
            className="ns-input"
            aria-label="Filter files"
            placeholder={cursor || nextCursor ? 'Filter this page…' : 'Filter…'}
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
          />
        </div>
      )}
      <ul>
        {visibleEntries?.map((entry) => (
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
      {!loading &&
        entries &&
        entries.length > 0 &&
        visibleEntries?.length === 0 && <p>No matching entries.</p>}
      <div className="project-pagination">
        {cursor && (
          <Button
            disabled={paginationDisabled}
            onClick={() => onCursorChange('')}
          >
            First page
          </Button>
        )}
        {hasPrevious && (
          <Button
            disabled={paginationDisabled}
            onClick={() =>
              onCursorChange(previousOffset === 0 ? '' : String(previousOffset))
            }
          >
            Previous page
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
