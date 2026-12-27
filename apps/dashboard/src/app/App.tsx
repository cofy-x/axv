import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { Desktop } from '@cofy-x/axv-nextstep';
import type { DesktopAPI } from '@cofy-x/axv-nextstep';
import { PreferencesContext } from '../features/appearance/PreferencesContext';
import { createWindowCommands } from '../shared/desktop/window-commands';
import { WindowCommandsContext } from '../shared/desktop/WindowCommandsContext';
import { createAppRegistry } from './registry';
import { createDesktopIcons } from './desktop-items';
import { useDesktopSession } from './useDesktopSession';
import { useDesktopAttention } from './useDesktopAttention';
import { DesktopAttentionContext } from '../shared/desktop/DesktopAttentionContext';
import { DraftNamespaceContext } from '../shared/drafts/context';
import { RuntimeInfoContext } from '../shared/desktop/RuntimeInfoContext';
import { useBootstrap } from './useBootstrap';
import type { ReadyDesktop } from './useBootstrap';
import { computeStore } from '../shared/domains/machines/compute-store';
import {
  inactiveSubscription,
  usePageVisibility,
} from '../shared/desktop/usePageVisibility';
import {
  closeMissingMachineInspectors,
  createMachineDesktopIcons,
  createMachineDesktopMenu,
} from '../features/machines/desktop-icons';
import {
  CodexProvider,
  useCodexAvailability,
} from '../shared/domains/codex/CodexContext';
import { ApplicationCatalogContext } from '../features/apps/catalog';
import { createInstalledAppDefinitions } from '../features/apps/definition';
import { appsStore } from '../features/apps/store';
import { composeApplicationDefinitions } from '../features/apps/registry';
import { takePendingPushOpen } from '../features/notifications/webpush';
import { notificationFromPushMessage } from '../features/notifications/webpush-message';
import {
  notificationLink,
  openNotification,
} from '../features/notifications/definition';
import { StartupScreen } from './StartupScreen';
import { DesktopHeaderActions } from './DesktopHeaderActions';
import { DesktopStatusOverlay } from './DesktopStatusOverlay';
import {
  useClientIdentityGuard,
  useQuickSwitcherShortcut,
} from './useDesktopShellHooks';

const QuickSwitcher = lazy(() =>
  import('../features/quick-switcher/QuickSwitcher').then((module) => ({
    default: module.QuickSwitcher,
  })),
);

export function App() {
  const { ready, bootError, boot } = useBootstrap();
  if (!ready)
    return <StartupScreen bootError={bootError} onRetry={() => void boot()} />;
  return (
    <CodexProvider>
      <DesktopApp {...ready} />
    </CodexProvider>
  );
}

function DesktopApp({ bootstrap, clientId }: ReadyDesktop) {
  const {
    appearance,
    connection,
    persistenceError,
    onLayoutChange,
    flushLayout,
    databaseError,
    authenticationError,
    retryAuthentication,
  } = useDesktopSession({ bootstrap, clientId });
  const identityError = useClientIdentityGuard(clientId);
  const { preferences } = appearance;
  const desktopRef = useRef<DesktopAPI | null>(null);
  const notificationOpened = useRef(false);
  const pendingPushReference = useRef<{
    storeId: string;
    notificationId: string;
  } | null>(null);
  const getDesktop = useCallback(() => desktopRef.current, []);
  const [quickSwitcher, setQuickSwitcher] =
    useQuickSwitcherShortcut(getDesktop);

  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    let mounted = true;
    const open = async (event: MessageEvent) => {
      try {
        const reference = await notificationFromPushMessage(event);
        const desktop = desktopRef.current;
        if (mounted && reference) {
          if (desktop) {
            openNotification(desktop, reference);
            await takePendingPushOpen(reference);
          } else pendingPushReference.current = reference;
        }
      } catch {
        // A worker identity that cannot be verified cannot open a target.
      }
    };
    const received = (event: MessageEvent) => {
      void open(event);
    };
    navigator.serviceWorker.addEventListener('message', received);
    return () => {
      mounted = false;
      navigator.serviceWorker.removeEventListener('message', received);
    };
  }, []);

  const [commands] = useState(createWindowCommands);
  useSyncExternalStore(commands.subscribe, commands.getSnapshot);
  const pageVisible = usePageVisibility();
  const { info: codexInfo } = useCodexAvailability();
  const compute = useSyncExternalStore(
    pageVisible ? computeStore.subscribeDesktop : inactiveSubscription,
    computeStore.getDesktopSnapshot,
  );
  const attention = useDesktopAttention({
    enabled: pageVisible,
    codexReady: codexInfo?.ready === true,
    machines: compute.machines,
  });
  useEffect(() => {
    if (pageVisible && desktopRef.current)
      closeMissingMachineInspectors(compute, desktopRef.current);
  }, [compute, pageVisible]);
  const builtins = useMemo(() => createAppRegistry(commands), [commands]);
  const installedApps = useSyncExternalStore(
    appsStore.subscribe,
    appsStore.getSnapshot,
  );
  const apps = useMemo(
    () =>
      composeApplicationDefinitions(
        builtins,
        createInstalledAppDefinitions(installedApps.definitionApps),
      ),
    [builtins, installedApps.definitionApps],
  );
  const applicationCatalog = useMemo(
    () => ({
      clientId,
      wallpaper: preferences.wallpaper,
      builtins: builtins.map((app) => ({
        id: app.id,
        title: app.title,
        icon: app.icon,
        launchable: app.launchable !== false,
        kind: app.kind || 'application',
      })),
    }),
    [builtins, clientId, preferences.wallpaper],
  );
  const machineIcons = useMemo(
    () => createMachineDesktopIcons(compute, getDesktop),
    [compute, getDesktop],
  );
  const icons = useMemo(
    () => [...createDesktopIcons(getDesktop), ...machineIcons],
    [getDesktop, machineIcons],
  );
  const draftNamespace = useMemo(
    () => ({ databaseId: bootstrap.databaseId, clientId }),
    [bootstrap.databaseId, clientId],
  );
  const runtimeInfo = useMemo(
    () => ({ version: bootstrap.version }),
    [bootstrap.version],
  );

  return (
    <RuntimeInfoContext.Provider value={runtimeInfo}>
      <DraftNamespaceContext.Provider value={draftNamespace}>
        <PreferencesContext.Provider value={appearance}>
          <WindowCommandsContext.Provider value={commands}>
            <ApplicationCatalogContext.Provider value={applicationCatalog}>
              <DesktopAttentionContext.Provider value={attention}>
                <Desktop
                  apps={apps}
                  icons={icons}
                  initialLayout={bootstrap.layout || undefined}
                  initialLayoutError={bootstrap.layoutError}
                  initialDesktopApplications={{
                    terminal: false,
                    'project-files': false,
                    'remote-access': false,
                    appearance: false,
                    codex: false,
                    machines: false,
                    gallery: false,
                    applications: false,
                    cloudflare: false,
                    notifications: false,
                  }}
                  initialDockOrder={[
                    'codex',
                    'machines',
                    'project-files',
                    'terminal',
                  ]}
                  initialWindows={[{ appId: 'welcome' }]}
                  workspaceMenuIcon={
                    <img src="/favicon.svg" alt="" width={17} height={17} />
                  }
                  headerActions={
                    <DesktopHeaderActions
                      attention={attention}
                      getDesktop={getDesktop}
                      onOpenQuickSwitcher={(filter) =>
                        setQuickSwitcher({ open: true, filter })
                      }
                    />
                  }
                  wallpaper={preferences.wallpaper}
                  clock24Hour={preferences.clock24Hour}
                  iconSnap={preferences.iconSnap}
                  connectionStatus={connection}
                  statusOverlay={
                    databaseError ||
                    identityError ||
                    persistenceError ||
                    authenticationError ? (
                      <DesktopStatusOverlay
                        databaseError={databaseError}
                        identityError={identityError}
                        authenticationError={authenticationError}
                        persistenceError={persistenceError}
                        onRetryAuthentication={() => void retryAuthentication()}
                        onRetryPersistence={() => void flushLayout()}
                      />
                    ) : null
                  }
                  onReady={(desktop) => {
                    desktopRef.current = desktop;
                    if (pageVisible)
                      closeMissingMachineInspectors(
                        computeStore.getDesktopSnapshot(),
                        desktop,
                      );
                    if (pendingPushReference.current) {
                      openNotification(desktop, pendingPushReference.current);
                      void takePendingPushOpen(
                        pendingPushReference.current,
                      ).catch(() => {});
                      pendingPushReference.current = null;
                    }
                    void takePendingPushOpen()
                      .then((reference) => {
                        if (reference && desktopRef.current === desktop)
                          openNotification(desktop, reference);
                      })
                      .catch(() => {
                        // A retained reference that cannot be verified stays unavailable.
                      });
                    if (!notificationOpened.current) {
                      notificationOpened.current = true;
                      const reference = notificationLink(
                        globalThis.location.search,
                      );
                      if (reference) openNotification(desktop, reference);
                    }
                  }}
                  onLayoutChange={onLayoutChange}
                  onDesktopMenu={(ids) =>
                    createMachineDesktopMenu(machineIcons, ids) ?? []
                  }
                  onAppearance={() => getDesktop()?.openApp('appearance')}
                  onAbout={() => getDesktop()?.openApp('about')}
                  onHelp={() => getDesktop()?.openApp('welcome')}
                  helpLabel="Welcome"
                />
                {quickSwitcher.open && desktopRef.current && (
                  <Suspense fallback={null}>
                    <QuickSwitcher
                      apps={apps}
                      desktop={desktopRef.current}
                      initialFilter={quickSwitcher.filter}
                      initialAttention={attention.items}
                      onClose={() =>
                        setQuickSwitcher({ open: false, filter: 'all' })
                      }
                    />
                  </Suspense>
                )}
              </DesktopAttentionContext.Provider>
            </ApplicationCatalogContext.Provider>
          </WindowCommandsContext.Provider>
        </PreferencesContext.Provider>
      </DraftNamespaceContext.Provider>
    </RuntimeInfoContext.Provider>
  );
}
