import './project-files.css';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, IconButton, StatusBar } from '@cofy-x/axv-nextstep';
import type { AppWindowProps } from '@cofy-x/axv-nextstep';
import { useDesktopResource as useResource } from '../../shared/api/useDesktopResource';
import { isMarkdownFilename } from './markdown-filename';
import { CodeEditor, preloadCodeEditor } from '../../shared/code-editor';
import { projectsAPI } from '../../shared/domains/projects/api';
import { projectFileLocation } from './navigation';
import { HostProjectToolbar } from './HostProjectToolbar';
import {
  MarkdownFilePreview,
  preloadMarkdownPreview,
} from './shared/MarkdownFilePreview';
import { ProjectDirectoryList } from './shared/ProjectDirectoryList';
import { useCompactPaneFocus } from './shared/useCompactPaneFocus';
import { useMountedRef } from './shared/useMountedRef';
import { useStickyListing } from './shared/useStickyListing';

export function HostProjectFiles({
  window,
  desktop,
  interactive,
}: AppWindowProps) {
  const id = window.params.projectId;
  const initialLocation = projectFileLocation(window.params.file);
  const folder =
    typeof window.viewState.folder === 'string'
      ? window.viewState.folder
      : initialLocation.folder;
  const file =
    typeof window.viewState.file === 'string'
      ? window.viewState.file
      : initialLocation.file;
  const cursor =
    typeof window.viewState.cursor === 'string' ? window.viewState.cursor : '';
  const reading =
    typeof window.viewState.reading === 'boolean'
      ? window.viewState.reading
      : !!file;
  const directory = useRef<HTMLElement>(null);
  const preview = useRef<HTMLElement>(null);
  const returnToDirectory = useRef(false);
  const mounted = useMountedRef();
  const downloadPending = useRef(false);
  const [refresh, setRefresh] = useState(0);
  const [raw, setRaw] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState('');
  const markdown = isMarkdownFilename(file);
  const showMarkdown = markdown && !raw;
  const load = useCallback(
    (signal: AbortSignal) => projectsAPI.files(id, folder, cursor, signal),
    [id, folder, cursor],
  );
  const listingTarget = `${id}:${folder}:${cursor}`;
  const listing = useResource(`${listingTarget}:${refresh}`, load, {
    keepPreviousData: true,
  });
  const listingData = useStickyListing(listingTarget, listing.data);
  const read = useCallback(
    (signal: AbortSignal) =>
      file ? projectsAPI.read(id, file, signal) : Promise.resolve(null),
    [id, file],
  );
  const content = useResource(`${id}:${file}:${refresh}`, read);
  const navigate = (path: string) =>
    desktop.updateWindowState(window.id, {
      folder: path,
      file: '',
      cursor: '',
      reading: false,
    });
  const selected = content.data;

  useEffect(() => {
    setRaw(false);
  }, [file]);

  useEffect(() => {
    if (!file) return;
    if (showMarkdown) preloadMarkdownPreview();
    else preloadCodeEditor(file);
  }, [file, showMarkdown]);

  useCompactPaneFocus({
    interactive: !!interactive,
    reading,
    file,
    directory,
    preview,
    returnToDirectory,
    trackPreviewLocation: true,
  });

  async function download(path: string) {
    if (!mounted.current || !path || downloadPending.current) return;
    downloadPending.current = true;
    setDownloading(true);
    setError('');
    try {
      await projectsAPI.download(id, path);
    } catch (error) {
      if (mounted.current)
        setError(error instanceof Error ? error.message : String(error));
    } finally {
      downloadPending.current = false;
      if (mounted.current) setDownloading(false);
    }
  }

  return (
    <div className="project-browser">
      <HostProjectToolbar
        desktop={desktop}
        windowId={window.id}
        projectId={id}
        project={listingData?.project}
        folder={folder}
        file={file}
        downloading={downloading}
        mounted={mounted}
        onNavigateUp={() => navigate(folder.split('/').slice(0, -1).join('/'))}
        onRefresh={() => setRefresh((value) => value + 1)}
        onDownload={(path) => void download(path)}
      />
      {(error || listing.error) && (
        <p className="project-error" role="alert">
          {error || listing.error}
        </p>
      )}
      {downloading && (
        <p className="project-feedback" role="status">
          Downloading…
        </p>
      )}
      <div className={`project-content${reading ? ' is-reading' : ''}`}>
        <ProjectDirectoryList
          ariaLabel="Project directory"
          directoryRef={directory}
          folder={folder}
          entries={listingData?.entries}
          nextCursor={listingData?.nextCursor}
          truncated={listingData?.truncated}
          loading={!listingData && !listing.error}
          file={file}
          cursor={cursor}
          showSymlinkTitle
          onNavigateFolder={navigate}
          onSelectEntry={(entry) => {
            setError('');
            if (entry.kind === 'folder') navigate(entry.path);
            else
              desktop.updateWindowState(window.id, {
                file: entry.path,
                reading: true,
              });
          }}
          onCursorChange={(nextCursor) =>
            desktop.updateWindowState(window.id, { cursor: nextCursor })
          }
        />
        <section
          className={`project-preview host-project-preview${selected && !showMarkdown ? ' project-code-preview' : ''}`}
          aria-label="Project file preview"
          ref={preview}
          tabIndex={0}
        >
          {!file ? (
            <p>Select a file to preview. Originals stay in the host folder.</p>
          ) : (
            <>
              <div
                className={`project-preview-heading${markdown ? '' : ' project-source-heading'}`}
              >
                <IconButton
                  icon="back"
                  label="Back"
                  title="Back to files"
                  className="project-back"
                  onClick={(event) => {
                    event.currentTarget.focus({ preventScroll: true });
                    returnToDirectory.current = true;
                    desktop.updateWindowState(window.id, { reading: false });
                  }}
                />
                <code title={file}>{file.split('/').at(-1)}</code>
                {markdown && (
                  <Button onClick={() => setRaw((value) => !value)}>
                    {raw ? 'Preview' : 'Source'}
                  </Button>
                )}
              </div>
              {content.error ? (
                <>
                  <p role="alert">{content.error}</p>
                  <Button
                    disabled={downloading}
                    onClick={() => void download(file)}
                  >
                    {downloading ? 'Downloading…' : 'Download'}
                  </Button>
                </>
              ) : !selected ? (
                <p role="status">Loading file…</p>
              ) : showMarkdown ? (
                <MarkdownFilePreview content={selected.content} />
              ) : (
                <CodeEditor
                  documentId={`${id}:${file}`}
                  filename={file}
                  label="Project file source"
                  value={selected.content}
                  readOnly
                  disabled={!interactive}
                />
              )}
            </>
          )}
        </section>
      </div>
      <StatusBar className="host-project-status">
        <span title={file || folder}>{file || folder || 'Project root'}</span>
        {selected && (
          <span>Read-only · {selected.size.toLocaleString()} bytes</span>
        )}
      </StatusBar>
    </div>
  );
}
