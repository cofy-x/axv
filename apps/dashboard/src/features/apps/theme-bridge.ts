export interface HostThemePayload {
  wallpaper: string;
  tokens: Record<string, string>;
}

const SYNCED_TOKENS = [
  '--ns-text',
  '--ns-face',
  '--ns-light',
  '--ns-mid',
  '--ns-shadow',
  '--ns-surface-raised',
  '--ns-accent',
  '--ns-accent-fg',
  '--ns-font',
  '--ns-font-mono',
  '--ns-raised',
  '--ns-recessed',
];

export function readHostTheme(wallpaper = 'slate'): HostThemePayload {
  const tokens: Record<string, string> = {};
  if (
    typeof globalThis.getComputedStyle === 'function' &&
    document?.documentElement
  ) {
    const computed = globalThis.getComputedStyle(document.documentElement);
    for (const name of SYNCED_TOKENS) {
      const value = computed.getPropertyValue(name).trim();
      if (value) tokens[name] = value;
    }
  }
  return { wallpaper, tokens };
}
