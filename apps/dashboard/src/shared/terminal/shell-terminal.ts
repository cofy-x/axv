import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import './terminal.css';
import { clampTerminalSize } from './terminal-size';
import { canTransferWindowFocus } from '../desktop/focus-transfer';

interface ShellConnection {
  resize(cols: number, rows: number): void;
  start(): Promise<void>;
}

export const TERMINAL_THEME = {
  background: '#151918',
  foreground: '#e2e7dc',
  cursor: '#e2e7dc',
  cursorAccent: '#151918',
  selectionBackground: '#647b6d',
  black: '#1e2421',
  red: '#e78c88',
  green: '#a4c486',
  yellow: '#e0c78a',
  blue: '#91b7dc',
  magenta: '#c7a4d6',
  cyan: '#8cc8c6',
  white: '#e2e7dc',
  brightBlack: '#79847b',
  brightRed: '#ffaaa1',
  brightGreen: '#c0dd9e',
  brightYellow: '#f4dda2',
  brightBlue: '#b3d1f2',
  brightMagenta: '#dfbbe9',
  brightCyan: '#a9e1dc',
  brightWhite: '#ffffff',
} as const;

export function createShellTerminal(
  host: HTMLElement,
  options?: { scrollback?: number; fontSize?: number },
) {
  const term = new Terminal({
    fontFamily:
      getComputedStyle(host).getPropertyValue('--ns-mono').trim() ||
      '"SFMono-Regular", Consolas, "Liberation Mono", monospace',
    fontSize: options?.fontSize ?? 13,
    lineHeight: 1.15,
    cursorBlink: true,
    scrollback: options?.scrollback ?? 5000,
    screenReaderMode: true,
    disableStdin: true,
    theme: TERMINAL_THEME,
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  let activeRefit: (() => void) | undefined;

  function observeSize(
    inputLabel: string,
    connection: ShellConnection,
    mayFocus: () => boolean,
  ) {
    let disposed = false;
    let opened = false;
    let frame = 0;

    function fitScreen() {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (disposed || host.clientWidth <= 0 || host.clientHeight <= 0) return;
        const firstOpen = !opened;
        if (firstOpen) {
          term.open(host);
          opened = true;
          term.textarea?.setAttribute('aria-label', inputLabel);
        }
        let changed = false;
        const dimensions = fit.proposeDimensions();
        if (dimensions) {
          const { cols, rows } = clampTerminalSize(
            dimensions.cols,
            dimensions.rows,
          );
          if (cols !== term.cols || rows !== term.rows) {
            term.resize(cols, rows);
            changed = true;
          }
        }
        if (firstOpen || changed) connection.resize(term.cols, term.rows);
        void connection.start();
        if (firstOpen && mayFocus() && canTransferWindowFocus(host))
          term.focus();
      });
    }

    activeRefit = fitScreen;
    const observer = new ResizeObserver(fitScreen);
    observer.observe(host);
    fitScreen();
    void document.fonts.ready.then(() => {
      if (!disposed) fitScreen();
    });
    return () => {
      disposed = true;
      if (activeRefit === fitScreen) activeRefit = undefined;
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }

  return { term, observeSize, refit: () => activeRefit?.() };
}
