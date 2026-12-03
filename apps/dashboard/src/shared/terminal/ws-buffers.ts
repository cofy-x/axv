export const TERMINAL_INPUT_LIMIT = 1024 * 1024;
export const TERMINAL_OUTPUT_LIMIT = 4 * 1024 * 1024;
export const TERMINAL_HIGH_WATER = 64 * 1024;
export const TERMINAL_INPUT_FRAME = 16 * 1024;
export const GUEST_TERMINAL_INPUT_LIMIT = 256 * 1024;

export function enqueueChunkedBytes(
  queue: Uint8Array<ArrayBuffer>[],
  data: Uint8Array,
  chunkSize = TERMINAL_INPUT_FRAME,
): void {
  for (let offset = 0; offset < data.byteLength; offset += chunkSize)
    queue.push(data.slice(offset, offset + chunkSize));
}
