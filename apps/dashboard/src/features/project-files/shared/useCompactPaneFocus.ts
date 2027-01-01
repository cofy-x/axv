import { useEffect, useRef } from 'react';
import type { MutableRefObject, RefObject } from 'react';
import { canTransferWindowFocus } from '../../../shared/desktop/focus-transfer';

interface UseCompactPaneFocusOptions {
  interactive: boolean;
  reading: boolean;
  file: string;
  directory: RefObject<HTMLElement | null>;
  preview: RefObject<HTMLElement | null>;
  returnToDirectory: MutableRefObject<boolean>;
  onInactive?: () => void;
  onReturnFocus?: () => boolean;
  trackPreviewLocation?: boolean;
}

/**
 * Manages focus transfers between the directory and preview panes when a
 * project browser collapses into single-pane compact mode or toggles reading.
 */
export function useCompactPaneFocus({
  interactive,
  reading,
  file,
  directory,
  preview,
  returnToDirectory,
  onInactive,
  onReturnFocus,
  trackPreviewLocation = false,
}: UseCompactPaneFocusOptions) {
  const wasInteractive = useRef(interactive);
  const previewFocusLocation = useRef<string | null>(null);
  const onInactiveRef = useRef(onInactive);
  onInactiveRef.current = onInactive;
  const onReturnFocusRef = useRef(onReturnFocus);
  onReturnFocusRef.current = onReturnFocus;

  useEffect(() => {
    const returning = interactive && !wasInteractive.current;
    wasInteractive.current = interactive;
    if (!reading) previewFocusLocation.current = null;
    if (!interactive) {
      onInactiveRef.current?.();
      return;
    }
    if (returning && onReturnFocusRef.current?.()) {
      return;
    }
    const locationChanged =
      !trackPreviewLocation || previewFocusLocation.current !== file;
    if (
      reading &&
      locationChanged &&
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
  }, [
    interactive,
    reading,
    file,
    directory,
    preview,
    returnToDirectory,
    trackPreviewLocation,
  ]);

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
  }, [interactive, reading, file, directory, preview]);
}
