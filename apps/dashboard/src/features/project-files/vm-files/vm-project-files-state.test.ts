import { describe, expect, test } from 'vitest';
import type { VMFileDraft, VMFileEditorState } from './vm-file-draft';
import {
  createInitialVMProjectFilesState,
  createVMProjectFilesStore,
  isVMFileDirty,
  vmProjectFilesReducer,
} from './vm-project-files-state';

const editorSeed: VMFileEditorState = {
  path: 'src/index.ts',
  text: 'hello',
  saved: 'hello',
  sha256: 'h1',
};

describe('vmProjectFilesReducer', () => {
  test('seeds initial recovery state for clean and blocked drafts', () => {
    const clean = createInitialVMProjectFilesState({ value: null, error: '' });
    expect(clean.pendingRecovery).toBeNull();
    expect(clean.blockedRecovery).toBe(false);
    expect(clean.draftError).toBe('');

    const draft = {
      binding: {
        hostId: 'h',
        projectId: 'p',
        projectRevision: 1,
        volumeId: 'v',
        volumeRevision: 1,
        machineId: 'm',
        bootId: 'b',
        instanceId: 'i',
      },
      editor: editorSeed,
    } as VMFileDraft;
    const recovered = createInitialVMProjectFilesState({
      value: draft,
      error: '',
    });
    expect(recovered.pendingRecovery).toBe(draft);
    expect(recovered.blockedRecovery).toBe(false);

    const blocked = createInitialVMProjectFilesState({
      value: null,
      error: 'Local draft storage is corrupted',
    });
    expect(blocked.blockedRecovery).toBe(true);
    expect(blocked.draftError).toBe('Local draft storage is corrupted');
  });

  test('handles read, edit, save (including concurrent typing), and finish transitions atomically', () => {
    let state = createInitialVMProjectFilesState({ value: null, error: '' });
    state = vmProjectFilesReducer(state, { type: 'startRead' });
    expect(state.reading).toBe(true);

    state = vmProjectFilesReducer(state, {
      type: 'readSucceeded',
      editor: editorSeed,
    });
    expect(state.reading).toBe(false);
    expect(state.editor).toEqual(editorSeed);
    expect(isVMFileDirty(state.editor)).toBe(false);

    state = vmProjectFilesReducer(state, {
      type: 'startEditing',
      path: editorSeed.path,
    });
    state = vmProjectFilesReducer(state, {
      type: 'applyEditorChange',
      text: 'hello world',
    });
    expect(isVMFileDirty(state.editor)).toBe(true);

    // Simulate save snapshot resolving after user typed more text.
    state = vmProjectFilesReducer(state, { type: 'startSave' });
    expect(state.saving).toBe(true);
    state = vmProjectFilesReducer(state, {
      type: 'applyEditorChange',
      text: 'hello world!',
    });
    state = vmProjectFilesReducer(state, {
      type: 'saveSucceeded',
      savedText: 'hello world',
      sha256: 'h2',
    });
    expect(state.saving).toBe(false);
    expect(state.editor?.sha256).toBe('h2');
    expect(state.editor?.saved).toBe('hello world');
    expect(state.editor?.text).toBe('hello world!');
    expect(state.refresh).toBe(1);
    expect(state.feedback?.message).toContain('Newer typing is unsaved');

    state = vmProjectFilesReducer(state, { type: 'finishEditing' });
    expect(state.manualFile).toBeNull();
    expect(state.editor?.text).toBe('hello world');
    expect(isVMFileDirty(state.editor)).toBe(false);
  });

  test('preserves reference equality for no-op notice updates', () => {
    let state = createInitialVMProjectFilesState({ value: null, error: '' });
    state = vmProjectFilesReducer(state, {
      type: 'setPreviewNotice',
      notice: 'recovery',
    });
    expect(state.previewNotice).toBe('recovery');
    const sameState = vmProjectFilesReducer(state, {
      type: 'setPreviewNotice',
      notice: 'recovery',
    });
    expect(sameState).toBe(state);
  });

  test('resets editor and increments counters on navigation and reconnect', () => {
    let state = createInitialVMProjectFilesState({ value: null, error: '' });
    state = vmProjectFilesReducer(state, {
      type: 'restoreDraft',
      draft: {
        binding: {
          hostId: 'h',
          projectId: 'p',
          projectRevision: 1,
          volumeId: 'v',
          volumeRevision: 1,
          machineId: 'm',
          bootId: 'b',
          instanceId: 'i',
        },
        editor: editorSeed,
      },
    });
    expect(state.originalBinding?.machineId).toBe('m');
    expect(state.manualFile).toBe(editorSeed.path);

    state = vmProjectFilesReducer(state, { type: 'resetForReconnect' });
    expect(state.editor).toBeNull();
    expect(state.manualFile).toBeNull();
    expect(state.originalBinding).toBeNull();
    expect(state.reconnect).toBe(1);

    state = vmProjectFilesReducer(state, {
      type: 'prepareCreatedFile',
      path: 'new.ts',
    });
    expect(state.manualFile).toBe('new.ts');
    expect(state.readRequest).toBe(1);
    expect(state.feedback?.message).toBe('Created new.ts in VM.');
  });

  test('createVMProjectFilesStore updates snapshots synchronously and skips no-op notifications', () => {
    const store = createVMProjectFilesStore({ value: null, error: '' });
    let notifications = 0;
    const unsubscribe = store.subscribe(() => {
      notifications++;
    });

    const next = store.dispatch({
      type: 'setPreviewNotice',
      notice: 'recovery',
    });
    expect(next.previewNotice).toBe('recovery');
    expect(store.getSnapshot().previewNotice).toBe('recovery');
    expect(notifications).toBe(1);

    store.dispatch({ type: 'setPreviewNotice', notice: 'recovery' });
    expect(notifications).toBe(1);

    unsubscribe();
    store.dispatch({ type: 'bumpRefresh' });
    expect(store.getSnapshot().refresh).toBe(1);
    expect(notifications).toBe(1);
  });
});
