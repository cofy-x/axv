import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clampTerminalFontSize,
  DEFAULT_TERMINAL_FONT_SIZE,
  MAX_TERMINAL_FONT_SIZE,
  MIN_TERMINAL_FONT_SIZE,
  readTerminalFontSize,
  writeTerminalFontSize,
} from './terminal-font';

function createMemoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: vi.fn((key: string) => data.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => {
      data.set(key, value);
    }),
    data,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('terminal font size', () => {
  it('clamps values to the supported integer range and falls back on non-finite input', () => {
    expect(clampTerminalFontSize(Number.NaN)).toBe(DEFAULT_TERMINAL_FONT_SIZE);
    expect(clampTerminalFontSize(Number.POSITIVE_INFINITY)).toBe(
      DEFAULT_TERMINAL_FONT_SIZE,
    );
    expect(clampTerminalFontSize(5)).toBe(MIN_TERMINAL_FONT_SIZE);
    expect(clampTerminalFontSize(40)).toBe(MAX_TERMINAL_FONT_SIZE);
    expect(clampTerminalFontSize(14.6)).toBe(15);
    expect(clampTerminalFontSize(14.2)).toBe(14);
  });

  it('persists and restores valid values from localStorage', () => {
    const storage = createMemoryStorage();
    vi.stubGlobal('localStorage', storage);
    expect(readTerminalFontSize()).toBe(DEFAULT_TERMINAL_FONT_SIZE);
    writeTerminalFontSize(16.4);
    expect(readTerminalFontSize()).toBe(16);
    writeTerminalFontSize(99);
    expect(readTerminalFontSize()).toBe(MAX_TERMINAL_FONT_SIZE);
    storage.data.set('axv.terminal.fontSize', 'not-a-number');
    expect(readTerminalFontSize()).toBe(DEFAULT_TERMINAL_FONT_SIZE);
    storage.data.set('axv.terminal.fontSize', '');
    expect(readTerminalFontSize()).toBe(DEFAULT_TERMINAL_FONT_SIZE);
  });

  it('handles missing or throwing localStorage gracefully', () => {
    vi.stubGlobal('localStorage', undefined);
    expect(readTerminalFontSize()).toBe(DEFAULT_TERMINAL_FONT_SIZE);
    expect(() => writeTerminalFontSize(15)).not.toThrow();

    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('quota');
      },
    });
    expect(readTerminalFontSize()).toBe(DEFAULT_TERMINAL_FONT_SIZE);
    expect(() => writeTerminalFontSize(15)).not.toThrow();
  });
});
