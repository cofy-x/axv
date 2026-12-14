import { DEFAULT_TERMINAL_SIZE } from './terminal-size';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import type { DesktopAPI, DesktopWindow } from '@cofy-x/axv-nextstep';
import type { Terminal } from '@xterm/xterm';
import { applyCtrlModifier } from './MobileTerminalKeybar';
import { createShellTerminal } from './shell-terminal';
import { bindTerminalEvents } from './terminal-events';
import type { TerminalState } from './terminal-state';
import { useTerminalPaste } from './use-terminal-paste';

export interface ShellTerminalSessionHandle {
  getSnapshot(): TerminalState;
  start(): Promise<void>;
  sendText(data: string): boolean;
  sendBinary(data: string): boolean;
  resize(cols: number, rows: number): void;
  dispose(): void;
}

export interface CreateShellSessionContext {
  term: Terminal;
  onState: (next: TerminalState) => void;
  onInputRejected: () => void;
}

export function useShellTerminalSession<
  TSession extends ShellTerminalSessionHandle,
>({
  window,
  desktop,
  interactive,
  inputLabel,
  createSession,
}: {
  window: DesktopWindow;
  desktop: DesktopAPI;
  interactive: boolean;
  inputLabel: string;
  createSession: (context: CreateShellSessionContext) => TSession;
}) {
  const screen = useRef<HTMLDivElement>(null);
  const terminal = useRef<Terminal | null>(null);
  const session = useRef<TSession | null>(null);
  const active =
    desktop.activeWindowId === window.id &&
    !window.shaded &&
    !window.minimized &&
    (window.sticky || desktop.currentWorkspaceId === window.workspaceId);
  const activeRef = useRef(active);
  const interactiveRef = useRef(interactive && active);
  const [generation, setGeneration] = useState(0);
  const [state, setState] = useState<TerminalState>({ phase: 'connecting' });
  const [size, setSize] = useState(DEFAULT_TERMINAL_SIZE);
  const [hasSelection, setHasSelection] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [ctrlActive, setCtrlActive] = useState(false);
  const ctrlActiveRef = useRef(false);
  ctrlActiveRef.current = ctrlActive;

  const desktopRef = useRef(desktop);
  desktopRef.current = desktop;
  const mayFocus = useCallback(() => !desktopRef.current.isOverlayOpen?.(), []);

  const { pasteClipboard, pasteText, invalidatePaste, recordPasteInput } =
    useTerminalPaste({
      desktop,
      title: window.title,
      terminal,
      connection: session,
      interactive: interactiveRef,
      mayFocus,
      setFeedback,
    });

  useLayoutEffect(() => {
    interactiveRef.current = interactive && active;
    if (terminal.current) {
      terminal.current.options.disableStdin =
        !interactiveRef.current ||
        session.current?.getSnapshot().phase !== 'connected';
      if (!interactiveRef.current) terminal.current.blur();
    }
  }, [interactive, active]);

  useEffect(() => {
    const newlyActive = active && !activeRef.current;
    activeRef.current = active;
    if (
      active &&
      interactiveRef.current &&
      mayFocus() &&
      (newlyActive || document.activeElement === document.body)
    )
      terminal.current?.focus();
    else if (!active) terminal.current?.blur();
  }, [active, interactive, mayFocus]);

  useEffect(() => {
    const host = screen.current;
    if (!host) return;
    let disposed = false;
    setState({ phase: 'connecting' });
    setFeedback('');
    setHasSelection(false);
    const { term, observeSize } = createShellTerminal(host);
    terminal.current = term;
    const connection = createSession({
      term,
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
    session.current = connection;
    const unbind = bindTerminalEvents(term, connection, {
      ctrlActiveRef,
      interactiveRef,
      setCtrlActive,
      recordPasteInput,
      setSize,
      setHasSelection,
      setFeedback,
    });
    const stopObserving = observeSize(
      inputLabel,
      connection,
      () => activeRef.current && interactiveRef.current && mayFocus(),
    );
    return () => {
      disposed = true;
      invalidatePaste();
      stopObserving();
      connection.dispose();
      unbind();
      term.dispose();
      terminal.current = null;
      session.current = null;
    };
  }, [
    generation,
    createSession,
    inputLabel,
    invalidatePaste,
    mayFocus,
    recordPasteInput,
  ]);

  const copySelection = useCallback(async () => {
    const target = terminal.current;
    const text = target?.getSelection();
    if (!text) return false;
    try {
      await navigator.clipboard.writeText(text);
      if (terminal.current !== target) return false;
      setFeedback('');
      return true;
    } catch {
      if (terminal.current !== target) return false;
      setFeedback(
        'Clipboard access was denied. Use the browser’s Copy command for the selected text.',
      );
      return false;
    }
  }, []);

  const restartSession = useCallback(async () => {
    const phase = session.current?.getSnapshot().phase;
    if (phase === 'connecting' || phase === 'connected') return false;
    setGeneration((value) => value + 1);
    return true;
  }, []);

  const clear = useCallback(async () => {
    terminal.current?.clear();
    return !!terminal.current;
  }, []);

  const interrupt = useCallback(async () => {
    const sent = session.current?.sendText('\u0003') ?? false;
    if (interactiveRef.current && mayFocus()) terminal.current?.focus();
    return sent;
  }, [mayFocus]);

  const sendKeybarSequence = useCallback(
    (sequence: string) => {
      if (session.current?.getSnapshot().phase !== 'connected') return;
      if (ctrlActiveRef.current) {
        const modified = applyCtrlModifier(sequence);
        ctrlActiveRef.current = false;
        setCtrlActive(false);
        session.current.sendText(modified ?? sequence);
      } else {
        session.current.sendText(sequence);
      }
      if (interactiveRef.current && mayFocus()) terminal.current?.focus();
    },
    [mayFocus],
  );

  return {
    screen,
    terminal,
    session,
    state,
    setState,
    size,
    hasSelection,
    feedback,
    setFeedback,
    ctrlActive,
    setCtrlActive,
    live: state.phase === 'connecting' || state.phase === 'connected',
    pasteClipboard,
    pasteText,
    invalidatePaste,
    copySelection,
    restartSession,
    clear,
    interrupt,
    sendKeybarSequence,
  };
}
