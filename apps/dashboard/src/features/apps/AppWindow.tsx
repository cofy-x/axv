import './runtime.css';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Button } from '@cofy-x/axv-nextstep';
import type { AppWindowProps } from '@cofy-x/axv-nextstep';
import { useApplicationCatalog } from './catalog';
import { AppRuntime, registerWindowReload } from './runtime';
import { ServiceAppWindow } from './ServiceAppWindow';
import { appsStore } from './store';
import { readHostTheme } from './theme-bridge';
import { extractAppId } from './types';

export function AppWindow(props: AppWindowProps) {
  const catalog = useSyncExternalStore(
    appsStore.subscribe,
    appsStore.getSnapshot,
  );
  const { clientId, wallpaper } = useApplicationCatalog();
  if (!catalog.storeId || !clientId) {
    return (
      <div className="app-pad">
        <p role={catalog.error ? 'alert' : 'status'}>
          {catalog.error || 'Loading applications…'}
        </p>
        <Button onClick={() => void appsStore.refresh()}>Retry</Button>
      </div>
    );
  }
  const app = catalog.apps.find(
    (candidate) => candidate.id === extractAppId(props.window.appId),
  );
  if (app?.kind === 'service') {
    const unavailable = !app.installed
      ? 'This service app is uninstalled.'
      : !app.enabled
        ? 'This service app is disabled. Enable it in Application Manager to continue.'
        : '';
    return (
      <ServiceAppWindow
        window={props.window}
        desktop={props.desktop}
        interactive={props.interactive === true}
        storeId={catalog.storeId}
        app={app}
        unavailable={unavailable}
      />
    );
  }
  return (
    <MountedAppWindow
      {...props}
      storeId={catalog.storeId}
      clientId={clientId}
      wallpaper={wallpaper}
    />
  );
}

function MountedAppWindow({
  window: win,
  desktop,
  visible = false,
  interactive = false,
  storeId,
  clientId,
  wallpaper,
}: AppWindowProps & { storeId: string; clientId: string; wallpaper: string }) {
  const catalog = useSyncExternalStore(
    appsStore.subscribe,
    appsStore.getSnapshot,
  );
  const [scopeStoreId] = useState(storeId);
  const appId = extractAppId(win.appId);
  const app = catalog.apps.find((candidate) => candidate.id === appId);
  const appRef = useRef(app);
  appRef.current = app;

  const [runtime] = useState(
    () => new AppRuntime(appId, win.id, scopeStoreId, clientId),
  );
  const autoReloadedGenRef = useRef(0);
  const snapshot = useSyncExternalStore(runtime.subscribe, runtime.getSnapshot);

  const changedStore = scopeStoreId !== storeId;
  const unavailable = changedStore
    ? 'The application store changed. Close and reopen this window.'
    : !app?.installed
      ? 'This application is uninstalled. Its saved data stays in Application Manager.'
      : !app.enabled
        ? 'This application is disabled. Enable it in Application Manager to continue.'
        : '';
  const stale =
    !!snapshot.digest &&
    !!app &&
    (snapshot.digest !== app.digest || snapshot.generation !== app.generation);
  const blocked = !!unavailable || stale || snapshot.phase !== 'ready';

  useEffect(() => {
    let cancelled = false;
    queueMicrotask(() => {
      const current = appRef.current;
      if (
        !cancelled &&
        scopeStoreId === storeId &&
        current?.installed &&
        current.enabled &&
        runtime.getSnapshot().phase === 'initial'
      ) {
        void runtime.start(current);
      }
    });
    return () => {
      cancelled = true;
      runtime.dispose();
    };
  }, [runtime, scopeStoreId, storeId]);

  useEffect(() => {
    return registerWindowReload(win.id, () => {
      const current = appRef.current;
      if (current?.installed && current.enabled) {
        void runtime.start(current);
      }
    });
  }, [runtime, win.id]);

  useEffect(() => {
    runtime.setLifecycle(visible && !blocked, interactive && !blocked);
  }, [runtime, visible, interactive, blocked]);

  useEffect(() => {
    runtime.setTheme(readHostTheme(wallpaper));
  }, [runtime, wallpaper]);

  const devAutoReload =
    !unavailable &&
    stale &&
    !!app &&
    app.installed &&
    app.enabled &&
    catalog.devReload[app.id] === app.generation;

  useEffect(() => {
    if (devAutoReload && app && autoReloadedGenRef.current !== app.generation) {
      autoReloadedGenRef.current = app.generation;
      void runtime.start(app);
      return;
    }
    if (unavailable || stale) runtime.suspend();
  }, [runtime, unavailable, stale, devAutoReload, app]);

  const reload = () => {
    if (app?.installed && app.enabled && !unavailable) {
      void runtime.start(app);
    }
  };

  return (
    <div className="installed-app-window">
      {snapshot.notification && (
        <div className="installed-app-toast" role="status" aria-live="polite">
          <div className="installed-app-toast-body">
            <strong>{snapshot.notification.title}</strong>
            {snapshot.notification.body && <p>{snapshot.notification.body}</p>}
          </div>
          <Button onClick={() => runtime.dismissNotification()}>Dismiss</Button>
        </div>
      )}

      {unavailable && (
        <div className="installed-app-notice" role="status">
          <p>{unavailable}</p>
          <Button onClick={() => desktop.openApp('applications')}>
            Application Manager
          </Button>
        </div>
      )}

      {!unavailable && stale && (
        <div className="installed-app-notice" role="status">
          <p>
            A new version or permission grant is active for{' '}
            {app?.title || appId}.
          </p>
          <Button primary onClick={reload}>
            Reload
          </Button>
        </div>
      )}

      {!unavailable && !stale && snapshot.error && (
        <div className="installed-app-notice app-error" role="alert">
          <p>{snapshot.error}</p>
          <Button onClick={reload}>Reload</Button>
        </div>
      )}

      {!unavailable && !stale && snapshot.phase === 'loading' && (
        <p className="installed-app-notice" role="status">
          Starting {app?.title || appId}…
        </p>
      )}

      {snapshot.bundleUrl &&
        !unavailable &&
        !stale &&
        (snapshot.phase === 'loading' || snapshot.phase === 'ready') && (
          <div className="installed-app-frame-container">
            <iframe
              key={snapshot.epoch}
              src={snapshot.bundleUrl}
              title={`${app?.title || appId} content`}
              sandbox="allow-scripts allow-forms"
              referrerPolicy="no-referrer"
              tabIndex={interactive && !blocked ? 0 : -1}
              inert={!interactive || blocked || undefined}
              onLoad={(event) => {
                const frame = event.currentTarget.contentWindow;
                if (frame) {
                  runtime.connect(
                    frame,
                    {
                      focus: () => desktop.focusWindow(win.id),
                      setTitle: (title) => desktop.setTitle(win.id, title),
                    },
                    snapshot.epoch,
                  );
                }
              }}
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
