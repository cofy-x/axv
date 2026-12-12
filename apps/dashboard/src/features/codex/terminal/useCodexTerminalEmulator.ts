import type { TerminalSize } from '../../../shared/terminal/terminal-size';
import { codexSessions } from '../../../shared/domains/codex/session-api';
import { useEffect } from 'react';
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import type { Terminal } from '@xterm/xterm';
import { createShellTerminal } from '../../../shared/terminal/shell-terminal';
import { bindTerminalEvents } from '../../../shared/terminal/terminal-events';
import { vmCodexAPI } from '../../../shared/domains/codex/vm-api';
import type { VMTarget } from '../../../shared/domains/codex/session-api';
import { CodexConnection } from '../session';
import type { CodexConnectionState } from '../session';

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
  setSize: Dispatch<SetStateAction<TerminalSize>>;
  setHasSelection: Dispatch<SetStateAction<boolean>>;
  setScrolling: Dispatch<SetStateAction<boolean>>;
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
  setScrolling,
  setFeedback,
  setCtrlActive,
}: UseCodexTerminalEmulatorOptions) {
  useEffect(() => {
    const host = screen.current;
    if (!host) return;
    mounted.current = true;
    let disposed = false;
    let wheelRemainder = 0;
    let touchY: number | null = null;
    const { term, observeSize } = createShellTerminal(host, { scrollback: 0 });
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
      getSession: (signal) => codexSessions(target).getRun(id, runId, signal),
      createSocket: (url) => new WebSocket(url),
      write: (data, done) => term.write(data, done),
      reset: () => {
        // Serialize reset behind bytes already queued inside xterm, before the
        // new tmux attachment can enqueue its restored screen.
        term.write('', () => {
          if (!disposed) term.reset();
        });
        scrolling.current = false;
        setScrolling(false);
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
        setScrolling(false);
      }
    };
    const unbind = bindTerminalEvents(term, session, {
      ctrlActiveRef,
      interactiveRef,
      setCtrlActive,
      recordPasteInput,
      setSize,
      setHasSelection,
      setFeedback,
      beforeInput: returnToLive,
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
        const nextScrolling = session.scroll(lines);
        scrolling.current = nextScrolling;
        setScrolling(nextScrolling);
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
      const nextScrolling = session.scroll(lines);
      scrolling.current = nextScrolling;
      setScrolling(nextScrolling);
      touchY += lines * 15;
    };
    const touchEnd = () => {
      touchY = null;
    };
    host.addEventListener('touchstart', touchStart, { passive: true });
    host.addEventListener('touchmove', touchMove, { passive: false });
    host.addEventListener('touchend', touchEnd);
    host.addEventListener('touchcancel', touchEnd);

    const stopObserving = observeSize(
      'Codex terminal input',
      session,
      () => activeRef.current && interactiveRef.current && mayFocus(),
    );
    return () => {
      disposed = true;
      invalidatePaste();
      mounted.current = false;
      reviewFocus.current = null;
      stopObserving();
      host.removeEventListener('wheel', wheel, true);
      host.removeEventListener('touchstart', touchStart);
      host.removeEventListener('touchmove', touchMove);
      host.removeEventListener('touchend', touchEnd);
      host.removeEventListener('touchcancel', touchEnd);
      session.dispose();
      unbind();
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
    setScrolling,
    setFeedback,
    setCtrlActive,
  ]);
}
