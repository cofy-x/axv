import './styles.css';
import {
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { Button, Checkbox, IconButton, StatusBar } from '@cofy-x/axv-nextstep';
import type { AppWindowProps } from '@cofy-x/axv-nextstep';
import { AddBundlePanel } from './AddBundlePanel';
import type { StagedBundle } from './AddBundlePanel';
import { AppPermissionsPanel } from './AppPermissionsPanel';
import { BuiltinApplicationsSection } from './BuiltinApplicationsSection';
import { InstalledAppsSection } from './InstalledAppsSection';
import { ServiceAppPanel } from './ServiceAppPanel';
import { appsApi } from './api';
import { useApplicationCatalog } from './catalog';
import { downloadJSON } from './package-utils';
import { appsStore } from './store';
import { installedAppId } from './types';
import type { AppCapabilities, AppRecord, UpsertServiceInput } from './types';

function cloneCapabilities(caps: AppCapabilities): AppCapabilities {
  return {
    ...(caps.storage ? { storage: true } : {}),
    ...(caps.clipboard ? { clipboard: true } : {}),
    ...(caps.notifications ? { notifications: true } : {}),
    ...(caps.http?.domains.length
      ? { http: { domains: [...caps.http.domains] } }
      : {}),
  };
}

export function ApplicationsManager({ desktop }: AppWindowProps) {
  const snapshot = useSyncExternalStore(
    appsStore.subscribe,
    appsStore.getSnapshot,
  );
  const { builtins } = useApplicationCatalog();
  const panelId = useId();
  const servicePanelId = useId();
  const [addPanelOpen, setAddPanelOpen] = useState(false);
  const [servicePanelOpen, setServicePanelOpen] = useState(false);
  const [editingService, setEditingService] = useState<AppRecord>();
  const [editingPermissions, setEditingPermissions] = useState<{
    app: AppRecord;
    storeId: string;
    grants: AppCapabilities;
  }>();
  const [staged, setStaged] = useState<StagedBundle>();
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const locked = useRef(false);
  const contentRef = useRef<HTMLDivElement>(null);

  const installed = snapshot.apps.filter((app) => app.installed);
  const removed = snapshot.apps.filter((app) => !app.installed);
  const loading = snapshot.loading && !snapshot.storeId && !snapshot.error;
  const unavailable = loading || !!snapshot.error || !snapshot.storeId;
  const disabled = !!busy || unavailable;

  const anyTopPanelOpen =
    addPanelOpen || servicePanelOpen || !!editingPermissions;
  useEffect(() => {
    if (anyTopPanelOpen) contentRef.current?.scrollTo({ top: 0 });
  }, [anyTopPanelOpen, editingPermissions?.app.id]);

  function focusToggleButton() {
    if (document.getElementById(panelId)?.contains(document.activeElement)) {
      document.getElementById(`${panelId}-toggle`)?.focus();
    }
  }

  function hideAddPanel() {
    focusToggleButton();
    setAddPanelOpen(false);
  }

  function openBundlePanel() {
    setServicePanelOpen(false);
    setEditingService(undefined);
    setEditingPermissions(undefined);
    setAddPanelOpen((prev) => !prev);
  }

  function openServicePanel(app?: AppRecord) {
    setAddPanelOpen(false);
    setStaged(undefined);
    setEditingPermissions(undefined);
    setEditingService(app);
    setServicePanelOpen(true);
  }

  function openPermissionsPanel(app: AppRecord, storeId: string) {
    setAddPanelOpen(false);
    setStaged(undefined);
    setServicePanelOpen(false);
    setEditingService(undefined);
    setEditingPermissions({
      app,
      storeId,
      grants: cloneCapabilities(app.grants),
    });
  }

  function savePermissions() {
    if (!editingPermissions) return;
    const { app, storeId, grants } = editingPermissions;
    void run(
      'Saving permissions…',
      async () => {
        assertApp(storeId, app);
        await appsApi.update(storeId, app, { grants });
        setEditingPermissions(undefined);
      },
      `Permissions updated for ${app.title}.`,
      storeId,
    );
  }

  function hideServicePanel() {
    setServicePanelOpen(false);
    setEditingService(undefined);
  }

  function saveService(input: UpsertServiceInput) {
    void run(
      editingService ? 'Saving service…' : 'Connecting service…',
      async () => {
        await appsApi.upsertService(snapshot.storeId, input);
        hideServicePanel();
      },
      `${input.title} saved.`,
      snapshot.storeId,
    );
  }

  function desktopOption(appId: string, title: string) {
    return (
      <Checkbox
        className="applications-desktop-option"
        aria-label={`Show ${title} on desktop`}
        checked={desktop.isApplicationOnDesktop(appId)}
        onChange={(event) =>
          desktop.showDesktopApplication(appId, event.currentTarget.checked)
        }
      >
        Show on desktop
      </Checkbox>
    );
  }

  function refresh() {
    setError('');
    setMessage('');
    void appsStore.refresh(true);
  }

  function assertStore(storeId: string) {
    const current = appsStore.getSnapshot();
    if (!storeId || current.storeId !== storeId) {
      throw new Error(
        'The application store changed. Refresh and review this action again.',
      );
    }
    if (current.error) {
      throw new Error('Refresh the application list before making changes.');
    }
    return current;
  }

  function assertApp(storeId: string, app: AppRecord) {
    const current = assertStore(storeId);
    if (
      current.apps.find((item) => item.id === app.id)?.generation !==
      app.generation
    ) {
      throw new Error(
        'The application changed. Refresh and review this action again.',
      );
    }
    return current;
  }

  function openApplication(app: AppRecord) {
    try {
      assertApp(snapshot.storeId, app);
      desktop.launchApp(installedAppId(app.id));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  }

  async function run(
    label: string,
    task: () => Promise<boolean | void>,
    success: string,
    storeId = snapshot.storeId,
  ) {
    if (locked.current) return;
    locked.current = true;
    setBusy(label);
    setError('');
    setMessage('');
    try {
      assertStore(storeId);
      if ((await task()) === false) return;
      await appsStore.refresh(true);
      if (appsStore.getSnapshot().error) {
        setError(
          'The action completed, but the application list could not be refreshed.',
        );
        return;
      }
      assertStore(storeId);
      setMessage(success);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      locked.current = false;
      setBusy('');
    }
  }

  async function stageZip(zipBytes: Uint8Array) {
    if (locked.current) return;
    locked.current = true;
    setBusy('Inspecting bundle…');
    setError('');
    setMessage('');
    try {
      const current = assertStore(snapshot.storeId);
      if (!zipBytes.byteLength || zipBytes.byteLength > 16 * 1024 * 1024) {
        throw new Error(
          'Choose a non-empty .zip bundle no larger than 16 MiB.',
        );
      }
      const inspection = await appsApi.inspect(current.storeId, zipBytes);
      const manifest = inspection.summary.manifest;
      setStaged({
        zipBytes,
        inspection,
        grants: cloneCapabilities(manifest.capabilities),
        storeId: current.storeId,
        expectedGeneration: inspection.existing?.generation ?? 0,
      });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      locked.current = false;
      setBusy('');
    }
  }

  async function selectFile(file: File) {
    if (!file.size || file.size > 16 * 1024 * 1024) {
      setError('Choose a non-empty .zip bundle no larger than 16 MiB.');
      return;
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    await stageZip(bytes);
  }

  function install() {
    if (!staged) return;
    const captured = staged;
    const title = captured.inspection.summary.manifest.title;
    focusToggleButton();
    void run(
      'Installing…',
      async () => {
        assertStore(captured.storeId);
        await appsApi.install(
          captured.storeId,
          captured.zipBytes,
          captured.grants,
          captured.expectedGeneration || undefined,
        );
        setStaged(undefined);
        hideAddPanel();
      },
      `${title} installed.`,
      captured.storeId,
    );
  }

  function toggleEnabled(app: AppRecord, storeId: string) {
    void run(
      app.enabled ? 'Disabling…' : 'Enabling…',
      async () => {
        assertApp(storeId, app);
        await appsApi.update(storeId, app, { enabled: !app.enabled });
      },
      `${app.title} ${app.enabled ? 'disabled' : 'enabled'}.`,
      storeId,
    );
  }

  async function uninstall(app: AppRecord, storeId: string) {
    if (locked.current) return;
    try {
      assertApp(storeId, app);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
      return;
    }
    const answer = await desktop.dialog({
      title: `Uninstall ${app.title}?`,
      message:
        'Open windows will stop running. Saved KV and blob data stay here for export or a later reinstall.',
      buttons: [
        { label: 'Cancel', value: 'cancel', cancel: true, default: true },
        { label: 'Uninstall', value: 'uninstall' },
      ],
    });
    if (answer?.button !== 'uninstall') return;
    void run(
      'Uninstalling…',
      async () => {
        assertApp(storeId, app);
        await appsApi.uninstall(storeId, app);
        setEditingPermissions((prev) =>
          prev?.app.id === app.id ? undefined : prev,
        );
      },
      `${app.title} uninstalled. Saved data kept.`,
      storeId,
    );
  }

  function exportData(app: AppRecord, storeId: string) {
    void run(
      'Exporting…',
      async () => {
        const data = await appsApi.exportData(storeId, app.id);
        assertStore(storeId);
        downloadJSON(`${app.id}-data.json`, data);
      },
      `Saved data for ${app.title} exported.`,
      storeId,
    );
  }

  async function purgeData(app: AppRecord, storeId: string) {
    if (locked.current) return;
    try {
      assertApp(storeId, app);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
      return;
    }
    const answer = await desktop.dialog({
      title: `Delete ${app.title} data?`,
      message:
        'Permanently delete all saved KV and blob data for this uninstalled application? This cannot be undone.',
      buttons: [
        { label: 'Cancel', value: 'cancel', cancel: true, default: true },
        { label: 'Delete data', value: 'delete' },
      ],
    });
    if (answer?.button !== 'delete') return;
    void run(
      'Deleting data…',
      async () => {
        assertApp(storeId, app);
        await appsApi.purgeData(storeId, app);
      },
      `Saved data for ${app.title} deleted.`,
      storeId,
    );
  }

  function moreActions(app: AppRecord) {
    return (
      <IconButton
        icon="more"
        label={`More actions for ${app.title}, ${app.id}`}
        aria-haspopup="menu"
        disabled={disabled}
        onClick={(event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          const storeId = snapshot.storeId;
          desktop.contextMenu(
            app.installed
              ? [
                  ...(app.kind === 'service'
                    ? [
                        {
                          label: 'Edit service…',
                          action: () => openServicePanel(app),
                        },
                      ]
                    : []),
                  {
                    label: app.enabled ? 'Disable' : 'Enable',
                    action: () => toggleEnabled(app, storeId),
                  },
                  ...(app.kind === 'bundle'
                    ? [
                        {
                          label: 'Permissions…',
                          action: () => openPermissionsPanel(app, storeId),
                        },
                        {
                          label: 'Export saved data',
                          action: () => exportData(app, storeId),
                        },
                      ]
                    : []),
                  { separator: true },
                  {
                    label: 'Uninstall',
                    action: () => void uninstall(app, storeId),
                  },
                ]
              : [
                  {
                    label: 'Delete data',
                    action: () => void purgeData(app, storeId),
                  },
                ],
            { x: rect.left, y: rect.bottom },
            { title: `${app.title} · ${app.id}` },
          );
        }}
      />
    );
  }

  const currentApp = staged
    ? snapshot.apps.find(
        (app) => app.id === staged.inspection.summary.manifest.id,
      )
    : undefined;
  const reviewStale =
    !!staged &&
    (staged.storeId !== snapshot.storeId ||
      staged.expectedGeneration !== (currentApp?.generation ?? 0));

  return (
    <div className="applications-app">
      <div className="app-toolbar applications-toolbar">
        <div className="applications-actions">
          <Button
            primary
            id={`${panelId}-toggle`}
            aria-expanded={addPanelOpen}
            aria-controls={panelId}
            onClick={openBundlePanel}
          >
            Install app
          </Button>
          <Button
            aria-expanded={servicePanelOpen}
            aria-controls={servicePanelId}
            onClick={() =>
              servicePanelOpen && !editingService
                ? hideServicePanel()
                : openServicePanel()
            }
          >
            Connect service
          </Button>
        </div>
        <IconButton
          icon="refresh"
          label={loading ? 'Refreshing…' : 'Refresh'}
          disabled={!!busy || loading}
          onClick={refresh}
        />
      </div>
      {(error || snapshot.error) && (
        <div className="app-error" role="alert">
          {error || snapshot.error}
          {error && snapshot.error && <p>{snapshot.error}</p>}
          {snapshot.error && (
            <div className="app-actions">
              <Button disabled={!!busy} onClick={refresh}>
                Retry
              </Button>
            </div>
          )}
        </div>
      )}
      <div className="applications-content" ref={contentRef}>
        {editingPermissions && (
          <AppPermissionsPanel
            app={editingPermissions.app}
            grants={editingPermissions.grants}
            disabled={disabled}
            busy={!!busy}
            onChangeGrants={(grants) =>
              setEditingPermissions((prev) =>
                prev ? { ...prev, grants } : prev,
              )
            }
            onClose={() => setEditingPermissions(undefined)}
            onSave={savePermissions}
          />
        )}
        <AddBundlePanel
          panelId={panelId}
          open={addPanelOpen}
          disabled={disabled}
          busy={!!busy}
          staged={staged}
          currentApp={currentApp}
          reviewStale={reviewStale}
          onClose={hideAddPanel}
          onSelectFile={(file) => void selectFile(file)}
          onStageZip={(bytes) => void stageZip(bytes)}
          onChangeGrants={(grants) =>
            setStaged((prev) => (prev ? { ...prev, grants } : prev))
          }
          onCancelReview={() => setStaged(undefined)}
          onInstall={install}
        />
        <ServiceAppPanel
          panelId={servicePanelId}
          open={servicePanelOpen}
          disabled={disabled}
          editing={editingService}
          onClose={hideServicePanel}
          onSave={saveService}
        />
        <InstalledAppsSection
          installed={installed}
          removed={removed}
          loading={loading}
          snapshotError={snapshot.error ?? ''}
          disabled={disabled}
          onOpenApplication={openApplication}
          onToggleEnabled={(app) => toggleEnabled(app, snapshot.storeId)}
          onExportData={(app) => exportData(app, snapshot.storeId)}
          renderMoreActions={moreActions}
          renderDesktopOption={desktopOption}
        />
        <BuiltinApplicationsSection
          builtins={builtins}
          onOpenBuiltin={(appId) => desktop.launchApp(appId)}
          renderDesktopOption={desktopOption}
        />
        <p className="applications-message" role="status" aria-live="polite">
          {message}
        </p>
      </div>
      {busy && <StatusBar>{busy}</StatusBar>}
    </div>
  );
}
