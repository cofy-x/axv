import { describe, expect, test } from 'vitest';
import type { VMFileDraft, VMFileEditorState } from './vm-file-draft';
import {
  createInitialVMProjectFilesState,
  vmProjectFilesReducer,
} from './vm-project-files-state';

describe('vmProjectFilesReducer', () => {
  test('seeds initial recovery state for clean and blocked drafts', () => {
    const clean = createInitialVMProjectFilesState({
      value: null,
      error: '',
    });
    expect(clean.pendingRecovery).toBeNull();
    expect(clean.blockedRecovery).toBe(false);
    expect(clean.draftError).toBe('');

    const draft = {
      editor: { path: 'README.md', text: 'x', saved: '', sha256: 'h0' },
    } as unknown as VMFileDraft;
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

  test('applies direct values and functional updaters while preserving reference equality on no-op', () => {
    let state = createInitialVMProjectFilesState({ value: null, error: '' });

    state = vmProjectFilesReducer(state, {
      type: 'refresh',
      value: (prev) => prev + 1,
    });
    expect(state.refresh).toBe(1);

    const editorSeed: VMFileEditorState = {
      path: 'src/index.ts',
      text: 'a',
      saved: 'a',
      sha256: 'h1',
    };
    state = vmProjectFilesReducer(state, {
      type: 'editor',
      value: editorSeed,
    });
    state = vmProjectFilesReducer(state, {
      type: 'editor',
      value: (prev) => (prev ? { ...prev, text: 'ab' } : null),
    });
    expect(state.editor?.text).toBe('ab');
    expect(state.editor?.saved).toBe('a');

    state = vmProjectFilesReducer(state, {
      type: 'previewNotice',
      value: 'recovery',
    });
    expect(state.previewNotice).toBe('recovery');

    const sameState = vmProjectFilesReducer(state, {
      type: 'previewNotice',
      value: 'recovery',
    });
    expect(sameState).toBe(state);
  });
});
