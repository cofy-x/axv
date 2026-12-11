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

export type StateUpdater<T> = T | ((prev: T) => T);

export function applyUpdater<T>(current: T, next: StateUpdater<T>): T {
  return typeof next === 'function' ? (next as (prev: T) => T)(current) : next;
}

export interface VMProjectFilesState {
  previewNotice: '' | 'recovery' | 'error' | 'working';
  backupNotice: '' | 'recovery' | 'error' | 'working';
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

export type VMProjectFilesAction = {
  [K in keyof VMProjectFilesState]: {
    type: K;
    value: StateUpdater<VMProjectFilesState[K]>;
  };
}[keyof VMProjectFilesState];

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

function updateField<K extends keyof VMProjectFilesState>(
  state: VMProjectFilesState,
  field: K,
  value: StateUpdater<VMProjectFilesState[K]>,
): VMProjectFilesState {
  const next = applyUpdater(state[field], value);
  if (Object.is(next, state[field])) return state;
  return { ...state, [field]: next };
}

export function vmProjectFilesReducer(
  state: VMProjectFilesState,
  action: VMProjectFilesAction,
): VMProjectFilesState {
  switch (action.type) {
    case 'previewNotice':
      return updateField(state, 'previewNotice', action.value);
    case 'backupNotice':
      return updateField(state, 'backupNotice', action.value);
    case 'githubNotice':
      return updateField(state, 'githubNotice', action.value);
    case 'pendingRecovery':
      return updateField(state, 'pendingRecovery', action.value);
    case 'blockedRecovery':
      return updateField(state, 'blockedRecovery', action.value);
    case 'draftError':
      return updateField(state, 'draftError', action.value);
    case 'reconnect':
      return updateField(state, 'reconnect', action.value);
    case 'originalBinding':
      return updateField(state, 'originalBinding', action.value);
    case 'editor':
      return updateField(state, 'editor', action.value);
    case 'manualFile':
      return updateField(state, 'manualFile', action.value);
    case 'saving':
      return updateField(state, 'saving', action.value);
    case 'reading':
      return updateField(state, 'reading', action.value);
    case 'readRequest':
      return updateField(state, 'readRequest', action.value);
    case 'refresh':
      return updateField(state, 'refresh', action.value);
    case 'error':
      return updateField(state, 'error', action.value);
    case 'feedback':
      return updateField(state, 'feedback', action.value);
    case 'composing':
      return updateField(state, 'composing', action.value);
  }
}

export function createVMProjectFilesSetters(
  dispatch: (action: VMProjectFilesAction) => void,
) {
  return {
    setPreviewNotice: (
      value: StateUpdater<VMProjectFilesState['previewNotice']>,
    ) => dispatch({ type: 'previewNotice', value }),
    setBackupNotice: (
      value: StateUpdater<VMProjectFilesState['backupNotice']>,
    ) => dispatch({ type: 'backupNotice', value }),
    setGitHubNotice: (
      value: StateUpdater<VMProjectFilesState['githubNotice']>,
    ) => dispatch({ type: 'githubNotice', value }),
    setPendingRecovery: (
      value: StateUpdater<VMProjectFilesState['pendingRecovery']>,
    ) => dispatch({ type: 'pendingRecovery', value }),
    setBlockedRecovery: (
      value: StateUpdater<VMProjectFilesState['blockedRecovery']>,
    ) => dispatch({ type: 'blockedRecovery', value }),
    setDraftError: (value: StateUpdater<VMProjectFilesState['draftError']>) =>
      dispatch({ type: 'draftError', value }),
    setReconnect: (value: StateUpdater<VMProjectFilesState['reconnect']>) =>
      dispatch({ type: 'reconnect', value }),
    setOriginalBinding: (
      value: StateUpdater<VMProjectFilesState['originalBinding']>,
    ) => dispatch({ type: 'originalBinding', value }),
    setEditor: (value: StateUpdater<VMProjectFilesState['editor']>) =>
      dispatch({ type: 'editor', value }),
    setManualFile: (value: StateUpdater<VMProjectFilesState['manualFile']>) =>
      dispatch({ type: 'manualFile', value }),
    setSaving: (value: StateUpdater<VMProjectFilesState['saving']>) =>
      dispatch({ type: 'saving', value }),
    setReading: (value: StateUpdater<VMProjectFilesState['reading']>) =>
      dispatch({ type: 'reading', value }),
    setReadRequest: (value: StateUpdater<VMProjectFilesState['readRequest']>) =>
      dispatch({ type: 'readRequest', value }),
    setRefresh: (value: StateUpdater<VMProjectFilesState['refresh']>) =>
      dispatch({ type: 'refresh', value }),
    setError: (value: StateUpdater<VMProjectFilesState['error']>) =>
      dispatch({ type: 'error', value }),
    setFeedback: (value: StateUpdater<VMProjectFilesState['feedback']>) =>
      dispatch({ type: 'feedback', value }),
    setComposing: (value: StateUpdater<VMProjectFilesState['composing']>) =>
      dispatch({ type: 'composing', value }),
  };
}
