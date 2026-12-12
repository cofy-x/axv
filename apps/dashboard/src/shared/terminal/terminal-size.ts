export interface TerminalSize {
  readonly cols: number;
  readonly rows: number;
}

export const DEFAULT_TERMINAL_SIZE: TerminalSize = Object.freeze({
  cols: 80,
  rows: 24,
});

/** Bound a measured size to the PTY protocol limits. */
export function clampTerminalSize(cols: number, rows: number): TerminalSize {
  return {
    cols: Math.max(2, Math.min(500, cols)),
    rows: Math.max(1, Math.min(200, rows)),
  };
}

/** Host and Codex attachment requests use integer cells and fall back to minimum dimensions. */
export function attachmentSize(cols: number, rows: number): TerminalSize {
  return clampTerminalSize(
    Number.isFinite(cols) ? Math.floor(cols) : 0,
    Number.isFinite(rows) ? Math.floor(rows) : 0,
  );
}
