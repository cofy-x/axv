export const DEFAULT_TERMINAL_FONT_SIZE = 13;
export const MIN_TERMINAL_FONT_SIZE = 10;
export const MAX_TERMINAL_FONT_SIZE = 24;

const FONT_SIZE_STORAGE_KEY = 'axv.terminal.fontSize';

export function clampTerminalFontSize(size: number): number {
  if (!Number.isFinite(size)) return DEFAULT_TERMINAL_FONT_SIZE;
  return Math.max(
    MIN_TERMINAL_FONT_SIZE,
    Math.min(MAX_TERMINAL_FONT_SIZE, Math.round(size)),
  );
}

export function readTerminalFontSize(): number {
  try {
    const raw = globalThis.localStorage?.getItem(FONT_SIZE_STORAGE_KEY);
    if (raw == null || raw === '') return DEFAULT_TERMINAL_FONT_SIZE;
    return clampTerminalFontSize(Number(raw));
  } catch {
    return DEFAULT_TERMINAL_FONT_SIZE;
  }
}

export function writeTerminalFontSize(size: number): void {
  try {
    globalThis.localStorage?.setItem(
      FONT_SIZE_STORAGE_KEY,
      String(clampTerminalFontSize(size)),
    );
  } catch {
    // Ignore storage errors (e.g. private browsing or restricted contexts).
  }
}
