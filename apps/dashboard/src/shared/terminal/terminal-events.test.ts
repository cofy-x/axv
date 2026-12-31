import { afterEach, expect, it, vi } from 'vitest';
import type { Terminal } from '@xterm/xterm';
import { bindTerminalEvents } from './terminal-events';

function setup() {
  const dispose = vi.fn();
  const subscription = { dispose };
  const term = {
    onData: vi.fn<Terminal['onData']>().mockReturnValue(subscription),
    onBinary: vi.fn<Terminal['onBinary']>().mockReturnValue(subscription),
    onResize: vi.fn<Terminal['onResize']>().mockReturnValue(subscription),
    onSelectionChange: vi
      .fn<Terminal['onSelectionChange']>()
      .mockReturnValue(subscription),
    attachCustomKeyEventHandler:
      vi.fn<Terminal['attachCustomKeyEventHandler']>(),
    hasSelection: () => true,
    getSelection: () => 'selected',
  };
  const connection = {
    sendText: vi.fn(() => false),
    sendBinary: vi.fn(() => true),
    resize: vi.fn(),
  };
  const options = {
    ctrlActiveRef: { current: true },
    interactiveRef: { current: true },
    beforeInput: vi.fn(),
    setCtrlActive: vi.fn(),
    recordPasteInput: vi.fn(),
    setSize: vi.fn(),
    setHasSelection: vi.fn(),
    setFeedback: vi.fn(),
    onZoomIn: vi.fn(),
    onZoomOut: vi.fn(),
    onZoomReset: vi.fn(),
  };
  const unbind = bindTerminalEvents(
    term as unknown as Terminal,
    connection,
    options,
  );
  return { term, connection, options, unbind, dispose };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

it('returns to live before sending, consumes sticky Ctrl once, and reports xterm events', () => {
  const { term, connection, options, unbind, dispose } = setup();
  const data = term.onData.mock.calls[0][0];
  data('c');
  data('c');
  expect(options.beforeInput).toHaveBeenCalledBefore(connection.sendText);
  expect(connection.sendText.mock.calls).toEqual([['\x03'], ['c']]);
  expect(options.setCtrlActive).toHaveBeenCalledExactlyOnceWith(false);
  expect(options.recordPasteInput).toHaveBeenCalledWith(false);
  term.onBinary.mock.calls[0][0]('\xff');
  expect(options.beforeInput).toHaveBeenCalledTimes(3);
  expect(connection.sendBinary).toHaveBeenCalledWith('\xff');
  term.onResize.mock.calls[0][0]({ cols: 90, rows: 20 });
  expect(connection.resize).toHaveBeenCalledWith(90, 20);
  expect(options.setSize).toHaveBeenCalledWith({ cols: 90, rows: 20 });
  term.onSelectionChange.mock.calls[0][0]();
  expect(options.setHasSelection).toHaveBeenCalledWith(true);
  unbind();
  expect(dispose).toHaveBeenCalledTimes(4);
  const defaultHandler = term.attachCustomKeyEventHandler.mock.lastCall![0];
  expect(defaultHandler({ key: 'F10' } as KeyboardEvent)).toBe(true);
});

it('leaves desktop shortcuts alone and copies only an interactive selection', async () => {
  const { term, options, unbind } = setup();
  const writeText = vi.fn().mockRejectedValue(new Error('Denied'));
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  const key = term.attachCustomKeyEventHandler.mock.calls[0][0];
  const copy = {
    key: 'c',
    type: 'keydown',
    metaKey: true,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
  };
  expect(key({ ...copy, key: 'k' } as unknown as KeyboardEvent)).toBe(false);
  expect(copy.stopPropagation).not.toHaveBeenCalled();
  options.interactiveRef.current = false;
  expect(key(copy as unknown as KeyboardEvent)).toBe(false);
  expect(writeText).not.toHaveBeenCalled();
  options.interactiveRef.current = true;
  expect(key(copy as unknown as KeyboardEvent)).toBe(false);
  expect(copy.preventDefault).toHaveBeenCalledOnce();
  expect(writeText).toHaveBeenCalledWith('selected');
  await Promise.resolve();
  expect(options.setFeedback).toHaveBeenCalledWith(
    expect.stringContaining('Clipboard access was denied'),
  );
  key(copy as unknown as KeyboardEvent);
  unbind();
  await Promise.resolve();
  expect(options.setFeedback).toHaveBeenCalledOnce();
});

it('handles zoom shortcuts without intercepting plain Ctrl+- or Ctrl+=', () => {
  const { term, options } = setup();
  const key = term.attachCustomKeyEventHandler.mock.calls[0][0];
  const makeEvent = (overrides: Partial<KeyboardEvent>) =>
    ({
      type: 'keydown',
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
      ...overrides,
    }) as unknown as KeyboardEvent;

  const zoomIn = makeEvent({ key: '=', metaKey: true });
  expect(key(zoomIn)).toBe(false);
  expect(zoomIn.preventDefault).toHaveBeenCalledOnce();
  expect(options.onZoomIn).toHaveBeenCalledOnce();

  const zoomInCtrlShift = makeEvent({
    key: '+',
    ctrlKey: true,
    shiftKey: true,
  });
  expect(key(zoomInCtrlShift)).toBe(false);
  expect(options.onZoomIn).toHaveBeenCalledTimes(2);

  const zoomOut = makeEvent({ key: '-', metaKey: true });
  expect(key(zoomOut)).toBe(false);
  expect(zoomOut.preventDefault).toHaveBeenCalledOnce();
  expect(options.onZoomOut).toHaveBeenCalledOnce();

  const zoomReset = makeEvent({ key: '0', metaKey: true });
  expect(key(zoomReset)).toBe(false);
  expect(zoomReset.preventDefault).toHaveBeenCalledOnce();
  expect(options.onZoomReset).toHaveBeenCalledOnce();

  const ctrlDash = makeEvent({ key: '-', ctrlKey: true });
  expect(key(ctrlDash)).toBe(true);
  expect(ctrlDash.preventDefault).not.toHaveBeenCalled();
  expect(options.onZoomOut).toHaveBeenCalledOnce();

  const ctrlEquals = makeEvent({ key: '=', ctrlKey: true });
  expect(key(ctrlEquals)).toBe(true);
  expect(ctrlEquals.preventDefault).not.toHaveBeenCalled();
  expect(options.onZoomIn).toHaveBeenCalledTimes(2);
});
