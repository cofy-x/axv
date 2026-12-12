export interface VMProjectBinding {
  hostId: string;
  projectId: string;
  projectRevision: number;
  volumeId: string;
  volumeRevision: number;
  machineId: string;
  bootId: string;
  instanceId: string;
}

export function validBoundProjectRequest(
  { requestId, binding }: { requestId: unknown; binding: VMProjectBinding },
  hostId: string,
  projectId: string,
) {
  return (
    typeof requestId === 'string' &&
    requestId.length >= 8 &&
    requestId.length <= 128 &&
    !!binding &&
    binding.hostId === hostId &&
    binding.projectId === projectId &&
    (['volumeId', 'machineId', 'bootId', 'instanceId'] as const).every(
      (key) => typeof binding[key] === 'string' && binding[key].length > 0,
    ) &&
    Number.isSafeInteger(binding.projectRevision) &&
    binding.projectRevision >= 1 &&
    Number.isSafeInteger(binding.volumeRevision) &&
    binding.volumeRevision >= 1
  );
}

const identityFields = [
  'hostId',
  'projectId',
  'projectRevision',
  'volumeId',
  'volumeRevision',
  'machineId',
  'bootId',
  'instanceId',
] as const satisfies readonly (keyof VMProjectBinding)[];

export function projectBindingKey(binding: VMProjectBinding) {
  return JSON.stringify(identityFields.map((field) => binding[field]));
}

export function sameProjectBinding(a: VMProjectBinding, b: VMProjectBinding) {
  return identityFields.every((field) => a?.[field] === b?.[field]);
}
