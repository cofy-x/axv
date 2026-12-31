import {
  attachmentSize,
  DEFAULT_TERMINAL_SIZE,
  type TerminalSize,
} from '../../shared/terminal/terminal-size';
import type { TerminalSocket } from '../../shared/terminal/ws-buffers';
import type { TerminalState } from '../../shared/terminal/terminal-state';
import {
  TerminalInputQueue,
  TerminalOutputQueue,
} from '../../shared/terminal/ws-buffers';

export interface TerminalInfo {
  supported: boolean;
  shell?: string;
  reason?: string;
}

interface SessionOptions {
  baseURL: string;
  projectPath?: string;
  getInfo: (signal: AbortSignal) => Promise<TerminalInfo>;
  createSocket: (url: string) => TerminalSocket;
  write: (data: Uint8Array, done: () => void) => void;
  onState: (state: TerminalState) => void;
  onInputRejected: () => void;
}

/** One window owns one ephemeral PTY. A failed or ended session never reconnects. */
export class TerminalSession {
  private state: TerminalState = { phase: 'connecting' };
  private socket?: TerminalSocket;
  private readonly abort = new AbortController();
  private started = false;
  private disposed = false;
  private ready = false;
  private size = DEFAULT_TERMINAL_SIZE;
  private sentSize?: TerminalSize;
  private resizePending = false;
  private readonly input: TerminalInputQueue;
  private readonly output: TerminalOutputQueue;
  private connectTimer?: ReturnType<typeof setTimeout>;

  constructor(private readonly options: SessionOptions) {
    this.output = new TerminalOutputQueue(options.write);
    this.input = new TerminalInputQueue({
      connectedSocket: () =>
        !this.disposed && this.ready ? this.socket : undefined,
      resizeReady: () => this.resizePending,
      sendResize: (socket) => {
        socket.send(
          JSON.stringify({ resize: [this.size.cols, this.size.rows] }),
        );
        this.sentSize = this.size;
        this.resizePending = false;
      },
      onRejected: options.onInputRejected,
      onSendError: () =>
        this.fail(
          'Input could not be sent to the host shell. The session was ended.',
        ),
    });
  }

  getSnapshot() {
    return this.state;
  }

  async start() {
    if (this.started || this.disposed) return;
    this.started = true;
    this.connectTimer = setTimeout(
      () =>
        this.fail(
          'The host shell did not respond. Choose New Session to try again.',
        ),
      15_000,
    );
    try {
      const info = await this.options.getInfo(this.abort.signal);
      if (this.disposed || this.state.phase !== 'connecting') return;
      if (!info.supported) {
        this.stopConnection();
        this.publish({
          phase: 'unsupported',
          message:
            info.reason || 'Host terminals are not supported on this server.',
        });
        return;
      }
      this.publish({ phase: 'connecting', shell: info.shell });
      const url = new URL('/api/terminal', this.options.baseURL);
      url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
      url.searchParams.set('cols', String(this.size.cols));
      url.searchParams.set('rows', String(this.size.rows));
      this.sentSize = this.size;
      this.resizePending = false;
      if (this.options.projectPath !== undefined)
        url.searchParams.set('projectPath', this.options.projectPath);
      const socket = this.options.createSocket(url.href);
      this.socket = socket;
      socket.binaryType = 'arraybuffer';
      socket.onmessage = (event) => this.receive(event.data);
      socket.onerror = () =>
        this.fail(
          'The connection to the host shell failed. Choose New Session to try again.',
        );
      socket.onclose = (event) => {
        if (this.disposed) return;
        const ended = this.ready && event.code === 1000;
        this.stopConnection();
        this.publish({
          ...this.state,
          phase: ended ? 'ended' : 'error',
          message: ended
            ? undefined
            : event.reason ||
              'The host shell disconnected. Choose New Session to try again.',
        });
      };
    } catch (error) {
      if (!this.disposed && !this.abort.signal.aborted)
        this.fail(
          error instanceof Error
            ? error.message
            : 'The host shell could not be started.',
        );
    }
  }

  resize(cols: number, rows: number) {
    const next = attachmentSize(cols, rows);
    if (
      next.cols === this.size.cols &&
      next.rows === this.size.rows &&
      (!this.sentSize ||
        (this.sentSize.cols === next.cols && this.sentSize.rows === next.rows))
    ) {
      return;
    }
    this.size = next;
    this.resizePending =
      !this.sentSize ||
      this.sentSize.cols !== next.cols ||
      this.sentSize.rows !== next.rows;
    this.input.flush();
  }

  sendText(text: string) {
    return this.input.enqueue(new TextEncoder().encode(text));
  }

  sendBinary(text: string) {
    return this.input.enqueue(
      Uint8Array.from(text, (character) => character.charCodeAt(0) & 255),
    );
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.stopConnection();
    this.output.clear();
  }

  private publish(state: TerminalState) {
    if (this.disposed) return;
    this.state = state;
    this.options.onState(state);
  }

  private fail(message: string) {
    if (this.disposed || this.state.phase === 'error') return;
    this.stopConnection();
    this.publish({ ...this.state, phase: 'error', message });
  }

  private stopConnection() {
    clearTimeout(this.connectTimer);
    this.abort.abort();
    this.ready = false;
    this.sentSize = undefined;
    this.resizePending = false;
    this.input.clear();
    const socket = this.socket;
    this.socket = undefined;
    if (socket) {
      socket.onopen = socket.onmessage = socket.onerror = socket.onclose = null;
      if (socket.readyState < 2) socket.close(1000, 'Session closed');
    }
  }

  private receive(data: unknown) {
    if (this.disposed) return;
    if (typeof data === 'string') {
      try {
        const control: unknown = JSON.parse(data);
        if (!control || typeof control !== 'object')
          throw new Error('Invalid control');
        if ('error' in control && typeof control.error === 'string') {
          this.fail(control.error);
          return;
        }
        if ('ready' in control && control.ready === true && !this.ready) {
          clearTimeout(this.connectTimer);
          this.ready = true;
          this.publish({
            ...this.state,
            phase: 'connected',
            message: undefined,
          });
          this.input.flush();
          return;
        }
      } catch {
        this.fail('The terminal server sent an invalid message.');
        return;
      }
      this.fail('The terminal server sent an unexpected message.');
      return;
    }
    if (!(data instanceof ArrayBuffer)) {
      this.fail('The terminal server sent an invalid output frame.');
      return;
    }
    if (!this.output.enqueue(data)) {
      this.fail(
        'The shell produced more output than this browser could display. The session was ended.',
      );
    }
  }
}
