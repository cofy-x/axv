import { useEffect, useState } from 'react';
import type { DesktopAPI } from '@cofy-x/axv-nextstep';
import { Glyph } from './CycleIcon';
import { previewArtifact, readArtifactImage } from './artifact-image';
import type { Artifact, Iteration, Run } from './types';
import './artifact-preview.css';

export function ArtifactPreview({
  run,
  iteration,
  desktop,
}: {
  run: Run;
  iteration: Iteration;
  desktop: DesktopAPI;
}) {
  const item = previewArtifact(iteration);
  if (!item) return null;
  return (
    <Thumbnail
      key={JSON.stringify([
        run.id,
        iteration.number,
        run.projectId,
        item.path,
        item.size,
        item.sha256,
      ])}
      projectId={run.projectId}
      item={item}
      desktop={desktop}
    />
  );
}

function ArtifactImageDialog({ blob, path }: { blob: Blob; path: string }) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    const next = URL.createObjectURL(blob);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [blob]);
  return (
    <figure className="cycle-artifact-detail">
      {url && <img src={url} alt={path.split('/').at(-1)} />}
      <figcaption>{path}</figcaption>
    </figure>
  );
}

function Thumbnail({
  projectId,
  item: { path, size, sha256 },
  desktop,
}: {
  projectId: string;
  item: Artifact;
  desktop: DesktopAPI;
}) {
  const [loaded, setLoaded] = useState<{ blob: Blob; url: string }>();
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let url: string | undefined;

    async function load() {
      const file = await readArtifactImage(
        projectId,
        { path, size, sha256 },
        signal,
      );
      if (!file || signal.aborted) return;
      const image = new Image();
      url = URL.createObjectURL(file);
      image.src = url;
      await image.decode();
      if (!signal.aborted) setLoaded({ blob: file, url });
    }

    // The handoff remains usable when a project or historical file is gone.
    void load().catch(() => {
      if (url) URL.revokeObjectURL(url);
      url = undefined;
    });
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [projectId, path, size, sha256]);
  if (!loaded) return null;
  return (
    <button
      type="button"
      className="cycle-artifact-preview"
      title={`Preview ${path}`}
      aria-label={`Preview ${path}`}
      onClick={() =>
        void desktop.dialog({
          title: 'Artifact preview',
          size: 'wide',
          showIcon: false,
          message: <ArtifactImageDialog blob={loaded.blob} path={path} />,
          buttons: [
            { label: 'Close', value: 'close', default: true, cancel: true },
          ],
        })
      }
    >
      <img src={loaded.url} alt="" />
      <Glyph name="open" />
    </button>
  );
}
