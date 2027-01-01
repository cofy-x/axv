import { useCallback, useMemo, useReducer, useRef, useState } from 'react';
import type { DesktopAPI, DesktopWindow } from '@cofy-x/axv-nextstep';
import { formatErrorMessage } from '../../../shared/api/http';
import { useResource } from '../../../shared/api/useResource';
import type { CodeEditorHandle } from '../../../shared/code-editor';
import { vmProjectsAPI } from '../../../shared/domains/projects/vm-api';
import { projectBindingKey } from '../../../shared/domains/projects/vm-project-binding';
import {
  sameVMProjectVolume,
  vmProjectVolumeScope,
} from '../../../shared/domains/machines/vm-project-volume';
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
import { useStickyListing } from '../shared/useStickyListing';

export function useVMProjectFilesController({
  window,
  desktop,
  windowVisible,
  windowInteractive,
  recoveryKey,
  registerFileGuard,
}: {
  window: DesktopWindow;
  desktop: DesktopAPI;
  windowVisible?: boolean;
  windowInteractive?: boolean;
  recoveryKey: string;
  registerFileGuard: RegisterVMFileCloseGuard;
}) {
  const id = window.params.vmProjectId!;
  const hostId = window.params.hostId || '';
  const section: 'files' | 'previews' | 'backups' | 'github' =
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
      return { value: null, error: formatErrorMessage(error) };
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
  const setters = useMemo(() => createVMProjectFilesSetters(dispatch), []);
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
  } = setters;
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
    (signal: AbortSignal) =>
      binding && !pendingRecovery
        ? vmProjectsAPI.files(id, binding, folder, cursor, signal)
        : Promise.resolve(null),
    [id, binding, folder, cursor, pendingRecovery],
  );
  const listingTarget = JSON.stringify([
    id,
    folder,
    cursor,
    binding && projectBindingKey(binding),
    !!pendingRecovery,
  ]);
  const listingResource = useResource(
    JSON.stringify([listingTarget, refresh]),
    loadDirectory,
    undefined,
    { keepPreviousData: true },
  );
  const listingData = useStickyListing(
    listingTarget,
    listingResource.data ?? undefined,
  );
  const listing = { ...listingResource, data: listingData };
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

  const sync = useVMProjectFileSync({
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

  const actions = useVMProjectFileActions({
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
  const fileNotice: '' | 'recovery' | 'error' =
    pendingRecovery || blockedRecovery
      ? 'recovery'
      : fileErrors.length ||
          sync.currentNotice?.kind === 'error' ||
          sync.currentNotice?.kind === 'binding'
        ? 'error'
        : '';

  const launchers = useVMProjectLaunchers({
    desktop,
    windowId: window.id,
    binding: unavailable ? null : binding,
    project,
    folder,
    mounted,
    onFeedback: setFeedback,
  });

  return {
    id,
    hostId,
    section,
    interactive,
    folder,
    file,
    cursor,
    isReading,
    binding,
    project,
    connection,
    listing,
    dirty,
    editing,
    unavailable,
    fileErrors,
    fileNotice,
    previewNotice,
    backupNotice,
    githubNotice,
    pendingRecovery,
    blockedRecovery,
    editor,
    saving,
    reading,
    error,
    feedback,
    composing,
    sync,
    actions,
    launchers,
    refs: {
      mounted,
      composingRef,
      directory,
      preview,
      editorInput,
      latest,
      filesActive,
      navigationGeneration,
      inputGeneration,
      returnToDirectory,
    },
    setters: {
      setPreviewNotice,
      setBackupNotice,
      setGitHubNotice,
      setPendingRecovery,
      setBlockedRecovery,
      setOriginalBinding,
      setEditor,
      setManualFile,
      setReadRequest,
      setRefresh,
      setFeedback,
    },
    selectSection,
    focusContent,
    inputPending,
    persist,
    compositionChanged,
  };
}
