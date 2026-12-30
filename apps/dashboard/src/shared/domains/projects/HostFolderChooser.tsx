import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Field, IconButton, PixelIcon } from '@cofy-x/axv-nextstep';
import { projectsAPI } from './api';
import type { HostDirectories } from './api';

export function HostFolderChooser({
  initialPath,
  onChoose,
  onCancel,
}: {
  initialPath: string;
  onChoose: (path: string) => void;
  onCancel: () => void;
}) {
  const [path, setPath] = useState(initialPath);
  const [directories, setDirectories] = useState<HostDirectories | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const request = useRef<AbortController | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const browse = useCallback(async (next?: string) => {
    request.current?.abort();
    const current = new AbortController();
    request.current = current;
    setBusy(true);
    setError('');
    try {
      const result = await projectsAPI.directories(next, current.signal);
      if (request.current !== current || current.signal.aborted) return;
      setDirectories(result);
      setPath(result.path);
    } catch (error) {
      if (request.current === current && !current.signal.aborted)
        setError(error instanceof Error ? error.message : String(error));
    } finally {
      if (request.current === current && !current.signal.aborted)
        setBusy(false);
    }
  }, []);

  useEffect(() => {
    heading.current?.focus();
    void browse(initialPath || undefined);
    return () => request.current?.abort();
  }, [browse, initialPath]);

  return (
    <section
      className="project-folder-chooser"
      aria-label="Choose a host folder"
    >
      <div className="project-folder-head">
        <span className="project-folder-eyebrow">Host project</span>
        <h2 ref={heading} tabIndex={-1}>
          Choose a host folder
        </h2>
        <p className="project-folder-hint">
          Browse to a folder, then choose Use Folder.
        </p>
      </div>
      <form
        className="project-folder-path"
        onSubmit={(event) => {
          event.preventDefault();
          void browse(path || undefined);
        }}
      >
        <Field
          label="Folder path"
          value={path}
          disabled={busy}
          onChange={(event) => setPath(event.target.value)}
        />
        <div className="project-folder-navigation">
          <Button type="submit" disabled={busy}>
            Go
          </Button>
          <Button disabled={busy} onClick={() => void browse()}>
            Home
          </Button>
          <IconButton
            icon="up"
            label="Up"
            disabled={busy || !directories?.parentPath}
            onClick={() => void browse(directories?.parentPath || undefined)}
          />
        </div>
      </form>
      {error && (
        <p className="app-error" role="alert">
          {error}
        </p>
      )}
      <div
        className="project-host-folders"
        aria-label="Host folders"
        aria-busy={busy}
      >
        {busy ? (
          <p role="status">Reading host directories…</p>
        ) : (
          directories?.directories.map((directory) => (
            <Button
              key={directory.path}
              aria-label={`Open folder ${directory.name}`}
              onClick={() => void browse(directory.path)}
            >
              <PixelIcon name="folder" size={16} />
              <span>{directory.name}</span>
            </Button>
          ))
        )}
        {!busy && !error && directories?.directories.length === 0 && (
          <p>No subfolders.</p>
        )}
      </div>
      {directories?.truncated && (
        <p>Partial listing. Enter a full path to open another folder.</p>
      )}
      {!busy && directories && path !== directories.path && (
        <p className="project-folder-hint">
          Press Go to browse the entered path.
        </p>
      )}
      <div className="app-actions project-folder-foot">
        <Button onClick={onCancel}>Cancel</Button>
        <Button
          primary
          disabled={
            busy || !!error || !directories || path !== directories.path
          }
          onClick={() => {
            if (directories) onChoose(directories.path);
          }}
        >
          Use Folder
        </Button>
      </div>
    </section>
  );
}
