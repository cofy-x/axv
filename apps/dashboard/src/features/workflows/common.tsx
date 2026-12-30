import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Button, Field, PixelIcon, TextArea } from '@cofy-x/axv-nextstep';
import { formatErrorMessage } from '../../shared/api/http';
import { label, statusTone } from './model';

export function useUnsavedChanges(dirty: boolean) {
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    globalThis.addEventListener('beforeunload', warn);
    return () => globalThis.removeEventListener('beforeunload', warn);
  }, [dirty]);
}

export function useOperation() {
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const current = useRef<AbortController | null>(null);
  useEffect(() => () => current.current?.abort(), []);
  const execute = useCallback(
    (name: string, work: (signal: AbortSignal) => Promise<void>) => {
      if (current.current) return;
      const controller = new AbortController();
      current.current = controller;
      setBusy(name);
      setError('');
      void work(controller.signal)
        .catch((error: unknown) => {
          if (!controller.signal.aborted) setError(formatErrorMessage(error));
        })
        .finally(() => {
          if (!controller.signal.aborted) setBusy('');
          if (current.current === controller) current.current = null;
        });
    },
    [],
  );
  return {
    execute,
    busy,
    error,
    setError,
    cancel() {
      current.current?.abort();
      current.current = null;
      setBusy('');
    },
  };
}

export function Notice({
  error,
  busy,
  onCancel,
}: {
  error?: string;
  busy?: string;
  onCancel?: () => void;
}) {
  if (error)
    return (
      <div className="app-error" role="alert">
        {error}
      </div>
    );
  if (busy)
    return (
      <div className="wf-wait wf-row" role="status">
        <PixelIcon name="clock" size={18} />
        {busy}
        {onCancel && <Button onClick={onCancel}>Cancel request</Button>}
      </div>
    );
  return null;
}

export function Status({ value }: { value: string }) {
  return (
    <strong className="wf-status" data-tone={statusTone(value)}>
      {label(value)}
    </strong>
  );
}

export function Section({
  title,
  children,
  open,
  className,
}: {
  title: ReactNode;
  children: ReactNode;
  open?: boolean;
  className?: string;
}) {
  return (
    <details
      className={className ? `wf-section ${className}` : 'wf-section'}
      open={open}
    >
      <summary className="ns-disclosure">{title}</summary>
      <div className="wf-stack">{children}</div>
    </details>
  );
}

export function Lines({
  label,
  values,
  onChange,
  placeholder,
}: {
  label: string;
  values?: string[];
  onChange: (rows: string[]) => void;
  placeholder?: string;
}) {
  return (
    <TextArea
      label={label}
      rows={2}
      className="wf-lines"
      placeholder={placeholder}
      value={values?.join('\n') ?? ''}
      onChange={(e) => onChange(e.currentTarget.value.split('\n'))}
      onBlur={(e) => {
        const lines = e.currentTarget.value.split('\n').filter((v) => v.trim());
        if (lines.length !== (values?.length ?? 0)) onChange(lines);
      }}
    />
  );
}

export function NumberField({
  label,
  value,
  min,
  max,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (number: number) => void;
}) {
  return (
    <Field
      type="number"
      label={label}
      value={Number.isNaN(value) ? '' : value}
      min={min}
      max={max}
      required
      onChange={(e) => onChange(e.currentTarget.valueAsNumber)}
    />
  );
}
