import { useEffect } from 'react';
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { applyCtrlModifier } from '../../shared/terminal/MobileTerminalKeybar';
import { canTransferWindowFocus } from '../../shared/desktop/focus-transfer';
import { isDesktopTerminalKey } from '../terminal/terminal-keys';
import { codexAPI } from './api';
import { vmCodexAPI } from './vm-api';
import type { VMTarget } from './vm-api';
import { CodexConnection } from './session';
import type { CodexConnectionState } from './session';

const CODEX_TERMINAL_THEME = {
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
};

interface UseCodexTerminalEmulatorOptions {
  id: string;
  runId: string;
  isVM: boolean;
  vmHostId: string;
  vmMachineId: string;
  vmMachineName: string;
  databaseId: string;
  screen: MutableRefObject<HTMLDivElement | null>;
  terminal: MutableRefObject<Terminal | null>;
  connection: MutableRefObject<CodexConnection | null>;
  mounted: MutableRefObject<boolean>;
  scrolling: MutableRefObject<boolean>;
  activeRef: MutableRefObject<boolean>;
  interactiveRef: MutableRefObject<boolean>;
  ctrlActiveRef: MutableRefObject<boolean>;
  reviewFocus: MutableRefObject<HTMLButtonElement | null>;
  mayFocus: () => boolean;
  invalidatePaste: () => void;
  recordPasteInput: (sent: boolean) => void;
  setState: Dispatch<SetStateAction<CodexConnectionState>>;
  setSize: Dispatch<SetStateAction<{ cols: number; rows: number }>>;
  setHasSelection: Dispatch<SetStateAction<boolean>>;
  setFeedback: Dispatch<SetStateAction<string>>;
  setCtrlActive: Dispatch<SetStateAction<boolean>>;
}

export function useCodexTerminalEmulator({
  id,
  runId,
  isVM,
  vmHostId,
  vmMachineId,
  vmMachineName,
  databaseId,
  screen,
  terminal,
  connection,
  mounted,
  scrolling,
  activeRef,
  interactiveRef,
  ctrlActiveRef,
  reviewFocus,
  mayFocus,
  invalidatePaste,
  recordPasteInput,
  setState,
  setSize,
  setHasSelection,
  setFeedback,
  setCtrlActive,
}: UseCodexTerminalEmulatorOptions) {
  useEffect(() => {
    const host = screen.current;
    if (!host) return;
    mounted.current = true;
    let disposed = false;
    let opened = false;
    let frame = 0;
    let wheelRemainder = 0;
    let touchY: number | null = null;
    const term = new Terminal({
      fontFamily:
        getComputedStyle(host).getPropertyValue('--ns-mono').trim() ||
        '"SFMono-Regular", Consolas, monospace',
      fontSize: 13,
      lineHeight: 1.15,
      cursorBlink: true,
      scrollback: 0,
      screenReaderMode: true,
      disableStdin: true,
      theme: CODEX_TERMINAL_THEME,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    terminal.current = term;
    const target: VMTarget | null = isVM
      ? { hostId: vmHostId, machineId: vmMachineId, machineName: vmMachineName }
      : null;
    const session = new CodexConnection({
      databaseId,
      sessionId: id,
      runId,
      baseURL: globalThis.location.href,
      terminalURL: target
        ? (cols, rows) =>
            vmCodexAPI.terminalURL(
              target,
              id,
              runId,
              globalThis.location.href,
              cols,
              rows,
            )
        : undefined,
      getSession: (signal) =>
        target
          ? vmCodexAPI.getRun(target, id, runId, signal)
          : codexAPI.getRun(id, runId, signal),
      createSocket: (url) => new WebSocket(url),
      write: (data, done) => term.write(data, done),
      reset: () => {
        // Serialize reset behind bytes already queued inside xterm, before the
        // new tmux attachment can enqueue its restored screen.
        term.write('', () => {
          if (!disposed) term.reset();
        });
        scrolling.current = false;
      },
      onState: (next) => {
        if (disposed) return;
        if (next.phase !== 'connected') invalidatePaste();
        term.options.disableStdin =
          next.phase !== 'connected' || !interactiveRef.current;
        setState(next);
      },
      onInputRejected: () =>
        setFeedback(
          'Input not sent: connection busy. Wait, then try a smaller paste.',
        ),
    });
    connection.current = session;
    const returnToLive = () => {
      if (scrolling.current) {
        session.scroll(0);
        scrolling.current = false;
      }
    };
    const subscriptions = [
      term.onData((data) => {
        returnToLive();
        if (ctrlActiveRef.current) {
          const modified = applyCtrlModifier(data);
          ctrlActiveRef.current = false;
          setCtrlActive(false);
          if (modified) {
            recordPasteInput(session.sendText(modified));
            return;
          }
        }
        recordPasteInput(session.sendText(data));
      }),
      term.onBinary((data) => {
        returnToLive();
        session.sendBinary(data);
      }),
      term.onResize(({ cols, rows }) => {
        setSize({ cols, rows });
        session.resize(cols, rows);
      }),
      term.onSelectionChange(() => setHasSelection(term.hasSelection())),
    ];
    term.attachCustomKeyEventHandler((event) => {
      if (isDesktopTerminalKey(event)) return false;
      event.stopPropagation();
      if (!interactiveRef.current) return false;
      if (
        event.type === 'keydown' &&
        term.hasSelection() &&
        event.key.toLowerCase() === 'c' &&
        (event.metaKey || (event.ctrlKey && event.shiftKey))
      ) {
        event.preventDefault();
        void navigator.clipboard.writeText(term.getSelection()).catch(() => {
          if (!disposed)
            setFeedback(
              'Clipboard access was denied. Use the browser’s Copy command for selected text.',
            );
        });
        return false;
      }
      return true;
    });
    const wheel = (event: WheelEvent) => {
      if (event.ctrlKey || !event.deltaY) return;
      event.preventDefault();
      event.stopPropagation();
      if (!interactiveRef.current) return;
      const pixels =
        event.deltaMode === 1
          ? event.deltaY * 15
          : event.deltaMode === 2
            ? event.deltaY * host.clientHeight
            : event.deltaY;
      wheelRemainder -= pixels / 15;
      const lines = Math.trunc(wheelRemainder);
      if (lines) {
        scrolling.current = session.scroll(lines);
        wheelRemainder -= lines;
      }
    };
    // xterm's inner viewport consumes wheel events before its public bubbling
    // handler. Capture first so tmux remains the sole scrollback authority.
    host.addEventListener('wheel', wheel, { capture: true, passive: false });
    const touchStart = (event: TouchEvent) => {
      touchY = event.touches.length === 1 ? event.touches[0].clientY : null;
    };
    const touchMove = (event: TouchEvent) => {
      if (
        touchY === null ||
        event.touches.length !== 1 ||
        !interactiveRef.current ||
        term.hasSelection()
      )
        return;
      const next = event.touches[0].clientY;
      const lines = Math.trunc((next - touchY) / 15);
      if (!lines) return;
      event.preventDefault();
      scrolling.current = session.scroll(lines);
      touchY += lines * 15;
    };
    const touchEnd = () => {
      touchY = null;
    };
    host.addEventListener('touchstart', touchStart, { passive: true });
    host.addEventListener('touchmove', touchMove, { passive: false });
    host.addEventListener('touchend', touchEnd);
    host.addEventListener('touchcancel', touchEnd);

    function fitScreen() {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (disposed || host!.clientWidth <= 0 || host!.clientHeight <= 0)
          return;
        const firstOpen = !opened;
        if (firstOpen) {
          term.open(host!);
          opened = true;
          term.textarea?.setAttribute('aria-label', 'Codex terminal input');
        }
        const dimensions = fit.proposeDimensions();
        if (dimensions)
          term.resize(
            Math.max(2, Math.min(500, dimensions.cols)),
            Math.max(1, Math.min(200, dimensions.rows)),
          );
        if (firstOpen) {
          session.resize(term.cols, term.rows);
          void session.start();
          if (
            activeRef.current &&
            interactiveRef.current &&
            mayFocus() &&
            canTransferWindowFocus(host!)
          )
            term.focus();
        }
      });
    }

    const observer = new ResizeObserver(fitScreen);
    observer.observe(host);
    fitScreen();
    void document.fonts.ready.then(() => {
      if (!disposed) fitScreen();
    });
    return () => {
      disposed = true;
      invalidatePaste();
      mounted.current = false;
      reviewFocus.current = null;
      cancelAnimationFrame(frame);
      observer.disconnect();
      host.removeEventListener('wheel', wheel, true);
      host.removeEventListener('touchstart', touchStart);
      host.removeEventListener('touchmove', touchMove);
      host.removeEventListener('touchend', touchEnd);
      host.removeEventListener('touchcancel', touchEnd);
      session.dispose();
      for (const subscription of subscriptions) subscription.dispose();
      term.dispose();
      terminal.current = null;
      connection.current = null;
    };
  }, [
    id,
    runId,
    isVM,
    vmHostId,
    vmMachineId,
    vmMachineName,
    databaseId,
    screen,
    terminal,
    connection,
    mounted,
    scrolling,
    activeRef,
    interactiveRef,
    ctrlActiveRef,
    reviewFocus,
    mayFocus,
    invalidatePaste,
    recordPasteInput,
    setState,
    setSize,
    setHasSelection,
    setFeedback,
    setCtrlActive,
  ]);
}
