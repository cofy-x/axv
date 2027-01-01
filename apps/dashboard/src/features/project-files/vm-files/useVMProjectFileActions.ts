import type { Dispatch, MutableRefObject } from 'react';
import type { DesktopAPI } from '@cofy-x/axv-nextstep';
import { APIError } from '../../../shared/api/http';
import type {
  CodeEditorChange,
  CodeEditorHandle,
} from '../../../shared/code-editor';
import {
  confirmDialog,
  nameDialog,
  runCommand,
} from '../../../shared/desktop/dialogs';
import { vmProjectsAPI } from '../../../shared/domains/projects/vm-api';
import type { VMProjectBinding } from '../../../shared/domains/projects/vm-api';
import { downloadDraft } from './download-draft';
import { vmFileTargetKey } from './vm-file-observer';
import type { VMFileDraft, VMFileEditorState } from './vm-file-draft';
import type { VMProjectFilesAction } from './vm-project-files-state';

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
  returnToDirectory: MutableRefObject<boolean>;
  editorInput: MutableRefObject<CodeEditorHandle | null>;
  latest: MutableRefObject<VMProjectLatestState>;
  inputPending: () => boolean;
  filesAreVisible: () => boolean;
  persist: (
    next: VMFileEditorState | null,
    nextBinding?: VMProjectBinding | null,
  ) => boolean;
  send: Dispatch<VMProjectFilesAction>;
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
  returnToDirectory,
  editorInput,
  latest,
  inputPending,
  filesAreVisible,
  persist,
  send,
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
    send({ type: 'discardRecovery' });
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
    send({ type: 'resetForNavigation' });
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
    send({ type: 'resetForNavigation' });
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
    send({ type: 'startSave' });
    try {
      const value = await vmProjectsAPI.write(
        id,
        snapshot.binding,
        snapshot.editor.path,
        snapshot.editor.text,
        snapshot.editor.sha256,
      );
      if (!mounted.current) return;
      send({
        type: 'saveSucceeded',
        savedText: snapshot.editor.text,
        sha256: value.sha256,
      });
      persist(latest.current.editor, snapshot.binding);
    } catch (error) {
      if (mounted.current)
        send({
          type: 'saveFailed',
          error: {
            ...createVMFileError('save', error),
            message: `${errorMessage(error)} Your draft is preserved. Reload or reconnect requires discarding it explicitly.`,
          },
        });
    } finally {
      savingRef.current = false;
      saveGeneration.current++;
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
    inputGeneration.current++;
    send({ type: 'finishEditing' });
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
    send({ type: 'resetForReload' });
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
    invalidObservedBinding.current = '';
    send({ type: 'resetForReconnect' });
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
      send({
        type: 'setError',
        error: createVMFileError(
          'create',
          'Enter a single file or folder name.',
        ),
      });
      return;
    }
    const path = [folder, name].filter(Boolean).join('/');
    const creation =
      kind === 'file' ? ++fileCreationGeneration.current : undefined;
    send({ type: 'setError', error: null });
    try {
      if (kind === 'folder') await vmProjectsAPI.mkdir(id, target, path);
      else await vmProjectsAPI.write(id, target, path, '', '');
      if (!mounted.current || latest.current.binding !== target) return;
      send({ type: 'bumpRefresh' });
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
        send({ type: 'prepareCreatedFile', path });
        desktop.updateWindowState(windowId, { file: path, reading: true });
      } else {
        send({
          type: 'setFeedback',
          feedback: { kind: 'action', message: `Created ${path} in VM.` },
        });
      }
    } catch (error) {
      if (mounted.current && latest.current.binding === target)
        send({ type: 'setError', error: createVMFileError('create', error) });
    }
  }

  function restoreDraft() {
    const draft = latest.current.pendingRecovery;
    if (!draft) return;
    navigationGeneration.current++;
    send({ type: 'restoreDraft', draft });
    desktop.updateWindowState(windowId, {
      file: draft.editor.path,
      folder: draft.editor.path.split('/').slice(0, -1).join('/'),
      reading: true,
    });
  }

  function discardDraft() {
    if (persist(null)) send({ type: 'discardRecovery' });
  }

  async function discardBlockedRecovery() {
    const confirmed = await confirmDialog(desktop, {
      title: 'Discard stored recovery?',
      message:
        'This removes the unreadable VM project recovery record from this tab. Its contents cannot be recovered by AXV afterward.',
      confirmLabel: 'Discard',
    });
    if (confirmed && persist(null)) send({ type: 'clearBlockedRecovery' });
  }

  function startEditing() {
    const current = latest.current.editor;
    if (!filesActive.current || !current) return;
    send({ type: 'startEditing', path: current.path });
    editorInput.current?.focus();
  }

  function handleEditorChange(text: string, change: CodeEditorChange) {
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
    send({ type: 'applyEditorChange', text });
    if (latest.current.editor) persist(latest.current.editor);
  }

  function backToDirectory(trigger?: HTMLButtonElement | null) {
    if (!filesActive.current || inputPending()) return;
    trigger?.focus({ preventScroll: true });
    navigationGeneration.current++;
    returnToDirectory.current = true;
    desktop.updateWindowState(windowId, { reading: false });
  }

  function retryRead() {
    send({ type: 'resetForReload' });
  }

  function refreshListing() {
    send({ type: 'bumpRefresh' });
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
    restoreDraft,
    discardDraft,
    discardBlockedRecovery,
    startEditing,
    handleEditorChange,
    backToDirectory,
    retryRead,
    refreshListing,
  };
}
