import { useCallback, useEffect, useState } from 'react';
import { Button } from '@cofy-x/axv-nextstep';
import { APIError, request } from '../../shared/api/http';

interface DoctorCheck {
  id: string;
  category: string;
  label: string;
  status: 'ok' | 'info' | 'warn' | 'fail';
  detail: string;
  fix?: string;
}

interface DoctorReport {
  platform: string;
  arch: string;
  version: string;
  profileHome: string;
  checks: DoctorCheck[];
  ok: number;
  info: number;
  warn: number;
  fail: number;
}

interface GCReport {
  dryRun: boolean;
  removed: { path: string; bytes: number; kind: string }[];
  reclaimedBytes: number;
  keptCount: number;
}

function formatMiB(bytes: number): string {
  if (bytes >= 1 << 20) return `${(bytes / (1 << 20)).toFixed(1)} MiB`;
  if (bytes >= 1 << 10) return `${(bytes / (1 << 10)).toFixed(1)} KiB`;
  return `${bytes} B`;
}

export function SystemDiagnosticsTab({
  interactive,
  onStatus,
}: {
  interactive: boolean;
  onStatus: (message: string) => void;
}) {
  const [report, setReport] = useState<DoctorReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [cleaning, setCleaning] = useState(false);
  const [error, setError] = useState('');
  const [localOnly, setLocalOnly] = useState(false);
  const [gcMessage, setGcMessage] = useState('');

  const refresh = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError('');
    setLocalOnly(false);
    try {
      const data = await request<DoctorReport>('/doctor', {
        signal,
        cache: 'no-store',
      });
      if (!signal?.aborted) setReport(data);
    } catch (failure) {
      if (signal?.aborted) return;
      if (failure instanceof APIError && failure.status === 403) {
        setLocalOnly(true);
        setError(
          'System diagnostics are available only on the computer running AXV.',
        );
      } else {
        setError(
          failure instanceof Error
            ? failure.message
            : 'Could not load system diagnostics.',
        );
      }
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!interactive) return;
    const controller = new AbortController();
    void refresh(controller.signal);
    return () => controller.abort();
  }, [interactive, refresh]);

  async function runCleanup() {
    if (cleaning) return;
    setCleaning(true);
    setGcMessage('');
    setError('');
    onStatus('Cleaning up stale files…');
    try {
      const result = await request<GCReport>('/gc', {
        method: 'POST',
      });
      const count = result.removed.length;
      const summary =
        count > 0
          ? `Removed ${count} stale artifact${count === 1 ? '' : 's'} (${formatMiB(result.reclaimedBytes)} reclaimed).`
          : 'No stale artifacts to remove.';
      setGcMessage(summary);
      onStatus(summary);
      void refresh();
    } catch (failure) {
      const msg =
        failure instanceof Error
          ? failure.message
          : 'Cleanup could not be completed.';
      setError(msg);
      onStatus('Cleanup failed.');
    } finally {
      setCleaning(false);
    }
  }

  return (
    <div className="preferences-system">
      <div className="preferences-row">
        <span className="preferences-row-label">
          <strong>System diagnostics</strong>
          {report && (
            <small className="preferences-row-status">
              {report.ok} ok · {report.info} info · {report.warn} warn ·{' '}
              {report.fail} fail
            </small>
          )}
        </span>
        <div className="preferences-system-actions">
          <Button disabled={loading || cleaning} onClick={() => void refresh()}>
            {loading ? 'Checking…' : 'Refresh'}
          </Button>
          {!localOnly && (
            <Button
              disabled={cleaning || loading}
              onClick={() => void runCleanup()}
            >
              {cleaning ? 'Cleaning…' : 'Clean up stale files'}
            </Button>
          )}
        </div>
      </div>

      {error && (
        <p className="preferences-system-error" role="alert">
          {error}
        </p>
      )}
      {gcMessage && (
        <p className="preferences-system-message" role="status">
          {gcMessage}
        </p>
      )}

      {report && (
        <>
          <dl className="info-list preferences-system-meta">
            <dt>Version</dt>
            <dd>
              <code>{report.version}</code>
            </dd>
            <dt>Platform</dt>
            <dd>
              {report.platform}/{report.arch}
            </dd>
            <dt>Profile</dt>
            <dd>
              <code>{report.profileHome}</code>
            </dd>
          </dl>
          <ul
            className="preferences-system-checks"
            aria-label="Diagnostic checks"
          >
            {report.checks.map((check) => (
              <li key={check.id} data-status={check.status}>
                <span className="preferences-check-badge">
                  {check.status.toUpperCase()}
                </span>
                <div>
                  <strong>{check.label}</strong>
                  <p>{check.detail}</p>
                  {check.fix && (
                    <p className="preferences-check-fix">
                      Fix: <code>{check.fix}</code>
                    </p>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
