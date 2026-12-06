import type { VMProjectBinding } from '../../../shared/domains/projects/vm-project-binding';

export interface VMFileEditorState {
  path: string;
  text: string;
  saved: string;
  sha256: string;
}

export interface VMFileDraft {
  binding: VMProjectBinding;
  editor: VMFileEditorState;
}

function isVMFileDraft(
  value: unknown,
  hostId: string,
  projectId: string,
): value is VMFileDraft {
  if (!value || typeof value !== 'object') return false;
  const { binding, editor } = value as Partial<VMFileDraft>;
  return (
    !!binding &&
    binding.hostId === hostId &&
    binding.projectId === projectId &&
    typeof binding.volumeId === 'string' &&
    typeof binding.machineId === 'string' &&
    typeof binding.bootId === 'string' &&
    typeof binding.instanceId === 'string' &&
    Number.isSafeInteger(binding.projectRevision) &&
    Number.isSafeInteger(binding.volumeRevision) &&
    !!editor &&
    typeof editor.path === 'string' &&
    typeof editor.text === 'string' &&
    typeof editor.saved === 'string' &&
    typeof editor.sha256 === 'string'
  );
}

export function readVMFileDraft(
  key: string,
  hostId: string,
  projectId: string,
): VMFileDraft | null {
  const raw = sessionStorage.getItem(key);
  if (raw === null) return null;
  const draft: unknown = raw ? JSON.parse(raw) : null;
  if (!isVMFileDraft(draft, hostId, projectId))
    throw new Error(
      'The VM project recovery record is invalid. Keep this tab open and copy your draft before clearing browser data.',
    );
  return draft;
}

export function writeVMFileDraft(
  key: string,
  binding: VMProjectBinding | null,
  editor: VMFileEditorState | null,
) {
  if (binding && editor && editor.text !== editor.saved)
    sessionStorage.setItem(key, JSON.stringify({ binding, editor }));
  else sessionStorage.removeItem(key);
}
