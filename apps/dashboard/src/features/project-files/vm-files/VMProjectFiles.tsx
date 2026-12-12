import { projectBindingKey } from '../../../shared/domains/projects/vm-project-binding';
import { useCallback, useMemo, useReducer, useRef, useState } from 'react';
import { Button, StatusBar, Tabs } from '@cofy-x/axv-nextstep';
import type { AppWindowProps } from '@cofy-x/axv-nextstep';
import { useResource } from '../../../shared/api/useResource';
import type { CodeEditorHandle } from '../../../shared/code-editor';
import { vmProjectsAPI } from '../../../shared/domains/projects/vm-api';
import {
  sameVMProjectVolume,
  vmProjectVolumeScope,
} from '../../../shared/domains/machines/vm-project-volume';
import { VMProjectToolPanes } from './VMProjectToolPanes';
import { VMProjectLocationDetails } from './VMProjectLocationDetails';
import { VMProjectFilesPane } from './VMProjectFilesPane';
import { VMProjectNoticesBar } from './VMProjectNoticesBar';
import { VMProjectToolbar } from './VMProjectToolbar';
import { openVMProjectMoreMenu } from './vm-project-menu';
import { useVMProjectFileSync } from './useVMProjectFileSync';
import type { RegisterVMFileCloseGuard } from './useVMProjectFileSync';
import { useVMProjectFileActions } from './useVMProjectFileActions';
import { useVMProjectLaunchers } from './useVMProjectLaunchers';
import { readVMFileDraft, writeVMFileDraft } from './vm-file-draft';
import type { VMFileEditorState } from './vm-file-draft';
import {
  createInitialVMProjectFilesState,
  createVMProjectFilesSetters,
  vmProjectFilesReducer,
} from './vm-project-files-state';

const message = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

interface VMProjectFileProps extends AppWindowProps {
  recoveryKey: string;
  registerFileGuard: RegisterVMFileCloseGuard;
}

export function VMProjectFiles({
  window,
  desktop,
  visible: windowVisible,
  interactive: windowInteractive,
  recoveryKey,
  registerFileGuard,
}: VMProjectFileProps) {
  const id = window.params.vmProjectId!;
  const hostId = window.params.hostId || '';
  const section =
    window.viewState.projectSection === 'previews' ||
    window.viewState.projectSection === 'backups' ||
    window.viewState.projectSection === 'github'
      ? window.viewState.projectSection
      : 'files';
  const interactive = !!windowInteractive && section === 'files';
  const filesActive = useRef(interactive);
  filesActive.current = interactive;
  const filesVisible = useRef(section === 'files' && windowVisible !== false);
  filesVisible.current = section === 'files' && windowVisible !== false;
  const [recovery] = useState(() => {
    try {
      return { value: readVMFileDraft(recoveryKey, hostId, id), error: '' };
    } catch (error) {
      return { value: null, error: message(error) };
    }
  });
  const [vmState, dispatch] = useReducer(
    vmProjectFilesReducer,
    recovery,
    createInitialVMProjectFilesState,
  );
  const {
    previewNotice,
    backupNotice,
    githubNotice,
    pendingRecovery,
    blockedRecovery,
    draftError,
    reconnect,
    originalBinding,
    editor,
    manualFile,
    saving,
    reading,
    readRequest,
    refresh,
    error,
    feedback,
    composing,
  } = vmState;
  const {
    setPreviewNotice,
    setBackupNotice,
    setGitHubNotice,
    setPendingRecovery,
    setBlockedRecovery,
    setDraftError,
    setReconnect,
    setOriginalBinding,
    setEditor,
    setManualFile,
    setSaving,
    setReading,
    setReadRequest,
    setRefresh,
    setError,
    setFeedback,
    setComposing,
  } = useMemo(() => createVMProjectFilesSetters(dispatch), []);
  const composingRef = useRef(false);
  const invalidObservedBinding = useRef('');
  const folder =
    typeof window.viewState.folder === 'string' ? window.viewState.folder : '';
  const file =
    typeof window.viewState.file === 'string' ? window.viewState.file : '';
  const cursor =
    typeof window.viewState.cursor === 'string' ? window.viewState.cursor : '';
  const isReading = window.viewState.reading !== false && !!file;
  const { machineId, vmProjectVolumeId } = window.params;
  const loadBinding = useCallback(
    async (signal: AbortSignal) => {
      if (!hostId)
        throw new Error(
          'This VM project has no recorded host identity. Open it from Projects.',
        );
      const result = await vmProjectsAPI.binding(id, hostId, signal);
      const scope = vmProjectVolumeScope({
        hostId,
        machineId,
        vmProjectVolumeId,
      });
      if (scope && !sameVMProjectVolume(scope, result.binding))
        throw new Error(
          'The project volume is unavailable on the original VM. Close this window and reopen the project from Projects to use its current VM.',
        );
      return result;
    },
    [id, hostId, machineId, vmProjectVolumeId],
  );
  const connection = useResource(`${hostId}:${id}:${reconnect}`, loadBinding);
  const binding = originalBinding || connection.data?.binding || null;
  const loadDirectory = useCallback(
    () =>
      binding && !pendingRecovery
        ? vmProjectsAPI.files(id, binding, folder, cursor)
        : Promise.resolve(null),
    [id, binding, folder, cursor, pendingRecovery],
  );
  const listing = useResource(
    JSON.stringify([
      id,
      folder,
      cursor,
      refresh,
      binding && projectBindingKey(binding),
      !!pendingRecovery,
    ]),
    loadDirectory,
  );
  const dirty = !!editor && editor.text !== editor.saved;
  const editing = !!editor && manualFile === editor.path;
  const latest = useRef({
    editor,
    manualFile,
    binding,
    saving,
    dirty,
    pendingRecovery,
    blockedRecovery,
    error,
    draftError,
  });
  latest.current = {
    editor,
    manualFile,
    binding,
    saving,
    dirty,
    pendingRecovery,
    blockedRecovery,
    error,
    draftError,
  };
  const mounted = useRef(false);
  const savingRef = useRef(false);
  const navigationGeneration = useRef(0);
  const fileCreationGeneration = useRef(0);
  const inputGeneration = useRef(0);
  const saveGeneration = useRef(0);
  const directory = useRef<HTMLElement>(null);
  const preview = useRef<HTMLElement>(null);
  const editorInput = useRef<CodeEditorHandle>(null);
  const returnToDirectory = useRef(false);

  const compositionChanged = useCallback(
    (active: boolean) => {
      composingRef.current = active;
      inputGeneration.current++;
      setComposing(active);
    },
    [setComposing],
  );

  const inputPending = useCallback(
    () => composingRef.current || !!editorInput.current?.isComposing(),
    [],
  );

  function selectSection(next: string) {
    if (
      !windowInteractive ||
      inputPending() ||
      !['files', 'previews', 'backups', 'github'].includes(next)
    )
      return;
    if (next !== section) navigationGeneration.current++;
    desktop.updateWindowState(window.id, { projectSection: next });
  }

  function focusContent() {
    if (!filesActive.current) return;
    const destination = preview.current?.getClientRects().length
      ? preview.current
      : directory.current;
    destination?.focus({ preventScroll: true });
  }

  function filesAreVisible() {
    // Menus and dialogs temporarily block input while their captured actions
    // still belong here. Window visibility separately excludes hidden bodies.
    return (
      filesVisible.current &&
      !!(
        directory.current?.getClientRects().length ||
        preview.current?.getClientRects().length
      )
    );
  }

  const persist = useCallback(
    (next: VMFileEditorState | null, nextBinding = latest.current.binding) => {
      try {
        writeVMFileDraft(recoveryKey, nextBinding, next);
        setDraftError('');
        return true;
      } catch {
        setDraftError(
          'Local draft recovery is unavailable. Keep this tab open and copy unsaved text before leaving.',
        );
        return false;
      }
    },
    [recoveryKey, setDraftError],
  );

  const {
    observedTarget,
    currentNotice,
    existingReconnect,
    visibleNotice,
    checkFile,
  } = useVMProjectFileSync({
    id,
    section,
    file,
    isReading,
    interactive,
    windowVisible,
    binding,
    editor,
    saving,
    composing,
    pendingRecovery,
    blockedRecovery,
    readRequest,
    reconnect,
    error,
    connectionError: connection.error,
    listingError: listing.error,
    latest,
    mounted,
    filesVisible,
    savingRef,
    composingRef,
    navigationGeneration,
    inputGeneration,
    saveGeneration,
    invalidObservedBinding,
    directory,
    preview,
    editorInput,
    returnToDirectory,
    inputPending,
    persist,
    registerFileGuard,
    setEditor,
    setReading,
    setError,
    setFeedback,
  });

  const {
    navigate,
    openFileFromSection,
    save,
    ownsLocation,
    downloadFileDraft,
    finishEditing,
    reloadFile,
    reconnectProject,
    create,
  } = useVMProjectFileActions({
    id,
    windowId: window.id,
    desktop,
    folder,
    file,
    interactive,
    blockedRecovery,
    filesActive,
    mounted,
    savingRef,
    navigationGeneration,
    fileCreationGeneration,
    inputGeneration,
    saveGeneration,
    invalidObservedBinding,
    editorInput,
    latest,
    inputPending,
    filesAreVisible,
    persist,
    setPendingRecovery,
    setOriginalBinding,
    setEditor,
    setManualFile,
    setSaving,
    setReadRequest,
    setRefresh,
    setReconnect,
    setError,
    setFeedback,
  });

  const project = listing.data?.project || connection.data?.project;
  const unavailable = !binding || !!pendingRecovery || blockedRecovery;
  const fileErrors = Array.from(
    new Set(
      [error?.message, connection.error, listing.error, draftError].filter(
        Boolean,
      ),
    ),
  );
  const fileNotice =
    pendingRecovery || blockedRecovery
      ? 'recovery'
      : fileErrors.length ||
          currentNotice?.kind === 'error' ||
          currentNotice?.kind === 'binding'
        ? 'error'
        : '';
  const menuTitle = `${project?.name || 'VM project'} · ${id.slice(0, 8)}`;
  const downloadAction = editor &&
    dirty &&
    !pendingRecovery &&
    !blockedRecovery && (
      <Button
        disabled={composing || !interactive}
        onClick={() =>
          downloadFileDraft(binding, editor.path, navigationGeneration.current)
        }
      >
        Download Draft
      </Button>
    );
  const {
    openingTerminal,
    openingCodex,
    openProjectCodex,
    openProjectTerminal,
  } = useVMProjectLaunchers({
    desktop,
    binding,
    project,
    folder,
    mounted,
    onFeedback: setFeedback,
  });
  return (
    <div className="project-browser vm-project-browser">
      <VMProjectToolbar
        desktop={desktop}
        projectId={id}
        hostId={hostId}
        project={project}
        binding={binding}
        section={section}
        folder={folder}
        windowInteractive={windowInteractive}
        interactive={interactive}
        unavailable={unavailable}
        saving={saving}
        composing={composing}
        openingTerminal={openingTerminal}
        openingCodex={openingCodex}
        onOpenTerminal={() => void openProjectTerminal()}
        onOpenCodex={() => void openProjectCodex()}
        onOpenMoreMenu={(rect) =>
          openVMProjectMoreMenu({
            desktop,
            rect,
            menuTitle,
            target: latest.current.binding,
            generation: navigationGeneration.current,
            path: editor?.path || '',
            unavailable,
            saving,
            composing,
            interactive,
            hasPendingRecovery: !!pendingRecovery,
            blockedRecovery,
            isMounted: () => mounted.current,
            ownsLocation,
            onCreate: (kind) => void create(kind),
            onDownloadDraft: downloadFileDraft,
            onReconnect: (target, generation) =>
              void reconnectProject(target, generation),
          })
        }
        onNavigateUp={() =>
          void navigate(folder.split('/').slice(0, -1).join('/'))
        }
        onRefresh={() => setRefresh((value) => value + 1)}
      />
      <VMProjectLocationDetails
        section={section}
        folder={folder}
        id={id}
        hostId={hostId}
        project={project}
        binding={binding}
      />
      <div className="vm-project-sections">
        <Tabs
          label="VM project view"
          value={section}
          onChange={selectSection}
          tabs={[
            {
              id: 'files',
              label: 'Files',
              disabled: !windowInteractive || composing,
            },
            {
              id: 'previews',
              label: 'Previews',
              disabled: !windowInteractive || composing,
            },
            {
              id: 'backups',
              label: 'Backups',
              disabled: !windowInteractive || composing,
            },
            {
              id: 'github',
              label: 'GitHub',
              disabled: !windowInteractive || composing,
            },
          ]}
        >
          <VMProjectNoticesBar
            section={section}
            windowInteractive={!!windowInteractive}
            fileNotice={fileNotice}
            previewNotice={previewNotice}
            backupNotice={backupNotice}
            githubNotice={githubNotice}
            onSelectSection={selectSection}
          />
          <VMProjectFilesPane
            desktop={desktop}
            windowId={window.id}
            projectId={id}
            section={section}
            interactive={interactive}
            binding={binding}
            editor={editor}
            saving={saving}
            reading={reading}
            composing={composing}
            dirty={dirty}
            editing={editing}
            unavailable={unavailable}
            isReading={isReading}
            folder={folder}
            file={file}
            cursor={cursor}
            fileErrors={fileErrors}
            error={error}
            connectionDataPresent={!!connection.data}
            connectionError={connection.error}
            listingData={listing.data}
            listingError={listing.error}
            existingReconnect={existingReconnect}
            feedback={feedback}
            blockedRecovery={blockedRecovery}
            pendingRecovery={pendingRecovery}
            visibleNotice={visibleNotice}
            observedTarget={observedTarget}
            downloadAction={downloadAction}
            directory={directory}
            preview={preview}
            editorInput={editorInput}
            latest={latest}
            filesActive={filesActive}
            navigationGeneration={navigationGeneration}
            inputGeneration={inputGeneration}
            returnToDirectory={returnToDirectory}
            inputPending={inputPending}
            persist={persist}
            focusContent={focusContent}
            setPendingRecovery={setPendingRecovery}
            setBlockedRecovery={setBlockedRecovery}
            setOriginalBinding={setOriginalBinding}
            setEditor={setEditor}
            setManualFile={setManualFile}
            setReadRequest={setReadRequest}
            setRefresh={setRefresh}
            setFeedback={setFeedback}
            navigate={navigate}
            save={save}
            finishEditing={finishEditing}
            reloadFile={reloadFile}
            reconnectProject={reconnectProject}
            checkFile={checkFile}
            compositionChanged={compositionChanged}
          />
          <VMProjectToolPanes
            desktop={desktop}
            id={id}
            hostId={hostId}
            binding={binding}
            section={section}
            windowInteractive={windowInteractive}
            windowVisible={windowVisible}
            dirty={dirty}
            hasRecovery={!!pendingRecovery || blockedRecovery}
            saving={saving}
            onOpenFile={(targetPath) =>
              void openFileFromSection(
                targetPath,
                () =>
                  mounted.current &&
                  !!windowInteractive &&
                  !composingRef.current,
              )
            }
            onPreviewNoticeChange={setPreviewNotice}
            onBackupNoticeChange={setBackupNotice}
            onGitHubNoticeChange={setGitHubNotice}
          />
        </Tabs>
      </div>
      <StatusBar>
        {feedback?.kind === 'automatic'
          ? feedback.message
          : file || folder || 'Project root'}
        {dirty ? ' · Unsaved changes' : ''}
        {currentNotice?.kind === 'changed' ? ' · Changed in VM' : ''}
        {pendingRecovery || blockedRecovery ? ' · Draft recovery' : ''}
        {binding ? (
          <span title={binding.machineId}>
            {' '}
            · VM {binding.machineId.slice(0, 8)}
          </span>
        ) : (
          ' · VM unavailable'
        )}
      </StatusBar>
    </div>
  );
}
