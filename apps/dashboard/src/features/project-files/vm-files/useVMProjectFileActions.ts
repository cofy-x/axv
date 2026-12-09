import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import type { DesktopAPI } from '@cofy-x/axv-nextstep';
import { APIError } from '../../../shared/api/http';
import type { CodeEditorHandle } from '../../../shared/code-editor';
import { downloadDraft } from '../../../shared/drafts/download';
import { nameDialog, runCommand } from '../../../shared/desktop/dialogs';
import { vmProjectsAPI } from '../../../shared/domains/projects/vm-api';
import type { VMProjectBinding } from '../../../shared/domains/projects/vm-api';
import type { VMFileDraft, VMFileEditorState } from './vm-file-draft';

export interface VMProjectFeedback {
  kind: 'automatic' | 'action';
  message: string;
}

export interface VMProjectFileError {
  reason: string;
  message: string;
  operation: 'read' | 'save' | 'create';
  code?: string;
}

const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

export function createVMFileError(
  operation: VMProjectFileError['operation'],
  error: unknown,
): VMProjectFileError {
  return {
    operation,
    reason: errorMessage(error),
    message: errorMessage(error),
    code: error instanceof APIError ? error.code : undefined,
  };
}

export interface VMProjectLatestState {
  editor: VMFileEditorState | null;
  manualFile: string | null;
  binding: VMProjectBinding | null;
  saving: boolean;
  dirty: boolean;
  pendingRecovery: VMFileDraft | null;
  blockedRecovery: boolean;
  error: VMProjectFileError | null;
  draftError: string;
}

interface UseVMProjectFileActionsOptions {
  id: string;
  windowId: string;
  desktop: DesktopAPI;
  folder: string;
  file: string;
  interactive: boolean;
  blockedRecovery: boolean;
  filesActive: MutableRefObject<boolean>;
  mounted: MutableRefObject<boolean>;
  savingRef: MutableRefObject<boolean>;
  navigationGeneration: MutableRefObject<number>;
  fileCreationGeneration: MutableRefObject<number>;
  inputGeneration: MutableRefObject<number>;
  saveGeneration: MutableRefObject<number>;
  invalidObservedBinding: MutableRefObject<string>;
  editorInput: MutableRefObject<CodeEditorHandle | null>;
  latest: MutableRefObject<VMProjectLatestState>;
  inputPending: () => boolean;
  filesAreVisible: () => boolean;
  persist: (
    next: VMFileEditorState | null,
    nextBinding?: VMProjectBinding | null,
  ) => boolean;
  setPendingRecovery: Dispatch<SetStateAction<VMFileDraft | null>>;
  setOriginalBinding: Dispatch<SetStateAction<VMProjectBinding | null>>;
  setEditor: Dispatch<SetStateAction<VMFileEditorState | null>>;
  setManualFile: Dispatch<SetStateAction<string | null>>;
  setSaving: Dispatch<SetStateAction<boolean>>;
  setReadRequest: Dispatch<SetStateAction<number>>;
  setRefresh: Dispatch<SetStateAction<number>>;
  setReconnect: Dispatch<SetStateAction<number>>;
  setError: Dispatch<SetStateAction<VMProjectFileError | null>>;
  setFeedback: Dispatch<SetStateAction<VMProjectFeedback | null>>;
}

export function useVMProjectFileActions({
  id,
  windowId,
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
}: UseVMProjectFileActionsOptions) {
  async function discardBefore(action: string, isCurrent = filesAreVisible) {
    if (savingRef.current || inputPending()) return false;
    if (!latest.current.dirty && !latest.current.pendingRecovery) return true;
    const answer = await desktop.dialog({
      title: 'Discard unsaved changes?',
      message: `${action} discards the current draft and its recovery copy.`,
      buttons: [
        { label: 'Cancel', value: 'cancel', cancel: true },
        { label: 'Discard', value: 'discard', default: true },
      ],
    });
    if (
      answer?.button !== 'discard' ||
      inputPending() ||
      !isCurrent() ||
      !persist(null)
    )
      return false;
    setPendingRecovery(null);
    return true;
  }

  async function navigate(path: string, nextFile = '') {
    if (!filesActive.current || inputPending()) return;
    if (
      path === folder &&
      nextFile === file &&
      latest.current.editor?.path === nextFile
    ) {
      navigationGeneration.current++;
      desktop.updateWindowState(windowId, { reading: true });
      return;
    }
    if (!(await discardBefore('Opening another location'))) return;
    navigationGeneration.current++;
    setEditor(null);
    setManualFile(null);
    setReadRequest((value) => value + 1);
    setError(null);
    setFeedback(null);
    desktop.updateWindowState(windowId, {
      folder: path,
      file: nextFile,
      cursor: '',
      reading: !!nextFile,
    });
  }

  async function openFileFromSection(
    filePath: string,
    isCurrent: () => boolean,
  ) {
    if (
      !mounted.current ||
      !filePath ||
      latest.current.blockedRecovery ||
      savingRef.current ||
      inputPending() ||
      !isCurrent()
    )
      return;
    const parentFolder = filePath.includes('/')
      ? filePath.slice(0, filePath.lastIndexOf('/'))
      : '';
    if (
      parentFolder === folder &&
      filePath === file &&
      latest.current.editor?.path === filePath
    ) {
      navigationGeneration.current++;
      desktop.updateWindowState(windowId, {
        projectSection: 'files',
        reading: true,
      });
      return;
    }
    if (!(await discardBefore('Opening another file', isCurrent))) return;
    if (
      latest.current.blockedRecovery ||
      savingRef.current ||
      inputPending() ||
      !isCurrent()
    )
      return;
    navigationGeneration.current++;
    setEditor(null);
    setManualFile(null);
    setReadRequest((value) => value + 1);
    setError(null);
    setFeedback(null);
    desktop.updateWindowState(windowId, {
      projectSection: 'files',
      folder: parentFolder,
      file: filePath,
      cursor: '',
      reading: true,
    });
  }

  async function save() {
    const snapshot = latest.current;
    if (
      !filesActive.current ||
      !snapshot.editor ||
      snapshot.manualFile !== snapshot.editor.path ||
      !snapshot.binding ||
      blockedRecovery ||
      inputPending() ||
      savingRef.current ||
      !snapshot.dirty
    )
      return;
    savingRef.current = true;
    saveGeneration.current++;
    setSaving(true);
    setError(null);
    setFeedback(null);
    try {
      const value = await vmProjectsAPI.write(
        id,
        snapshot.binding,
        snapshot.editor.path,
        snapshot.editor.text,
        snapshot.editor.sha256,
      );
      if (!mounted.current) return;
      const current = latest.current.editor!;
      const next = {
        ...current,
        saved: snapshot.editor.text,
        sha256: value.sha256,
      };
      setEditor(next);
      latest.current = {
        ...latest.current,
        editor: next,
        dirty: next.text !== next.saved,
      };
      persist(next, snapshot.binding);
      setFeedback({
        kind: 'action',
        message:
          next.text === next.saved
            ? 'Saved in VM.'
            : 'Snapshot saved in VM. Newer typing is unsaved.',
      });
      setRefresh((value) => value + 1);
    } catch (error) {
      if (mounted.current)
        setError({
          ...createVMFileError('save', error),
          message: `${errorMessage(error)} Your draft is preserved. Reload or reconnect requires discarding it explicitly.`,
        });
    } finally {
      savingRef.current = false;
      saveGeneration.current++;
      if (mounted.current) setSaving(false);
    }
  }

  function ownsLocation(
    target: VMProjectBinding | null,
    generation: number,
    path?: string,
  ) {
    return (
      mounted.current &&
      filesAreVisible() &&
      latest.current.binding === target &&
      navigationGeneration.current === generation &&
      (path === undefined || latest.current.editor?.path === path)
    );
  }

  function downloadFileDraft(
    target: VMProjectBinding | null,
    path: string,
    generation: number,
  ) {
    void runCommand(desktop, async () => {
      if (
        !ownsLocation(target, generation, path) ||
        inputPending() ||
        latest.current.pendingRecovery ||
        latest.current.blockedRecovery
      )
        throw new Error('This action is no longer available for this file.');
      downloadDraft(path, latest.current.editor!.text);
    });
  }

  async function finishEditing() {
    const snapshot = latest.current;
    if (
      !filesActive.current ||
      !snapshot.editor ||
      snapshot.manualFile !== snapshot.editor.path ||
      savingRef.current
    )
      return;
    const path = snapshot.editor.path;
    const generation = navigationGeneration.current;
    const isCurrent = () =>
      ownsLocation(snapshot.binding, generation, path) &&
      latest.current.manualFile === path;
    if (
      !(await discardBefore('Ending manual editing', isCurrent)) ||
      !isCurrent()
    )
      return;
    const current = latest.current.editor!;
    const next = { ...current, text: current.saved };
    inputGeneration.current++;
    setEditor(next);
    setManualFile(null);
    latest.current = {
      ...latest.current,
      editor: next,
      manualFile: null,
      dirty: false,
    };
    setFeedback(null);
    editorInput.current?.blur();
  }

  async function reloadFile(
    target: VMProjectBinding | null,
    path: string,
    generation: number,
  ) {
    const isCurrent = () => ownsLocation(target, generation, path);
    if (
      !interactive ||
      !isCurrent() ||
      !(await discardBefore('Reloading the file', isCurrent)) ||
      !isCurrent()
    )
      return;
    navigationGeneration.current++;
    setEditor(null);
    setManualFile(null);
    setError(null);
    setFeedback(null);
    setReadRequest((value) => value + 1);
    desktop.updateWindowState(windowId, { reading: true });
  }

  async function reconnectProject(
    target = latest.current.binding,
    generation = navigationGeneration.current,
  ) {
    const isCurrent = () => ownsLocation(target, generation);
    if (
      !interactive ||
      !isCurrent() ||
      !(await discardBefore('Reconnecting', isCurrent)) ||
      !isCurrent()
    )
      return;
    navigationGeneration.current++;
    setEditor(null);
    setManualFile(null);
    setOriginalBinding(null);
    invalidObservedBinding.current = '';
    setError(null);
    setFeedback(null);
    setReconnect((value) => value + 1);
  }

  async function create(kind: 'file' | 'folder') {
    const target = latest.current.binding;
    const generation = navigationGeneration.current;
    if (
      !target ||
      !interactive ||
      savingRef.current ||
      blockedRecovery ||
      inputPending()
    )
      return;
    const name = await nameDialog(
      desktop,
      kind === 'file' ? 'New File' : 'New Folder',
      '',
    );
    if (
      !name ||
      inputPending() ||
      !mounted.current ||
      !filesAreVisible() ||
      navigationGeneration.current !== generation ||
      latest.current.binding !== target
    )
      return;
    if (
      name.includes('/') ||
      name.includes('\\') ||
      name === '.' ||
      name === '..'
    ) {
      setError(
        createVMFileError('create', 'Enter a single file or folder name.'),
      );
      return;
    }
    const path = [folder, name].filter(Boolean).join('/');
    const creation =
      kind === 'file' ? ++fileCreationGeneration.current : undefined;
    setError(null);
    try {
      if (kind === 'folder') await vmProjectsAPI.mkdir(id, target, path);
      else await vmProjectsAPI.write(id, target, path, '', '');
      if (!mounted.current || latest.current.binding !== target) return;
      setRefresh((value) => value + 1);
      if (
        kind === 'file' &&
        filesActive.current &&
        creation === fileCreationGeneration.current &&
        navigationGeneration.current === generation &&
        !inputPending() &&
        !savingRef.current &&
        !latest.current.dirty &&
        !latest.current.pendingRecovery &&
        !latest.current.blockedRecovery
      ) {
        navigationGeneration.current++;
        setEditor(null);
        setManualFile(path);
        setReadRequest((value) => value + 1);
        desktop.updateWindowState(windowId, { file: path, reading: true });
      }
      setFeedback({ kind: 'action', message: `Created ${path} in VM.` });
    } catch (error) {
      if (mounted.current && latest.current.binding === target)
        setError(createVMFileError('create', error));
    }
  }

  return {
    navigate,
    openFileFromSection,
    save,
    ownsLocation,
    downloadFileDraft,
    finishEditing,
    reloadFile,
    reconnectProject,
    create,
  };
}
