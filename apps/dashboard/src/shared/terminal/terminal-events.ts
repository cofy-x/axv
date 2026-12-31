import type { TerminalSize } from './terminal-size';
import type { Terminal } from '@xterm/xterm';
import { applyCtrlModifier } from './MobileTerminalKeybar';
import { isDesktopTerminalKey } from './terminal-keys';

interface TerminalInput {
  sendText(data: string): boolean;
  sendBinary(data: string): boolean;
  resize(cols: number, rows: number): void;
}

interface TerminalEventOptions {
  ctrlActiveRef: { current: boolean };
  interactiveRef: { current: boolean };
  beforeInput?: () => void;
  setCtrlActive: (active: boolean) => void;
  recordPasteInput: (accepted: boolean) => void;
  setSize: (size: TerminalSize) => void;
  setHasSelection: (selected: boolean) => void;
  setFeedback: (message: string) => void;
  onZoomIn?: () => void;
  onZoomOut?: () => void;
  onZoomReset?: () => void;
}

export function bindTerminalEvents(
  term: Terminal,
  connection: TerminalInput,
  options: TerminalEventOptions,
) {
  let disposed = false;
  const subscriptions = [
    term.onData((data) => {
      options.beforeInput?.();
      if (options.ctrlActiveRef.current) {
        data = applyCtrlModifier(data) ?? data;
        options.ctrlActiveRef.current = false;
        options.setCtrlActive(false);
      }
      options.recordPasteInput(connection.sendText(data));
    }),
    term.onBinary((data) => {
      options.beforeInput?.();
      connection.sendBinary(data);
    }),
    term.onResize((size) => {
      options.setSize(size);
      connection.resize(size.cols, size.rows);
    }),
    term.onSelectionChange(() => options.setHasSelection(term.hasSelection())),
  ];

  async function copySelection() {
    try {
      await navigator.clipboard.writeText(term.getSelection());
    } catch {
      if (!disposed)
        options.setFeedback(
          'Clipboard access was denied. Use the browser’s Copy command for the selected text.',
        );
    }
  }

  term.attachCustomKeyEventHandler((event) => {
    if (disposed || isDesktopTerminalKey(event)) return false;
    event.stopPropagation();
    if (!options.interactiveRef.current) return false;
    if (event.type === 'keydown') {
      if (
        term.hasSelection() &&
        event.key.toLowerCase() === 'c' &&
        (event.metaKey || (event.ctrlKey && event.shiftKey))
      ) {
        event.preventDefault();
        void copySelection();
        return false;
      }
      if (
        ((event.metaKey && !event.ctrlKey) ||
          (event.ctrlKey && event.shiftKey)) &&
        !event.altKey
      ) {
        if (event.key === '+' || event.key === '=') {
          if (options.onZoomIn) {
            event.preventDefault();
            options.onZoomIn();
            return false;
          }
        } else if (event.key === '-' || event.key === '_') {
          if (options.onZoomOut) {
            event.preventDefault();
            options.onZoomOut();
            return false;
          }
        } else if (event.key === '0' || event.key === ')') {
          if (options.onZoomReset) {
            event.preventDefault();
            options.onZoomReset();
            return false;
          }
        }
      }
    }
    return true;
  });

  return () => {
    disposed = true;
    term.attachCustomKeyEventHandler(() => true);
    for (const subscription of subscriptions) subscription.dispose();
  };
}
