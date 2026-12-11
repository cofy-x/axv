import type {
  ComputeBinding,
  CreationDefaults,
  ImageInfo,
  Volume,
} from '../../../shared/domains/machines/api';

export interface CreateMachineFormState {
  name: string;
  binding?: ComputeBinding;
  imageId: string;
  kind: 'development' | 'task';
  cpus: string;
  memoryMiB: string;
  diskGiB: string;
  projectGiB: string;
  volumeId: string;
  retainVolume: boolean;
  ttl: string;
  startByDefault: boolean;
  afterCreate: 'inspector' | 'create' | 'clone';
  busy: boolean;
  error: string;
}

export type CreateMachineFormAction =
  | { type: 'initDefaults'; hostId: string; defaults: CreationDefaults }
  | { type: 'initImage'; imageId: string; minDiskGiB: number }
  | { type: 'setName'; name: string }
  | {
      type: 'setKind';
      kind: 'development' | 'task';
      taskRetainVolume: boolean;
    }
  | { type: 'setImage'; imageId: string; image?: ImageInfo }
  | {
      type: 'setField';
      field: 'cpus' | 'memoryMiB' | 'diskGiB' | 'projectGiB' | 'ttl';
      value: string;
    }
  | { type: 'setVolume'; volumeId: string; volume?: Volume }
  | { type: 'setRetainVolume'; retainVolume: boolean }
  | { type: 'setAfterCreate'; afterCreate: 'inspector' | 'create' | 'clone' }
  | { type: 'applyVolumeCurrent'; volume: Volume }
  | { type: 'submitStart' }
  | { type: 'submitError'; error: string }
  | { type: 'submitDone' };

export const initialCreateMachineFormState: CreateMachineFormState = {
  name: '',
  imageId: '',
  kind: 'development',
  cpus: '',
  memoryMiB: '',
  diskGiB: '',
  projectGiB: '',
  volumeId: '',
  retainVolume: true,
  ttl: '',
  startByDefault: true,
  afterCreate: 'inspector',
  busy: false,
  error: '',
};

export function createMachineFormReducer(
  state: CreateMachineFormState,
  action: CreateMachineFormAction,
): CreateMachineFormState {
  switch (action.type) {
    case 'initDefaults':
      return {
        ...state,
        binding: { hostId: action.hostId },
        name: action.defaults.spec.name,
        kind: action.defaults.spec.kind,
        cpus: String(action.defaults.spec.resources.cpus),
        memoryMiB: String(action.defaults.spec.resources.memoryMiB),
        diskGiB: String(action.defaults.spec.resources.diskGiB),
        projectGiB: String(action.defaults.spec.projectGiB),
        retainVolume: action.defaults.spec.retainVolume,
        ttl: String(action.defaults.taskTtlSeconds / 60),
        startByDefault: action.defaults.start,
      };
    case 'initImage':
      return {
        ...state,
        imageId: action.imageId,
        diskGiB: String(Math.max(Number(state.diskGiB), action.minDiskGiB)),
      };
    case 'setName':
      return { ...state, name: action.name };
    case 'setKind':
      return {
        ...state,
        kind: action.kind,
        retainVolume: action.kind === 'development' || action.taskRetainVolume,
        volumeId: '',
      };
    case 'setImage':
      return {
        ...state,
        imageId: action.imageId,
        volumeId: '',
        diskGiB: action.image
          ? String(
              Math.max(
                Number(state.diskGiB) || 0,
                action.image.minRootGiB || 2,
              ),
            )
          : state.diskGiB,
      };
    case 'setField':
      return { ...state, [action.field]: action.value };
    case 'setVolume':
      return {
        ...state,
        volumeId: action.volumeId,
        projectGiB: action.volume
          ? String(action.volume.sizeGiB)
          : state.projectGiB,
        retainVolume: action.volume ? action.volume.retain : state.retainVolume,
      };
    case 'setRetainVolume':
      return { ...state, retainVolume: action.retainVolume };
    case 'setAfterCreate':
      return { ...state, afterCreate: action.afterCreate };
    case 'applyVolumeCurrent':
      return {
        ...state,
        projectGiB: String(action.volume.sizeGiB),
        retainVolume: action.volume.retain,
      };
    case 'submitStart':
      return { ...state, busy: true, error: '' };
    case 'submitError':
      return { ...state, error: action.error };
    case 'submitDone':
      return { ...state, busy: false };
  }
}
