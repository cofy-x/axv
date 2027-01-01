import type { VMProjectBinding } from '../../../shared/domains/projects/vm-api';
import type {
  VMProjectFeedback,
  VMProjectFileError,
} from './useVMProjectFileActions';
import type { VMFileDraft, VMFileEditorState } from './vm-file-draft';

export type VMProjectRecoverySeed = {
  value: VMFileDraft | null;
  error: string;
};

export type ToolNotice = '' | 'recovery' | 'error' | 'working';

export interface VMProjectFilesState {
  previewNotice: ToolNotice;
  backupNotice: ToolNotice;
  githubNotice: '' | 'error' | 'working';
  pendingRecovery: VMFileDraft | null;
  blockedRecovery: boolean;
  draftError: string;
  reconnect: number;
  originalBinding: VMProjectBinding | null;
  editor: VMFileEditorState | null;
  manualFile: string | null;
  saving: boolean;
  reading: boolean;
  readRequest: number;
  refresh: number;
  error: VMProjectFileError | null;
  feedback: VMProjectFeedback | null;
  composing: boolean;
}

export type VMProjectFilesAction =
  | { type: 'setPreviewNotice'; notice: ToolNotice }
  | { type: 'setBackupNotice'; notice: ToolNotice }
  | { type: 'setGitHubNotice'; notice: '' | 'error' | 'working' }
  | { type: 'restoreDraft'; draft: VMFileDraft }
  | { type: 'discardRecovery' }
  | { type: 'clearBlockedRecovery' }
  | { type: 'startRead' }
  | { type: 'readSucceeded'; editor: VMFileEditorState }
  | { type: 'readFailed'; error: VMProjectFileError }
  | { type: 'startEditing'; path: string }
  | { type: 'applyEditorChange'; text: string }
  | { type: 'applyObservedUpdate'; editor: VMFileEditorState }
  | { type: 'finishEditing' }
  | { type: 'startSave' }
  | { type: 'saveSucceeded'; savedText: string; sha256: string }
  | { type: 'saveFailed'; error: VMProjectFileError }
  | { type: 'resetForNavigation' }
  | { type: 'resetForReload' }
  | { type: 'resetForReconnect' }
  | { type: 'prepareCreatedFile'; path: string }
  | { type: 'setDraftError'; error: string }
  | { type: 'setError'; error: VMProjectFileError | null }
  | { type: 'setFeedback'; feedback: VMProjectFeedback | null }
  | { type: 'setComposing'; composing: boolean }
  | { type: 'bumpRefresh' };

export function createInitialVMProjectFilesState(
  recovery: VMProjectRecoverySeed,
): VMProjectFilesState {
  return {
    previewNotice: '',
    backupNotice: '',
    githubNotice: '',
    pendingRecovery: recovery.value,
    blockedRecovery: !!recovery.error,
    draftError: recovery.error,
    reconnect: 0,
    originalBinding: null,
    editor: null,
    manualFile: null,
    saving: false,
    reading: false,
    readRequest: 0,
    refresh: 0,
    error: null,
    feedback: null,
    composing: false,
  };
}

export function isVMFileDirty(editor: VMFileEditorState | null): boolean {
  return !!editor && editor.text !== editor.saved;
}

export function vmProjectFilesReducer(
  state: VMProjectFilesState,
  action: VMProjectFilesAction,
): VMProjectFilesState {
  switch (action.type) {
    case 'setPreviewNotice':
      return state.previewNotice === action.notice
        ? state
        : { ...state, previewNotice: action.notice };

    case 'setBackupNotice':
      return state.backupNotice === action.notice
        ? state
        : { ...state, backupNotice: action.notice };

    case 'setGitHubNotice':
      return state.githubNotice === action.notice
        ? state
        : { ...state, githubNotice: action.notice };

    case 'restoreDraft':
      return {
        ...state,
        originalBinding: action.draft.binding,
        editor: action.draft.editor,
        manualFile: action.draft.editor.path,
        pendingRecovery: null,
      };

    case 'discardRecovery':
      return state.pendingRecovery === null
        ? state
        : { ...state, pendingRecovery: null };

    case 'clearBlockedRecovery':
      return !state.blockedRecovery
        ? state
        : { ...state, blockedRecovery: false };

    case 'startRead':
      return { ...state, reading: true, error: null };

    case 'readSucceeded':
      return { ...state, reading: false, editor: action.editor };

    case 'readFailed':
      return { ...state, reading: false, error: action.error };

    case 'startEditing':
      return state.manualFile === action.path
        ? state
        : { ...state, manualFile: action.path };

    case 'applyEditorChange':
      if (!state.editor) return state;
      return {
        ...state,
        editor: { ...state.editor, text: action.text },
        feedback: null,
      };

    case 'applyObservedUpdate':
      return {
        ...state,
        editor: action.editor,
        feedback: { kind: 'automatic', message: 'Updated from VM.' },
      };

    case 'finishEditing':
      if (!state.editor) return state;
      return {
        ...state,
        editor: { ...state.editor, text: state.editor.saved },
        manualFile: null,
        feedback: null,
      };

    case 'startSave':
      return { ...state, saving: true, error: null, feedback: null };

    case 'saveSucceeded': {
      if (!state.editor) return { ...state, saving: false };
      const next: VMFileEditorState = {
        ...state.editor,
        saved: action.savedText,
        sha256: action.sha256,
      };
      return {
        ...state,
        saving: false,
        editor: next,
        refresh: state.refresh + 1,
        feedback: {
          kind: 'action',
          message:
            next.text === next.saved
              ? 'Saved in VM.'
              : 'Snapshot saved in VM. Newer typing is unsaved.',
        },
      };
    }

    case 'saveFailed':
      return { ...state, saving: false, error: action.error };

    case 'resetForNavigation':
      return {
        ...state,
        editor: null,
        manualFile: null,
        readRequest: state.readRequest + 1,
        error: null,
        feedback: null,
      };

    case 'resetForReload':
      return {
        ...state,
        editor: null,
        manualFile: null,
        readRequest: state.readRequest + 1,
        error: null,
        feedback: null,
      };

    case 'resetForReconnect':
      return {
        ...state,
        editor: null,
        manualFile: null,
        originalBinding: null,
        error: null,
        feedback: null,
        reconnect: state.reconnect + 1,
      };

    case 'prepareCreatedFile':
      return {
        ...state,
        editor: null,
        manualFile: action.path,
        readRequest: state.readRequest + 1,
        feedback: { kind: 'action', message: `Created ${action.path} in VM.` },
      };

    case 'setDraftError':
      return state.draftError === action.error
        ? state
        : { ...state, draftError: action.error };

    case 'setError':
      return Object.is(state.error, action.error)
        ? state
        : { ...state, error: action.error };

    case 'setFeedback':
      return Object.is(state.feedback, action.feedback)
        ? state
        : { ...state, feedback: action.feedback };

    case 'setComposing':
      return state.composing === action.composing
        ? state
        : { ...state, composing: action.composing };

    case 'bumpRefresh':
      return { ...state, refresh: state.refresh + 1 };
  }
}

export interface VMProjectFilesStore {
  getSnapshot: () => VMProjectFilesState;
  subscribe: (listener: () => void) => () => void;
  dispatch: (action: VMProjectFilesAction) => VMProjectFilesState;
}

/**
 * Single authoritative state store for a VM project file browser window.
 * Keeps synchronous snapshots immune to concurrent or interrupted renders.
 */
export function createVMProjectFilesStore(
  recovery: VMProjectRecoverySeed,
): VMProjectFilesStore {
  let state = createInitialVMProjectFilesState(recovery);
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    dispatch(action) {
      const next = vmProjectFilesReducer(state, action);
      if (next !== state) {
        state = next;
        for (const listener of listeners) listener();
      }
      return state;
    },
  };
}
