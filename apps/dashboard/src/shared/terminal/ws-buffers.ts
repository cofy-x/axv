export const TERMINAL_INPUT_LIMIT = 1024 * 1024;
export const TERMINAL_OUTPUT_LIMIT = 4 * 1024 * 1024;
export const TERMINAL_HIGH_WATER = 64 * 1024;
export const TERMINAL_INPUT_FRAME = 16 * 1024;
export const GUEST_TERMINAL_INPUT_LIMIT = 256 * 1024;

export function* chunkedBytes(
  data: Uint8Array,
  chunkSize = TERMINAL_INPUT_FRAME,
) {
  for (let offset = 0; offset < data.byteLength; offset += chunkSize)
    yield data.slice(offset, offset + chunkSize);
}

export function enqueueChunkedBytes(
  queue: Uint8Array<ArrayBuffer>[],
  data: Uint8Array,
  chunkSize = TERMINAL_INPUT_FRAME,
): void {
  for (const chunk of chunkedBytes(data, chunkSize)) queue.push(chunk);
}

export type TerminalSocket = Pick<
  WebSocket,
  | 'readyState'
  | 'bufferedAmount'
  | 'binaryType'
  | 'send'
  | 'close'
  | 'onopen'
  | 'onmessage'
  | 'onerror'
  | 'onclose'
>;

type SendSocket = Pick<
  TerminalSocket,
  'readyState' | 'bufferedAmount' | 'send'
>;

interface InputOptions {
  connectedSocket: () => SendSocket | undefined;
  resizeReady: (hasInput: boolean) => boolean;
  sendResize: (socket: SendSocket) => void;
  onRejected: () => void;
  onSendError: () => void;
}

export class TerminalInputQueue {
  private frames: Uint8Array<ArrayBuffer>[] = [];
  private bytes = 0;
  private timer?: ReturnType<typeof setTimeout>;

  constructor(private readonly options: InputOptions) {}

  enqueue(data: Uint8Array) {
    const socket = this.options.connectedSocket();
    if (!socket) return false;
    if (
      this.bytes + socket.bufferedAmount + data.byteLength >
      TERMINAL_INPUT_LIMIT
    ) {
      this.options.onRejected();
      return false;
    }
    enqueueChunkedBytes(this.frames, data);
    this.bytes += data.byteLength;
    this.flush();
    return true;
  }

  flush() {
    const socket = this.options.connectedSocket();
    if (!socket || socket.readyState !== 1) return;
    clearTimeout(this.timer);
    try {
      const resizeReady = this.options.resizeReady(this.frames.length > 0);
      if (resizeReady && socket.bufferedAmount < TERMINAL_HIGH_WATER)
        this.options.sendResize(socket);
      while (
        this.frames.length &&
        socket.bufferedAmount < TERMINAL_HIGH_WATER
      ) {
        const data = this.frames.shift()!;
        this.bytes -= data.byteLength;
        socket.send(data);
      }
      if (this.frames.length || this.options.resizeReady(false))
        this.timer = setTimeout(() => this.flush(), 16);
    } catch {
      this.options.onSendError();
    }
  }

  clear() {
    clearTimeout(this.timer);
    this.frames = [];
    this.bytes = 0;
  }
}

export class TerminalOutputQueue {
  private frames: Uint8Array[] = [];
  private bytes = 0;
  private writing = false;
  private generation = 0;

  constructor(
    private readonly write: (data: Uint8Array, done: () => void) => void,
  ) {}

  enqueue(data: ArrayBuffer) {
    if (this.bytes + data.byteLength > TERMINAL_OUTPUT_LIMIT) return false;
    if (data.byteLength) {
      this.frames.push(new Uint8Array(data));
      this.bytes += data.byteLength;
      this.flush();
    }
    return true;
  }

  private flush() {
    if (this.writing) return;
    const data = this.frames.shift();
    if (!data) return;
    const generation = this.generation;
    this.writing = true;
    this.write(data, () => {
      if (generation !== this.generation) return;
      this.bytes -= data.byteLength;
      this.writing = false;
      this.flush();
    });
  }

  clear() {
    this.generation++;
    this.frames = [];
    this.bytes = 0;
    this.writing = false;
  }
}
