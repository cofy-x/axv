import { afterEach, describe, expect, it, vi } from 'vitest';
import { FitAddon } from '@xterm/addon-fit';
import { canTransferWindowFocus } from '../desktop/focus-transfer';
import { createShellTerminal } from './shell-terminal';

vi.mock('../desktop/focus-transfer');

function setup() {
  const host = { clientWidth: 640, clientHeight: 480 };
  let notifyResize!: () => void;
  let frame: FrameRequestCallback | undefined;
  let ready!: () => void;
  const fonts = new Promise<void>((resolve) => {
    ready = resolve;
  });
  const disconnect = vi.fn();
  const requestFrame = vi.fn((callback: FrameRequestCallback) => {
    frame = callback;
    return 1;
  });
  vi.stubGlobal('document', { fonts: { ready: fonts } });
  vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: () => 'mono' }));
  vi.stubGlobal('requestAnimationFrame', requestFrame);
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        notifyResize = callback;
      }
      observe() {}
      disconnect = disconnect;
    },
  );
  vi.mocked(canTransferWindowFocus).mockReturnValue(true);
  const { term, observeSize } = createShellTerminal(host as HTMLElement);
  const open = vi.spyOn(term, 'open').mockImplementation(() => {});
  const focus = vi.spyOn(term, 'focus').mockImplementation(() => {});
  const dimensions = vi.spyOn(FitAddon.prototype, 'proposeDimensions');
  dimensions.mockReturnValue({ cols: 85, rows: 32 });
  const connection = { resize: vi.fn(), start: vi.fn(async () => {}) };
  const mayFocus = vi.fn(() => true);
  const stop = observeSize('Shell input', connection, mayFocus);
  return {
    host,
    open,
    focus,
    dimensions,
    connection,
    mayFocus,
    ready,
    disconnect,
    requestFrame,
    resize: notifyResize,
    runFrame() {
      if (!frame) throw new Error('No animation frame scheduled.');
      const callback = frame;
      frame = undefined;
      callback(0);
    },
    dispose() {
      stop();
      term.dispose();
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('shell terminal sizing', () => {
  it('waits for visible width and height, then fits before starting and focuses once', async () => {
    const f = setup();
    f.host.clientWidth = 0;
    f.runFrame();
    f.host.clientWidth = 640;
    f.host.clientHeight = 0;
    f.resize();
    f.runFrame();
    expect(f.open).not.toHaveBeenCalled();
    expect(f.connection.start).not.toHaveBeenCalled();

    f.host.clientHeight = 480;
    f.resize();
    f.runFrame();
    expect(f.open).toHaveBeenCalledWith(f.host);
    expect(f.connection.resize).toHaveBeenCalledWith(85, 32);
    expect(f.connection.resize).toHaveBeenCalledBefore(f.connection.start);
    expect(f.connection.start).toHaveBeenCalledBefore(f.focus);

    f.dimensions.mockReturnValue({ cols: 999, rows: 0 });
    f.ready();
    await Promise.resolve();
    f.runFrame();
    expect(f.connection.resize).toHaveBeenLastCalledWith(500, 1);
    expect(f.connection.start).toHaveBeenCalledTimes(2);
    expect(f.open).toHaveBeenCalledTimes(1);
    expect(f.focus).toHaveBeenCalledTimes(1);
    f.dispose();
  });

  it.each(['inactive window', 'another focused control'])(
    'preserves focus with %s at first open',
    (reason) => {
      const f = setup();
      if (reason === 'inactive window') f.mayFocus.mockReturnValue(false);
      else vi.mocked(canTransferWindowFocus).mockReturnValue(false);
      f.runFrame();
      expect(f.open).toHaveBeenCalledTimes(1);
      expect(f.focus).not.toHaveBeenCalled();
      f.dispose();
    },
  );

  it('ignores queued frames and late font readiness after cleanup', async () => {
    const f = setup();
    f.dispose();
    expect(f.disconnect).toHaveBeenCalledOnce();
    expect(cancelAnimationFrame).toHaveBeenLastCalledWith(1);
    f.runFrame();
    f.ready();
    await Promise.resolve();
    expect(f.requestFrame).toHaveBeenCalledOnce();
    expect(f.open).not.toHaveBeenCalled();
    expect(f.connection.start).not.toHaveBeenCalled();
  });
});
