import { describe, expect, test } from 'vitest';
import type {
  CreationDefaults,
  ImageInfo,
  Volume,
} from '../../../shared/domains/machines/api';
import {
  createMachineFormReducer,
  initialCreateMachineFormState,
} from './create-machine-state';

const defaults: CreationDefaults = {
  spec: {
    name: 'dev-vm',
    imageId: 'img-1',
    provider: 'lima',
    kind: 'development',
    resources: { cpus: 2, memoryMiB: 2048, diskGiB: 10 },
    projectGiB: 8,
    retainVolume: true,
  },
  start: true,
  taskTtlSeconds: 3600,
  taskRetainVolume: false,
};

describe('createMachineFormReducer', () => {
  test('initializes defaults, switches kind, updates image disk floor, and syncs volumes', () => {
    let state = createMachineFormReducer(initialCreateMachineFormState, {
      type: 'initDefaults',
      hostId: 'host-1',
      defaults,
    });
    state = createMachineFormReducer(state, {
      type: 'initImage',
      imageId: 'img-1',
      minDiskGiB: 12,
    });
    expect(state.binding).toEqual({ hostId: 'host-1' });
    expect(state.diskGiB).toBe('12');
    expect(state.ttl).toBe('60');

    const vol = {
      id: 'vol-1',
      name: 'workspace',
      sizeGiB: 20,
      retain: true,
    } as Volume;
    state = createMachineFormReducer(state, {
      type: 'setVolume',
      volumeId: 'vol-1',
      volume: vol,
    });
    expect(state.projectGiB).toBe('20');

    state = createMachineFormReducer(state, {
      type: 'setKind',
      kind: 'task',
      taskRetainVolume: false,
    });
    expect(state.kind).toBe('task');
    expect(state.retainVolume).toBe(false);
    expect(state.volumeId).toBe('');

    state = createMachineFormReducer(state, {
      type: 'setImage',
      imageId: 'img-big',
      image: { id: 'img-big', minRootGiB: 32 } as ImageInfo,
    });
    expect(state.diskGiB).toBe('32');

    state = createMachineFormReducer(state, { type: 'submitStart' });
    expect(state.busy).toBe(true);
    state = createMachineFormReducer(state, {
      type: 'submitError',
      error: 'failed',
    });
    state = createMachineFormReducer(state, { type: 'submitDone' });
    expect(state.busy).toBe(false);
    expect(state.error).toBe('failed');
  });
});
