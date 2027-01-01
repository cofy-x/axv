import { lazy, Suspense } from 'react';
import type { ComponentType } from 'react';
import type { MarkdownPreviewProps } from '../../../shared/markdown';

function MarkdownPreviewUnavailable() {
  return (
    <p role="alert">
      Markdown preview could not load. Choose Source to read this file.
    </p>
  );
}

const loadMarkdown = () =>
  import('../../../shared/markdown').then(
    ({ MarkdownPreview }) => ({ default: MarkdownPreview }),
    () => ({ default: MarkdownPreviewUnavailable }),
  );

const LazyMarkdownPreview =
  lazy<ComponentType<MarkdownPreviewProps>>(loadMarkdown);

export function preloadMarkdownPreview() {
  void loadMarkdown();
}

export function MarkdownFilePreview({ content }: MarkdownPreviewProps) {
  return (
    <Suspense fallback={<p role="status">Loading Markdown preview…</p>}>
      <LazyMarkdownPreview content={content} />
    </Suspense>
  );
}
