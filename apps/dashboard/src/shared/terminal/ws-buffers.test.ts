import { afterEach, expect, it, vi } from 'vitest';
import {
  TerminalInputQueue,
  TerminalOutputQueue,
  TERMINAL_HIGH_WATER,
  TERMINAL_INPUT_FRAME,
  TERMINAL_INPUT_LIMIT,
  TERMINAL_OUTPUT_LIMIT,
} from './ws-buffers';

afterEach(() => {
  vi.useRealTimers();
});

it('accounts for buffered socket bytes, then drains copied frames after the pending resize', async () => {
  vi.useFakeTimers();
  const socket = {
    bufferedAmount: TERMINAL_HIGH_WATER,
    readyState: 1 as const,
    send: vi.fn(),
  };
  let resizePending = true;
  const onRejected = vi.fn();
  const queue = new TerminalInputQueue({
    connectedSocket: () => socket,
    resizeReady: () => resizePending,
    sendResize: () => {
      socket.send('resize');
      resizePending = false;
    },
    onRejected,
    onSendError: vi.fn(),
  });
  const data = new Uint8Array(TERMINAL_INPUT_FRAME + 1).fill(5);
  expect(queue.enqueue(data)).toBe(true);
  data.fill(7);
  expect(
    queue.enqueue(new Uint8Array(TERMINAL_INPUT_LIMIT - socket.bufferedAmount)),
  ).toBe(false);
  expect(onRejected).toHaveBeenCalledOnce();
  socket.bufferedAmount = 0;
  await vi.advanceTimersByTimeAsync(15);
  expect(socket.send).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(
    socket.send.mock.calls.map(([frame]) =>
      typeof frame === 'string' ? frame : [frame.length, frame[0]],
    ),
  ).toEqual(['resize', [TERMINAL_INPUT_FRAME, 5], [1, 5]]);
  queue.clear();
});

it('counts in-flight writes and ignores their acknowledgments after a screen reset', () => {
  const write = vi.fn<(data: Uint8Array, done: () => void) => void>();
  const queue = new TerminalOutputQueue(write);
  expect(queue.enqueue(new ArrayBuffer(TERMINAL_OUTPUT_LIMIT))).toBe(true);
  expect(queue.enqueue(new ArrayBuffer(1))).toBe(false);
  const acknowledgeOld = write.mock.calls[0][1];
  queue.clear();
  expect(queue.enqueue(new ArrayBuffer(3))).toBe(true);
  expect(queue.enqueue(new ArrayBuffer(2))).toBe(true);
  acknowledgeOld();
  expect(write).toHaveBeenCalledTimes(2);
  write.mock.calls[1][1]();
  expect(write.mock.calls.map(([data]) => data.byteLength)).toEqual([
    TERMINAL_OUTPUT_LIMIT,
    3,
    2,
  ]);
});
