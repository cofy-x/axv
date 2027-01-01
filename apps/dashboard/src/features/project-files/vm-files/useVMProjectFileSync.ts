import { useEffect, useState } from 'react';
import type { Dispatch, MutableRefObject, RefObject } from 'react';
import { APIError } from '../../../shared/api/http';
import type { CodeEditorHandle } from '../../../shared/code-editor';
import { canTransferWindowFocus } from '../../../shared/desktop/focus-transfer';
import { vmProjectsAPI } from '../../../shared/domains/projects/vm-api';
import type { VMProjectBinding } from '../../../shared/domains/projects/vm-api';
import { projectBindingKey } from '../../../shared/domains/projects/vm-project-binding';
import { useCompactPaneFocus } from '../shared/useCompactPaneFocus';
import type { VMFileEditorState } from './vm-file-draft';
import { vmFileBindingError, vmFileTargetKey } from './vm-file-observer';
import { useVMFileObserver, vmFileSurfaceVisible } from './useVMFileObserver';
import { createVMFileError } from './useVMProjectFileActions';
import type { VMProjectFileError } from './useVMProjectFileActions';
import type { VMProjectFilesAction } from './vm-project-files-state';

export type VMFileCloseGuard = () => {
  busy: boolean;
  dirty: boolean;
  keep: () => boolean;
  discard: () => boolean;
};

export type RegisterVMFileCloseGuard = (guard: VMFileCloseGuard) => () => void;

export interface ObservationNotice {
  target: string;
  kind: 'changed' | 'error' | 'binding';
  message: string;
  reason?: string;
  code?: string;
}

export interface VMProjectFileSyncSnapshot {
  editor: VMFileEditorState | null;
  manualFile: string | null;
  binding: VMProjectBinding | null;
  saving: boolean;
  dirty: boolean;
  pendingRecovery: unknown;
  blockedRecovery: boolean;
  error: VMProjectFileError | null;
  draftError: string;
}

export function needsVMProjectReconnect(error: VMProjectFileError | null) {
  return vmFileBindingError(error?.code);
}

const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

interface UseVMProjectFileSyncOptions {
  id: string;
  section: string;
  file: string;
  isReading: boolean;
  interactive: boolean;
  windowVisible?: boolean;
  binding: VMProjectBinding | null;
  editor: VMFileEditorState | null;
  saving: boolean;
  composing: boolean;
  pendingRecovery: unknown;
  blockedRecovery: boolean;
  readRequest: number;
  reconnect: number;
  error: VMProjectFileError | null;
  connectionError?: string;
  listingError?: string;
  latest: MutableRefObject<VMProjectFileSyncSnapshot>;
  mounted: MutableRefObject<boolean>;
  filesVisible: MutableRefObject<boolean>;
  savingRef: MutableRefObject<boolean>;
  composingRef: MutableRefObject<boolean>;
  navigationGeneration: MutableRefObject<number>;
  inputGeneration: MutableRefObject<number>;
  saveGeneration: MutableRefObject<number>;
  invalidObservedBinding: MutableRefObject<string>;
  directory: RefObject<HTMLElement | null>;
  preview: RefObject<HTMLElement | null>;
  editorInput: RefObject<CodeEditorHandle | null>;
  returnToDirectory: MutableRefObject<boolean>;
  inputPending: () => boolean;
  persist: (next: VMFileEditorState | null) => boolean;
  registerFileGuard: RegisterVMFileCloseGuard;
  send: Dispatch<VMProjectFilesAction>;
}

export function useVMProjectFileSync({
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
  connectionError,
  listingError,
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
  send,
}: UseVMProjectFileSyncOptions) {
  const [observationNotice, setObservationNotice] =
    useState<ObservationNotice | null>(null);
  const observedTarget =
    binding && editor ? vmFileTargetKey(id, binding, editor.path) : '';
  const currentNotice =
    observationNotice?.target === observedTarget ? observationNotice : null;
  const existingReconnect = !!(
    needsVMProjectReconnect(error) ||
    connectionError ||
    listingError
  );
  const visibleNotice =
    (currentNotice?.kind === 'changed' &&
      error?.operation === 'save' &&
      error.code === 'file_conflict') ||
    (currentNotice?.kind === 'binding' &&
      needsVMProjectReconnect(error) &&
      currentNotice.code === error?.code &&
      currentNotice.reason === error?.reason)
      ? null
      : currentNotice;

  const checkFile = useVMFileObserver({
    enabled:
      section === 'files' &&
      windowVisible !== false &&
      (!binding ||
        invalidObservedBinding.current !== projectBindingKey(binding)),
    targetKey: observedTarget,
    activityKey: `${saving}:${composing}:${!!pendingRecovery}:${blockedRecovery}:${readRequest}:${reconnect}`,
    surface: preview,
    snapshot: () => {
      const current = latest.current;
      if (
        !mounted.current ||
        !filesVisible.current ||
        !vmFileSurfaceVisible(preview.current) ||
        !current.editor ||
        !current.binding ||
        savingRef.current ||
        composingRef.current ||
        editorInput.current?.isComposing() ||
        current.pendingRecovery ||
        current.blockedRecovery ||
        invalidObservedBinding.current === projectBindingKey(current.binding)
      )
        return null;
      return {
        projectId: id,
        binding: current.binding,
        path: current.editor.path,
        navigation: navigationGeneration.current,
        input: inputGeneration.current,
        save: saveGeneration.current,
        sha256: current.editor.sha256,
        dirty: current.dirty,
        acceptBlocked:
          current.error?.operation === 'save' ||
          needsVMProjectReconnect(current.error) ||
          !!current.draftError,
      };
    },
    read: (captured, signal) =>
      vmProjectsAPI.read(
        id,
        captured.binding,
        captured.path,
        signal,
        captured.sha256,
      ),
    receive: (value, decision) => {
      if (decision === 'changed') {
        setObservationNotice({
          target: observedTarget,
          kind: 'changed',
          message: latest.current.dirty
            ? 'File changed in VM. Draft kept.'
            : 'File changed in VM. Reload to review.',
        });
        return;
      }
      setObservationNotice(null);
      if (decision === 'same') return;
      inputGeneration.current++;
      send({
        type: 'applyObservedUpdate',
        editor: {
          path: value.path,
          text: value.content,
          saved: value.content,
          sha256: value.sha256,
        },
      });
    },
    fail: (failure, captured) => {
      const reconnectRequired =
        failure instanceof APIError && vmFileBindingError(failure.code);
      if (reconnectRequired)
        invalidObservedBinding.current = projectBindingKey(captured.binding);
      setObservationNotice({
        target: vmFileTargetKey(id, captured.binding, captured.path),
        kind: reconnectRequired ? 'binding' : 'error',
        reason: errorMessage(failure),
        code: failure instanceof APIError ? failure.code : undefined,
        message: reconnectRequired
          ? `${errorMessage(failure)} Your text is preserved. Reconnect explicitly to check the current VM environment.`
          : `Could not check VM file changes. Your text is preserved. ${errorMessage(failure)}`,
      });
    },
  });

  useEffect(() => {
    mounted.current = true;
    checkFile();
    return () => {
      mounted.current = false;
    };
  }, [checkFile, mounted]);

  useEffect(() => {
    if (
      !binding ||
      !file ||
      pendingRecovery ||
      latest.current.editor?.path === file
    )
      return;
    const controller = new AbortController();
    send({ type: 'startRead' });
    void vmProjectsAPI.read(id, binding, file, controller.signal).then(
      (value) => {
        if (!controller.signal.aborted) {
          send({
            type: 'readSucceeded',
            editor: {
              path: value.path,
              text: value.content,
              saved: value.content,
              sha256: value.sha256,
            },
          });
        }
      },
      (failure: unknown) => {
        if (!controller.signal.aborted)
          send({
            type: 'readFailed',
            error: createVMFileError('read', failure),
          });
      },
    );
    return () => {
      controller.abort();
    };
  }, [id, binding, file, pendingRecovery, readRequest, latest, send]);

  useEffect(
    () =>
      registerFileGuard(() => ({
        busy: savingRef.current || latest.current.saving || inputPending(),
        dirty:
          latest.current.dirty ||
          !!latest.current.pendingRecovery ||
          latest.current.blockedRecovery,
        keep: () =>
          latest.current.editor ? persist(latest.current.editor) : true,
        discard: () => persist(null),
      })),
    [registerFileGuard, persist, savingRef, latest, inputPending],
  );

  useCompactPaneFocus({
    interactive,
    reading: isReading,
    file,
    directory,
    preview,
    returnToDirectory,
    onInactive: () => {
      editorInput.current?.blur();
    },
    onReturnFocus: () => {
      if (
        isReading &&
        latest.current.manualFile === file &&
        !latest.current.blockedRecovery &&
        canTransferWindowFocus(preview.current)
      ) {
        editorInput.current?.focus();
        return true;
      }
      return false;
    },
  });

  return {
    observedTarget,
    currentNotice,
    existingReconnect,
    visibleNotice,
    checkFile,
  };
}
