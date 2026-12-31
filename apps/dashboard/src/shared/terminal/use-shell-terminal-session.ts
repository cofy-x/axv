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
import { canTransferWindowFocus } from '../desktop/focus-transfer';
import { applyCtrlModifier } from './MobileTerminalKeybar';
import { createShellTerminal } from './shell-terminal';
import { bindTerminalEvents } from './terminal-events';
import {
  clampTerminalFontSize,
  DEFAULT_TERMINAL_FONT_SIZE,
  MAX_TERMINAL_FONT_SIZE,
  MIN_TERMINAL_FONT_SIZE,
  readTerminalFontSize,
  writeTerminalFontSize,
} from './terminal-font';
import type { TerminalState } from './terminal-state';
import { useTerminalPaste } from './use-terminal-paste';

export function isTerminalWindowActive(
  window: DesktopWindow,
  desktop: DesktopAPI,
): boolean {
  return (
    desktop.activeWindowId === window.id &&
    !window.shaded &&
    !window.minimized &&
    (window.sticky || desktop.currentWorkspaceId === window.workspaceId)
  );
}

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
  const active = isTerminalWindowActive(window, desktop);
  const activeRef = useRef(active);
  const interactiveRef = useRef(interactive && active);
  const focusOnConnectRef = useRef(false);
  const refitRef = useRef<(() => void) | null>(null);
  const [generation, setGeneration] = useState(0);
  const [state, setState] = useState<TerminalState>({ phase: 'connecting' });
  const [size, setSize] = useState(DEFAULT_TERMINAL_SIZE);
  const [fontSize, setFontSizeState] = useState(() => readTerminalFontSize());
  const fontSizeRef = useRef(fontSize);
  fontSizeRef.current = fontSize;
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

  const setTerminalFontSize = useCallback((next: number) => {
    const clamped = clampTerminalFontSize(next);
    if (clamped === fontSizeRef.current) return false;
    fontSizeRef.current = clamped;
    setFontSizeState(clamped);
    writeTerminalFontSize(clamped);
    if (terminal.current) {
      terminal.current.options.fontSize = clamped;
      refitRef.current?.();
    }
    return true;
  }, []);

  const zoomIn = useCallback(
    async () => setTerminalFontSize(fontSizeRef.current + 1),
    [setTerminalFontSize],
  );
  const zoomOut = useCallback(
    async () => setTerminalFontSize(fontSizeRef.current - 1),
    [setTerminalFontSize],
  );
  const resetZoom = useCallback(
    async () => setTerminalFontSize(DEFAULT_TERMINAL_FONT_SIZE),
    [setTerminalFontSize],
  );

  useEffect(() => {
    const host = screen.current;
    if (!host) return;
    let disposed = false;
    setState({ phase: 'connecting' });
    setFeedback('');
    setHasSelection(false);
    const { term, observeSize, refit } = createShellTerminal(host, {
      fontSize: fontSizeRef.current,
    });
    terminal.current = term;
    refitRef.current = refit;
    const connection = createSession({
      term,
      onState: (next) => {
        if (disposed) return;
        if (next.phase !== 'connected') invalidatePaste();
        term.options.disableStdin =
          next.phase !== 'connected' || !interactiveRef.current;
        setState(next);
        if (next.phase === 'connected' && focusOnConnectRef.current) {
          focusOnConnectRef.current = false;
          if (
            activeRef.current &&
            interactiveRef.current &&
            mayFocus() &&
            canTransferWindowFocus(host)
          ) {
            term.focus();
          }
        } else if (
          next.phase === 'error' ||
          next.phase === 'unsupported' ||
          next.phase === 'ended'
        ) {
          focusOnConnectRef.current = false;
        }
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
      onZoomIn: () => {
        if (fontSizeRef.current < MAX_TERMINAL_FONT_SIZE)
          setTerminalFontSize(fontSizeRef.current + 1);
      },
      onZoomOut: () => {
        if (fontSizeRef.current > MIN_TERMINAL_FONT_SIZE)
          setTerminalFontSize(fontSizeRef.current - 1);
      },
      onZoomReset: () => {
        if (fontSizeRef.current !== DEFAULT_TERMINAL_FONT_SIZE)
          setTerminalFontSize(DEFAULT_TERMINAL_FONT_SIZE);
      },
    });
    const stopObserving = observeSize(
      inputLabel,
      connection,
      () => activeRef.current && interactiveRef.current && mayFocus(),
    );
    return () => {
      disposed = true;
      refitRef.current = null;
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
    setTerminalFontSize,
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
    focusOnConnectRef.current = true;
    setGeneration((value) => value + 1);
    return true;
  }, []);

  const clear = useCallback(async () => {
    const target = terminal.current;
    if (!target) return false;
    target.clear();
    if (interactiveRef.current && mayFocus()) target.focus();
    return true;
  }, [mayFocus]);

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
    fontSize,
    zoomIn,
    zoomOut,
    resetZoom,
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
