export interface MobileTerminalKeybarProps {
  disabled: boolean;
  ctrlActive: boolean;
  onToggleCtrl: () => void;
  onSend: (sequence: string) => void;
  onPaste?: () => void;
}

/**
 * Converts a single printable ASCII character into its Ctrl+key control byte
 * when sticky Ctrl is armed on a mobile/touch keyboard.
 */
export function applyCtrlModifier(data: string): string | null {
  if (data.length !== 1) return null;
  const code = data.charCodeAt(0);
  if (code >= 0x61 && code <= 0x7a) {
    // a-z -> 0x01-0x1a
    return String.fromCharCode(code - 0x60);
  }
  if (code >= 0x40 && code <= 0x5f) {
    // @, A-Z, [, \, ], ^, _ -> 0x00-0x1f
    return String.fromCharCode(code - 0x40);
  }
  return null;
}

type TouchKeyIconName =
  'arrow-up' | 'arrow-down' | 'arrow-left' | 'arrow-right' | 'enter';

function TouchKeyIcon({ icon }: { icon: TouchKeyIconName }) {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinejoin="miter"
      aria-hidden="true"
      focusable="false"
    >
      {icon === 'arrow-up' ? (
        <path d="M8 13V3.5M4 7.5 8 3.5l4 4" />
      ) : icon === 'arrow-down' ? (
        <path d="M8 3v9.5M4 8.5l4 4 4-4" />
      ) : icon === 'arrow-left' ? (
        <path d="M13 8H3.5M7.5 4 3.5 8l4 4" />
      ) : icon === 'arrow-right' ? (
        <path d="M3 8h9.5M8.5 4l4 4-4 4" />
      ) : (
        <path d="M13 3.5V9.5H3.5M6.5 6.5 3.5 9.5l3 3" />
      )}
    </svg>
  );
}

interface TouchKeySpec {
  label?: string;
  icon?: TouchKeyIconName;
  ariaLabel: string;
  sequence: string;
}

const KEYS: readonly TouchKeySpec[] = [
  { label: 'Esc', ariaLabel: 'Escape', sequence: '\x1b' },
  { label: 'Tab', ariaLabel: 'Tab', sequence: '\t' },
  { label: '^C', ariaLabel: 'Ctrl+C', sequence: '\x03' },
  { label: '^D', ariaLabel: 'Ctrl+D', sequence: '\x04' },
  { icon: 'arrow-up', ariaLabel: 'Arrow Up', sequence: '\x1b[A' },
  { icon: 'arrow-down', ariaLabel: 'Arrow Down', sequence: '\x1b[B' },
  { icon: 'arrow-left', ariaLabel: 'Arrow Left', sequence: '\x1b[D' },
  { icon: 'arrow-right', ariaLabel: 'Arrow Right', sequence: '\x1b[C' },
  { label: 'PgUp', ariaLabel: 'Send Page Up', sequence: '\x1b[5~' },
  { label: 'PgDn', ariaLabel: 'Send Page Down', sequence: '\x1b[6~' },
  { label: '/', ariaLabel: 'Slash', sequence: '/' },
  { label: '-', ariaLabel: 'Dash', sequence: '-' },
  { icon: 'enter', ariaLabel: 'Enter', sequence: '\r' },
];

export function MobileTerminalKeybar({
  disabled,
  ctrlActive,
  onToggleCtrl,
  onSend,
  onPaste,
}: MobileTerminalKeybarProps) {
  const keepFocus = (event: React.PointerEvent<HTMLButtonElement>) => {
    // Keep xterm's hidden textarea focused so soft keyboards stay open on phones.
    event.preventDefault();
  };

  return (
    <div
      className="terminal-touch-keybar"
      role="toolbar"
      aria-label="Terminal touch keys"
      data-testid="terminal-touch-keybar"
    >
      <button
        type="button"
        className={`terminal-touch-key${ctrlActive ? ' is-active' : ''}`}
        aria-label="Ctrl modifier"
        aria-pressed={ctrlActive}
        disabled={disabled}
        onPointerDown={keepFocus}
        onClick={onToggleCtrl}
      >
        Ctrl
      </button>
      {onPaste && (
        <button
          type="button"
          className="terminal-touch-key"
          aria-label="Paste"
          disabled={disabled}
          onPointerDown={keepFocus}
          onClick={onPaste}
        >
          Paste
        </button>
      )}
      {KEYS.map((key) => (
        <button
          key={key.ariaLabel}
          type="button"
          className="terminal-touch-key"
          aria-label={key.ariaLabel}
          disabled={disabled}
          onPointerDown={keepFocus}
          onClick={() => onSend(key.sequence)}
        >
          {key.icon ? <TouchKeyIcon icon={key.icon} /> : key.label}
        </button>
      ))}
    </div>
  );
}
