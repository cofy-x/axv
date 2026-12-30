import { createElement, useId } from 'react';
import type {
  ButtonHTMLAttributes,
  ComponentPropsWithRef,
  InputHTMLAttributes,
  ReactNode,
  SelectHTMLAttributes,
} from 'react';

export { PixelIcon, PixelIconProvider } from './PixelIcon';
export type { PixelIconRenderer, PixelIconStroke } from './PixelIcon';

export function Button({
  primary = false,
  className = '',
  children,
  onPointerDown,
  onClick,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { primary?: boolean }) {
  return (
    <button
      type="button"
      className={`ns-button ${primary ? 'ns-default' : ''} ${className}`}
      {...props}
      onPointerDown={(event) => {
        // Safari does not focus buttons on pointer activation. Modal openers must
        // have a stable focus target before their click handler opens the dialog.
        if (event.button === 0)
          event.currentTarget.focus({ preventScroll: true });
        onPointerDown?.(event);
      }}
      onClick={(event) => {
        // WebKit's intervening native mousedown can undo pointerdown focus.
        // Reaffirm it at activation, before application code opens a modal/menu.
        event.currentTarget.focus({ preventScroll: true });
        onClick?.(event);
      }}
    >
      {children}
    </button>
  );
}

type ButtonIcon =
  | 'more'
  | 'attachment'
  | 'copy'
  | 'paste'
  | 'refresh'
  | 'back'
  | 'up'
  | 'sort-ascending'
  | 'sort-descending'
  | 'page-up'
  | 'page-down';

/** Original monochrome drawings shared by window chrome and small controls. */
export function WindowControlIcon({
  icon,
}: {
  icon:
    | 'minimize'
    | 'menu'
    | 'shade'
    | 'unshade'
    | 'maximize'
    | 'restore'
    | 'overview'
    | 'close';
}) {
  return (
    <svg
      className="ns-control-icon"
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinejoin="miter"
      aria-hidden="true"
      focusable="false"
    >
      {icon === 'minimize' ? (
        <>
          <path d="M3 3h10v10H3z" />
          <path d="M5 9h6v2H5z" fill="currentColor" stroke="none" />
        </>
      ) : icon === 'menu' || icon === 'unshade' ? (
        <path d="m4 6 4 4 4-4" />
      ) : icon === 'shade' ? (
        <path d="m4 10 4-4 4 4" />
      ) : icon === 'maximize' ? (
        <path d="M3 3h10v10H3zM3 5h10" />
      ) : icon === 'restore' ? (
        <path d="M6 6h7v7H6zM3 10V3h7v3" />
      ) : icon === 'overview' ? (
        <path
          fill="currentColor"
          fillRule="evenodd"
          stroke="none"
          shapeRendering="crispEdges"
          d="M1 1h10v4H9V3H3v6h2v2H1zM5 5h10v10H5zM7 7h6v1H7zM7 9h6v4H7z"
        />
      ) : (
        <path d="m4 4 8 8M12 4l-8 8" />
      )}
    </svg>
  );
}

export function IconButton({
  icon,
  label,
  className = '',
  title = label,
  ...props
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children' | 'aria-label'> & {
  icon: ButtonIcon;
  label: string;
}) {
  return (
    <Button
      {...props}
      className={`ns-icon-button ${className}`}
      aria-label={label}
      title={title}
    >
      <svg
        width="16"
        height="16"
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="miter"
        aria-hidden="true"
        focusable="false"
      >
        {icon === 'more' ? (
          <path
            fill="currentColor"
            stroke="none"
            d="M2 7h2v2H2zM7 7h2v2H7zM12 7h2v2h-2z"
          />
        ) : icon === 'attachment' ? (
          <path d="m6 6 4-4a2.8 2.8 0 0 1 4 4l-7 7a3.5 3.5 0 0 1-5-5l7-7m-4 8 5-5a.7.7 0 0 1 1 1l-5 5" />
        ) : icon === 'copy' ? (
          <>
            <path d="M4 11H2V2h8v2" />
            <path d="M6 6h8v8H6z" />
          </>
        ) : icon === 'paste' ? (
          <>
            <path d="M5 3H3v11h10V3h-2M5 7h6M5 10h6" />
            <path d="M5 2h6v3H5z" />
          </>
        ) : icon === 'refresh' ? (
          <path d="M13 6a5 5 0 1 0 0 5M13 2v4H9" />
        ) : icon === 'back' ? (
          <path d="m7 3-5 5 5 5M2 8h12" />
        ) : icon === 'up' ? (
          <path d="m3 7 5-5 5 5M8 2v12" />
        ) : icon === 'sort-ascending' ? (
          <path d="M1 3h3M1 8h5M1 13h7M12 14V2m-3 3 3-3 3 3" />
        ) : icon === 'sort-descending' ? (
          <path d="M1 3h7M1 8h5M1 13h3M12 2v12m-3-3 3 3 3-3" />
        ) : icon === 'page-up' ? (
          <path d="M2 2h12M4 9l4-4 4 4M8 5v9" />
        ) : (
          <path d="M2 14h12M4 7l4 4 4-4M8 2v9" />
        )}
      </svg>
    </Button>
  );
}

export function Field({
  label,
  className = '',
  id,
  ...props
}: InputHTMLAttributes<HTMLInputElement> & { label?: ReactNode }) {
  const generated = useId();
  const inputId = id || generated;
  const input = (
    <input id={inputId} className={`ns-field ${className}`} {...props} />
  );
  return label ? (
    <label className="ns-field-label" htmlFor={inputId}>
      {label}
      {input}
    </label>
  ) : (
    input
  );
}

export function Select({
  label,
  className = '',
  children,
  id,
  ...props
}: SelectHTMLAttributes<HTMLSelectElement> & { label?: ReactNode }) {
  const generated = useId();
  const selectId = id || generated;
  const select = (
    <span className={`ns-select ${className}`}>
      <select id={selectId} {...props}>
        <button type="button" aria-hidden="true">
          {createElement('selectedcontent')}
        </button>
        {children}
      </select>
      <span aria-hidden="true" className="ns-select-arrows">
        <svg viewBox="0 0 10 14" width="10" height="14" focusable="false">
          <path d="M2.25 5.25 5 2.5 7.75 5.25M2.25 8.75 5 11.5 7.75 8.75" />
        </svg>
      </span>
    </span>
  );
  return label ? (
    <label className="ns-field-label" htmlFor={selectId}>
      {label}
      {select}
    </label>
  ) : (
    select
  );
}

export function Checkbox({
  children,
  label,
  className = '',
  ...props
}: Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> & {
  label?: ReactNode;
}) {
  return (
    <label className={`ns-checkbox ${className}`}>
      <input type="checkbox" {...props} />
      <span>{label ?? children}</span>
    </label>
  );
}

export function ButtonGroup({
  children,
  label,
  className = '',
}: {
  children: ReactNode;
  label: string;
  className?: string;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className={`ns-button-group ${className}`}
    >
      {children}
    </div>
  );
}

export function Tabs({
  tabs,
  value,
  onChange,
  children,
  label = 'Tabs',
}: {
  tabs: {
    id: string;
    label: string;
    content?: ReactNode;
    disabled?: boolean;
  }[];
  value: string;
  onChange: (id: string) => void;
  children?: ReactNode;
  label?: string;
}) {
  const prefix = useId();
  return (
    <div className="ns-tabs">
      <div
        role="tablist"
        aria-label={label}
        className="ns-tab-list"
        onKeyDown={(event) => {
          if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key))
            return;
          event.preventDefault();
          const available = tabs.filter((tab) => !tab.disabled);
          const current = available.findIndex((tab) => tab.id === value);
          const index =
            event.key === 'Home'
              ? 0
              : event.key === 'End'
                ? available.length - 1
                : (current +
                    (event.key === 'ArrowRight' ? 1 : -1) +
                    available.length) %
                  available.length;
          const next = available[index];
          if (next) {
            onChange(next.id);
            document.getElementById(`${prefix}-${next.id}`)?.focus();
          }
        }}
      >
        {tabs.map((tab) => (
          <button
            type="button"
            id={`${prefix}-${tab.id}`}
            key={tab.id}
            role="tab"
            disabled={tab.disabled}
            aria-selected={tab.id === value}
            aria-controls={`${prefix}-panel`}
            tabIndex={tab.id === value ? 0 : -1}
            onClick={(event) => {
              event.currentTarget.focus({ preventScroll: true });
              onChange(tab.id);
            }}
          >
            {tab.label}
          </button>
        ))}
      </div>
      <div
        id={`${prefix}-panel`}
        role="tabpanel"
        aria-labelledby={`${prefix}-${value}`}
        className="ns-tab-panel"
      >
        {tabs.find((tab) => tab.id === value)?.content ?? children}
      </div>
    </div>
  );
}

export function StatusBar({
  children,
  className = '',
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div role="status" className={`ns-status ${className}`}>
      {children}
    </div>
  );
}

export function Radio({
  label,
  children,
  className = '',
  ...props
}: Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> & {
  label?: ReactNode;
}) {
  return (
    <label className={`ns-radio ${className}`}>
      <input type="radio" {...props} />
      <span>{label ?? children}</span>
    </label>
  );
}

export function TextArea({
  label,
  id,
  className = '',
  ...props
}: ComponentPropsWithRef<'textarea'> & { label?: ReactNode }) {
  const generated = useId();
  const inputId = id ?? generated;
  const input = (
    <textarea id={inputId} className={`ns-textarea ${className}`} {...props} />
  );
  return label ? (
    <label className="ns-field-label" htmlFor={inputId}>
      {label}
      {input}
    </label>
  ) : (
    input
  );
}
