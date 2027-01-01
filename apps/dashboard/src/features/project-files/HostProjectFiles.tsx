import './project-files.css';
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import type { ComponentType } from 'react';
import { Button, IconButton, PixelIcon, StatusBar } from '@cofy-x/axv-nextstep';
import type { AppWindowProps } from '@cofy-x/axv-nextstep';
import { canTransferWindowFocus } from '../../shared/desktop/focus-transfer';
import { useDesktopResource as useResource } from '../../shared/api/useDesktopResource';
import { isMarkdownFilename } from './markdown-filename';
import type { MarkdownPreviewProps } from '../../shared/markdown';
import { CodeEditor, preloadCodeEditor } from '../../shared/code-editor';
import { projectsAPI } from '../../shared/domains/projects/api';
import {
  openCodexHostFolder,
  openTerminalWindow,
  openWorkflows,
} from '../../shared/desktop/app-launchers';
import { projectFileLocation } from './navigation';
import { useStickyListing } from './shared/useStickyListing';

function MarkdownPreviewUnavailable() {
  return (
    <p role="alert">
      Markdown preview could not load. Choose Source to read this file.
    </p>
  );
}

const loadMarkdown = () =>
  import('../../shared/markdown').then(
    ({ MarkdownPreview }) => ({ default: MarkdownPreview }),
    () => ({ default: MarkdownPreviewUnavailable }),
  );
const MarkdownPreview = lazy<ComponentType<MarkdownPreviewProps>>(loadMarkdown);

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
  const previewFocusLocation = useRef<string | null>(null);
  const returnToDirectory = useRef(false);
  const mounted = useRef(false);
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
    if (showMarkdown) void loadMarkdown();
    else preloadCodeEditor(file);
  }, [file, showMarkdown]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (!reading) previewFocusLocation.current = null;
    if (!interactive) return;
    if (
      reading &&
      previewFocusLocation.current !== file &&
      directory.current?.getClientRects().length === 0 &&
      canTransferWindowFocus(preview.current, directory.current)
    ) {
      previewFocusLocation.current = file;
      preview.current?.focus({ preventScroll: true });
    } else if (!reading && returnToDirectory.current) {
      const selected = directory.current?.querySelector<HTMLButtonElement>(
        '[aria-current="true"]',
      );
      const destination = selected || directory.current;
      if (canTransferWindowFocus(destination, preview.current)) {
        returnToDirectory.current = false;
        destination?.focus({ preventScroll: true });
      }
    }
  }, [reading, file, interactive]);

  useEffect(() => {
    const surface = directory.current?.parentElement;
    if (!interactive || !surface) return;
    let compact = directory.current?.getClientRects().length === 0;
    const observer = new ResizeObserver(() => {
      const next = directory.current?.getClientRects().length === 0;
      if (
        next &&
        !compact &&
        reading &&
        canTransferWindowFocus(preview.current, directory.current)
      ) {
        previewFocusLocation.current = file;
        preview.current?.focus({ preventScroll: true });
      }
      compact = next;
    });
    observer.observe(surface);
    return () => observer.disconnect();
  }, [interactive, reading, file]);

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
      <div className="app-toolbar host-project-toolbar">
        <div
          className="project-browser-navigation"
          role="group"
          aria-label="Project navigation"
        >
          <IconButton
            icon="up"
            label="Up"
            disabled={!folder}
            onClick={() => navigate(folder.split('/').slice(0, -1).join('/'))}
          />
          <IconButton
            icon="refresh"
            label="Refresh"
            onClick={() => setRefresh((value) => value + 1)}
          />
        </div>
        <details className="project-location">
          <summary className="ns-disclosure" title={folder || 'Project root'}>
            <strong>Host</strong>
            <PixelIcon name="folder" size={16} />
            <span>{folder || 'Project root'}</span>
            <span className="visually-hidden">Project details</span>
          </summary>
          <dl className="info-list">
            {listingData && (
              <>
                <dt>Project name</dt>
                <dd>{listingData.project.name}</dd>
              </>
            )}
            <dt>Project directory</dt>
            <dd>
              <code>{listingData?.project.rootPath || 'Loading project…'}</code>
            </dd>
            <dt>Current folder</dt>
            <dd>
              <code>{folder || 'Project root'}</code>
            </dd>
            <dt>Registered project</dt>
            <dd>
              <code>{id}</code>
            </dd>
          </dl>
        </details>
        <div
          className="project-browser-actions"
          role="group"
          aria-label="Project actions"
        >
          <IconButton
            icon="more"
            label="More project actions"
            aria-haspopup="menu"
            onClick={(event) => {
              event.currentTarget.focus({ preventScroll: true });
              const rect = event.currentTarget.getBoundingClientRect();
              const path = file;
              const rootPath = listingData?.project.rootPath;
              const activeDirectory = rootPath
                ? folder
                  ? `${rootPath.replace(/\/+$/, '')}/${folder}`
                  : rootPath
                : undefined;
              desktop.contextMenu(
                [
                  ...(activeDirectory
                    ? [
                        {
                          label: 'Open in Terminal',
                          action: () =>
                            openTerminalWindow(desktop, activeDirectory),
                        },
                        {
                          label: 'Open in Codex',
                          action: () =>
                            openCodexHostFolder(desktop, activeDirectory),
                        },
                        {
                          label: 'Project Workflows',
                          action: () =>
                            openWorkflows(desktop, { projectId: id }),
                        },
                        { separator: true },
                      ]
                    : []),
                  ...(path
                    ? [
                        {
                          label: downloading ? 'Downloading…' : 'Download',
                          disabled: downloading,
                          action: () => void download(path),
                        },
                        { separator: true },
                      ]
                    : []),
                  {
                    label: 'Projects',
                    action: () => {
                      if (mounted.current) desktop.openApp('project-files');
                    },
                  },
                ],
                { x: rect.left, y: rect.bottom },
                {
                  title: path.split('/').pop() || 'Project actions',
                  ownerWindowId: window.id,
                },
              );
            }}
          />
        </div>
      </div>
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
        <nav
          className="project-directory"
          aria-label="Project directory"
          ref={directory}
          tabIndex={-1}
        >
          <ul>
            {listingData?.entries.map((entry) => (
              <li key={entry.path}>
                <button
                  className={entry.path === file ? 'is-selected' : ''}
                  aria-current={entry.path === file ? 'true' : undefined}
                  title={
                    entry.kind === 'symlink'
                      ? `${entry.name} (symlink)`
                      : entry.name
                  }
                  disabled={entry.kind === 'symlink'}
                  onClick={(event) => {
                    event.currentTarget.focus({ preventScroll: true });
                    setError('');
                    if (entry.kind === 'folder') navigate(entry.path);
                    else
                      desktop.updateWindowState(window.id, {
                        file: entry.path,
                        reading: true,
                      });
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
          {!listingData && !listing.error && (
            <p role="status">Loading directory…</p>
          )}
          {listingData?.entries.length === 0 && <p>This directory is empty.</p>}
          <div className="project-pagination">
            {cursor && (
              <Button
                onClick={() =>
                  desktop.updateWindowState(window.id, { cursor: '' })
                }
              >
                First page
              </Button>
            )}
            {listingData?.nextCursor && (
              <Button
                onClick={() =>
                  desktop.updateWindowState(window.id, {
                    cursor: listingData.nextCursor!,
                  })
                }
              >
                Next page
              </Button>
            )}
            {listingData?.truncated && !listingData.nextCursor && (
              <p>Directory limit reached.</p>
            )}
          </div>
        </nav>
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
                <Suspense
                  fallback={<p role="status">Loading Markdown preview…</p>}
                >
                  <MarkdownPreview content={selected.content} />
                </Suspense>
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
