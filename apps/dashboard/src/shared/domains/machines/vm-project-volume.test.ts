import { describe, expect, it } from 'vitest';
import type { Machine, Volume } from './api';
import {
  canOpenVMProjectVolume,
  sameVMProjectVolume,
  vmProjectVolumeScope,
} from './vm-project-volume';

describe('vm-project-volume helpers', () => {
  it('extracts and compares VM project volume scopes', () => {
    const scope = vmProjectVolumeScope({
      hostId: 'h1',
      machineId: 'm1',
      vmProjectVolumeId: 'v1',
    });
    expect(scope).toEqual({ hostId: 'h1', machineId: 'm1', volumeId: 'v1' });
    expect(
      vmProjectVolumeScope({ hostId: 'h1', machineId: 'm1' }),
    ).toBeUndefined();
    expect(
      sameVMProjectVolume(scope!, {
        hostId: 'h1',
        machineId: 'm1',
        volumeId: 'v1',
      }),
    ).toBe(true);
    expect(
      sameVMProjectVolume(scope!, {
        hostId: 'h1',
        machineId: 'm2',
        volumeId: 'v1',
      }),
    ).toBe(false);
    expect(sameVMProjectVolume(scope!, undefined)).toBe(false);
  });

  it('allows opening retained ready volumes on ready running machines with project-files capability', () => {
    const machine = {
      id: 'm1',
      status: 'running',
      desired: 'running',
      ready: true,
      guestCapabilities: ['project-files'],
    } as Machine;
    const volume = {
      retain: true,
      status: 'ready',
      machineId: 'm1',
    } as Volume;

    expect(canOpenVMProjectVolume(machine, volume)).toBe(true);
    expect(canOpenVMProjectVolume(machine, { ...volume, retain: false })).toBe(
      false,
    );
    expect(
      canOpenVMProjectVolume({ ...machine, guestCapabilities: [] }, volume),
    ).toBe(false);
    expect(
      canOpenVMProjectVolume({ ...machine, desired: 'stopped' }, volume),
    ).toBe(false);
  });
});
