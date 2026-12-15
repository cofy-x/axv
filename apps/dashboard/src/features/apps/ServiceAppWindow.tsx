import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@cofy-x/axv-nextstep';
import type { DesktopAPI, DesktopWindow } from '@cofy-x/axv-nextstep';
import { appsApi } from './api';
import { registerWindowExternalUrl, registerWindowReload } from './runtime';
import type { AppRecord, ServiceLaunchResult } from './types';

interface ServiceAppWindowProps {
  window: DesktopWindow;
  desktop: DesktopAPI;
  interactive: boolean;
  storeId: string;
  app?: AppRecord;
  unavailable: string;
}

export function ServiceAppWindow({
  window: win,
  desktop,
  interactive,
  storeId,
  app,
  unavailable,
}: ServiceAppWindowProps) {
  const [launch, setLaunch] = useState<ServiceLaunchResult>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [epoch, setEpoch] = useState(0);
  const [dismissedNote, setDismissedNote] = useState(false);
  const seqRef = useRef(0);
  const appId = app?.id ?? '';
  const generation = app?.generation ?? 0;
  const enabled = !!app?.installed && !!app?.enabled;

  const openExternal = useCallback((url?: string) => {
    if (!url) return;
    window.open(url, '_blank', 'noopener,noreferrer');
  }, []);

  const load = useCallback(async () => {
    if (!appId || !enabled || unavailable) return;
    const seq = ++seqRef.current;
    setLoading(true);
    setError('');
    setDismissedNote(false);
    try {
      const result = await appsApi.launchService(storeId, appId);
      if (seq !== seqRef.current) return;
      setLaunch(result);
      setEpoch((prev) => prev + 1);
    } catch (failure) {
      if (seq !== seqRef.current) return;
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      if (seq === seqRef.current) setLoading(false);
    }
  }, [appId, enabled, storeId, unavailable]);

  useEffect(() => {
    if (unavailable || !enabled) {
      seqRef.current++;
      setLaunch(undefined);
      return;
    }
    void load();
  }, [enabled, generation, load, unavailable]);

  useEffect(() => {
    return registerWindowReload(win.id, () => {
      void load();
    });
  }, [load, win.id]);

  useEffect(() => {
    return registerWindowExternalUrl(win.id, () => launch?.externalUrl);
  }, [launch?.externalUrl, win.id]);

  const showFrame =
    !unavailable &&
    enabled &&
    !!launch?.embedUrl &&
    (launch.mode === 'embed' || launch.mode === 'remote-fallback');

  return (
    <div className="installed-app-window">
      {unavailable && (
        <div className="installed-app-notice" role="status">
          <p>{unavailable}</p>
          <Button onClick={() => desktop.openApp('applications')}>
            Application Manager
          </Button>
        </div>
      )}

      {!unavailable && error && (
        <div className="installed-app-notice app-error" role="alert">
          <p>{error}</p>
          <Button onClick={() => void load()}>Retry</Button>
        </div>
      )}

      {!unavailable && !error && loading && !launch && (
        <p className="installed-app-notice" role="status">
          Connecting to {app?.title || appId}…
        </p>
      )}

      {!unavailable &&
        !error &&
        launch &&
        (launch.mode === 'local-only' || launch.mode === 'unavailable') && (
          <div className="app-pad installed-service-state" role="status">
            <h3>
              {launch.mode === 'local-only'
                ? 'Local workstation service'
                : 'Service unavailable'}
            </h3>
            <p>{launch.note || launch.error}</p>
            <div className="app-actions">
              <Button onClick={() => void load()}>Retry</Button>
              <Button onClick={() => desktop.openApp('applications')}>
                Application Manager
              </Button>
            </div>
          </div>
        )}

      {showFrame &&
        launch?.note &&
        !dismissedNote &&
        (launch.mode === 'remote-fallback' || !launch.reachable) && (
          <div className="installed-app-notice" role="status">
            <p>{launch.note}</p>
            <div className="applications-actions">
              <Button onClick={() => void load()}>Reload</Button>
              {launch.externalUrl && (
                <Button onClick={() => openExternal(launch.externalUrl)}>
                  Open in browser
                </Button>
              )}
              {launch.mode === 'remote-fallback' && (
                <Button onClick={() => setDismissedNote(true)}>Dismiss</Button>
              )}
            </div>
          </div>
        )}

      {showFrame && launch?.embedUrl && (
        <div className="installed-app-frame-container">
          <iframe
            key={epoch}
            src={launch.embedUrl}
            title={`${app?.title || appId} service`}
            sandbox="allow-scripts allow-same-origin allow-forms allow-downloads allow-popups"
            referrerPolicy="no-referrer"
            tabIndex={interactive ? 0 : -1}
            inert={!interactive || undefined}
          />
          {!interactive && (
            <div
              className="installed-app-focus-capture"
              aria-hidden="true"
              onPointerDown={() => desktop.focusWindow(win.id)}
            />
          )}
        </div>
      )}
    </div>
  );
}
