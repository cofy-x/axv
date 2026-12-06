import { useCallback, useRef, useState } from 'react';
import { Button, StatusBar, Tabs } from '@cofy-x/axv-nextstep';
import { useResource } from '../../../shared/api/useResource';
import type { CodeEditorHandle } from '../../../shared/code-editor';
import { vmProjectsAPI } from '../../../shared/domains/projects/vm-api';
import type { VMProjectBinding } from '../../../shared/domains/projects/vm-api';
import type { VMProjectFileProps } from '../VMProjectWindows';
import {
  sameVMProjectVolume,
  vmProjectVolumeScope,
} from '../../../shared/domains/machines/vm-project-volume';
import { VMProjectToolPanes } from './VMProjectToolPanes';
import { VMProjectLocationDetails } from './VMProjectLocationDetails';
import { VMProjectDirectoryPane } from './VMProjectDirectoryPane';
import { VMProjectEditorPane } from './VMProjectEditorPane';
import { VMProjectNoticesBar } from './VMProjectNoticesBar';
import { VMProjectRecoveryBanners } from './VMProjectRecoveryBanners';
import { VMProjectToolbar } from './VMProjectToolbar';
import { openVMProjectMoreMenu } from '../vm-project-menu';
import {
  needsVMProjectReconnect,
  useVMProjectFileSync,
} from './useVMProjectFileSync';
import { useVMProjectFileActions } from './useVMProjectFileActions';
import type {
  VMProjectFeedback,
  VMProjectFileError,
} from './useVMProjectFileActions';
import { useVMProjectLaunchers } from '../useVMProjectLaunchers';
import { readVMFileDraft, writeVMFileDraft } from './vm-file-draft';
import type { VMFileEditorState } from './vm-file-draft';
import { vmFileTargetKey } from './vm-file-observer';

const message = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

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
  const [previewNotice, setPreviewNotice] = useState<
    '' | 'recovery' | 'error' | 'working'
  >('');
  const [backupNotice, setBackupNotice] = useState<
    '' | 'recovery' | 'error' | 'working'
  >('');
  const [githubNotice, setGitHubNotice] = useState<'' | 'error' | 'working'>(
    '',
  );
  const [recovery] = useState(() => {
    try {
      return { value: readVMFileDraft(recoveryKey, hostId, id), error: '' };
    } catch (error) {
      return { value: null, error: message(error) };
    }
  });
  const [pendingRecovery, setPendingRecovery] = useState(recovery.value);
  const [blockedRecovery, setBlockedRecovery] = useState(!!recovery.error);
  const [draftError, setDraftError] = useState(recovery.error);
  const [reconnect, setReconnect] = useState(0);
  const [originalBinding, setOriginalBinding] =
    useState<VMProjectBinding | null>(null);
  const [editor, setEditor] = useState<VMFileEditorState | null>(null);
  const [manualFile, setManualFile] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [reading, setReading] = useState(false);
  const [readRequest, setReadRequest] = useState(0);
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState<VMProjectFileError | null>(null);
  const [feedback, setFeedback] = useState<VMProjectFeedback | null>(null);
  const [composing, setComposing] = useState(false);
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
    `${id}:${folder}:${cursor}:${refresh}:${JSON.stringify(binding)}:${!!pendingRecovery}`,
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

  const compositionChanged = useCallback((active: boolean) => {
    composingRef.current = active;
    inputGeneration.current++;
    setComposing(active);
  }, []);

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
    [recoveryKey],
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
          <section
            className="vm-project-pane vm-project-files-pane"
            aria-label="Project files"
            hidden={section !== 'files'}
            inert={!interactive}
          >
            <VMProjectRecoveryBanners
              interactive={interactive}
              saving={saving}
              reading={reading}
              composing={composing}
              hasEditor={!!editor}
              fileErrors={fileErrors}
              errorOperation={error?.operation}
              errorNeedsReconnect={needsVMProjectReconnect(error)}
              hasConnectionError={!!connection.error}
              hasListingError={!!listing.error}
              existingReconnect={existingReconnect}
              connecting={!connection.data && !connection.error}
              actionFeedback={
                feedback?.kind === 'action' ? feedback.message : undefined
              }
              blockedRecovery={blockedRecovery}
              pendingRecoveryPath={pendingRecovery?.editor.path}
              visibleNotice={visibleNotice}
              downloadAction={downloadAction}
              onRetryRead={() => {
                focusContent();
                setReadRequest((value) => value + 1);
              }}
              onReloadFile={() => {
                if (!editor) return;
                focusContent();
                void reloadFile(
                  binding,
                  editor.path,
                  navigationGeneration.current,
                );
              }}
              onRefreshListing={() => {
                focusContent();
                setRefresh((value) => value + 1);
              }}
              onReconnect={() => {
                focusContent();
                void reconnectProject();
              }}
              onDiscardBlockedRecovery={() =>
                void (async () => {
                  const answer = await desktop.dialog({
                    title: 'Discard stored recovery?',
                    message:
                      'This removes the unreadable VM project recovery record from this tab. Its contents cannot be recovered by AXV afterward.',
                    buttons: [
                      { label: 'Cancel', value: 'cancel', cancel: true },
                      { label: 'Discard', value: 'discard', default: true },
                    ],
                  });
                  if (answer?.button === 'discard' && persist(null))
                    setBlockedRecovery(false);
                })()
              }
              onRestoreDraft={() => {
                if (!pendingRecovery) return;
                navigationGeneration.current++;
                setOriginalBinding(pendingRecovery.binding);
                setEditor(pendingRecovery.editor);
                setManualFile(pendingRecovery.editor.path);
                desktop.updateWindowState(window.id, {
                  file: pendingRecovery.editor.path,
                  folder: pendingRecovery.editor.path
                    .split('/')
                    .slice(0, -1)
                    .join('/'),
                  reading: true,
                });
                setPendingRecovery(null);
              }}
              onDiscardDraft={() => {
                if (persist(null)) setPendingRecovery(null);
              }}
              onRetryCheck={checkFile}
            />
            <div className={`project-content${isReading ? ' is-reading' : ''}`}>
              <VMProjectDirectoryPane
                directoryRef={directory}
                binding={binding}
                pendingRecovery={!!pendingRecovery}
                listingData={listing.data}
                listingError={listing.error}
                folder={folder}
                file={file}
                cursor={cursor}
                interactive={interactive}
                saving={saving}
                composing={composing}
                onNavigate={(path, nextFile) => void navigate(path, nextFile)}
                onCursorChange={(nextCursor) =>
                  desktop.updateWindowState(window.id, { cursor: nextCursor })
                }
              />
              <VMProjectEditorPane
                previewRef={preview}
                editorRef={editorInput}
                file={file}
                editor={editor}
                pendingRecovery={!!pendingRecovery}
                blockedRecovery={blockedRecovery}
                observedTarget={observedTarget}
                dirty={dirty}
                editing={editing}
                saving={saving}
                reading={reading}
                composing={composing}
                unavailable={unavailable}
                interactive={interactive}
                readFailed={error?.operation === 'read'}
                onBack={(event) => {
                  if (!filesActive.current || inputPending()) return;
                  event.currentTarget.focus({ preventScroll: true });
                  navigationGeneration.current++;
                  returnToDirectory.current = true;
                  desktop.updateWindowState(window.id, {
                    reading: false,
                  });
                }}
                onReload={() => {
                  if (editor)
                    void reloadFile(
                      binding,
                      editor.path,
                      navigationGeneration.current,
                    );
                }}
                onSave={() => void save()}
                onFinishEditing={() => void finishEditing()}
                onStartEditing={() => {
                  if (!filesActive.current || !editor) return;
                  setManualFile(editor.path);
                  latest.current = {
                    ...latest.current,
                    manualFile: editor.path,
                  };
                  editorInput.current?.focus();
                }}
                onCompositionChange={compositionChanged}
                onEditorChange={(text, change) => {
                  const current = latest.current;
                  if (
                    (!filesActive.current && change.source !== 'composition') ||
                    current.blockedRecovery ||
                    !current.editor ||
                    !current.binding ||
                    current.manualFile !== current.editor.path ||
                    change.documentId !==
                      vmFileTargetKey(id, current.binding, current.editor.path)
                  )
                    return;
                  inputGeneration.current++;
                  const next = { ...current.editor, text };
                  setEditor(next);
                  latest.current = {
                    ...latest.current,
                    editor: next,
                    dirty: next.text !== next.saved,
                  };
                  persist(next);
                  setFeedback(null);
                }}
              />
            </div>
          </section>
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
