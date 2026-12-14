import { useLayoutEffect, useRef, useState } from 'react';
import type { Bounds } from '../types';

/**
 * Measures the rendered desktop status overlay height so windows and icons
 * reserve bottom space without overlap, and tracks when a focused notice is
 * removed so focus can return to the active window.
 */
export function useStatusOverlaySpace(hasStatus: boolean) {
  const statusRef = useRef<HTMLDivElement>(null);
  const [statusHeight, setStatusHeight] = useState(0);
  const [noticeFocusRevision, setNoticeFocusRevision] = useState(0);

  useLayoutEffect(() => {
    const element = statusRef.current;
    if (!element) {
      setStatusHeight(0);
      return;
    }
    const measure = () =>
      setStatusHeight(Math.ceil(element.getBoundingClientRect().height));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [hasStatus]);

  useLayoutEffect(() => {
    const element = statusRef.current;
    if (!element) return;
    let focused: HTMLElement | null = null;
    const focus = (event: FocusEvent) => {
      focused =
        event.target instanceof HTMLElement && element.contains(event.target)
          ? event.target
          : null;
    };
    const pointer = (event: PointerEvent) => {
      if (!element.contains(event.target as Node)) focused = null;
    };
    const observer = new MutationObserver(() => {
      if (!focused || focused.isConnected) return;
      focused = null;
      setNoticeFocusRevision((revision) => revision + 1);
    });
    document.addEventListener('focusin', focus);
    document.addEventListener('pointerdown', pointer, true);
    observer.observe(element, { childList: true, subtree: true });
    return () => {
      document.removeEventListener('focusin', focus);
      document.removeEventListener('pointerdown', pointer, true);
      observer.disconnect();
    };
  }, [hasStatus]);

  const reservedStatusHeight = hasStatus ? statusHeight + 16 : 0;
  const reserveStatusSpace = (area: Bounds): Bounds => ({
    ...area,
    height: Math.max(1, area.height - reservedStatusHeight),
  });

  return { statusRef, reserveStatusSpace, noticeFocusRevision };
}
