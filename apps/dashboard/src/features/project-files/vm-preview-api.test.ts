import { describe, expect, it } from 'vitest';
import { validPendingPreview } from './vm-preview-api';

const binding = {
  hostId: 'host',
  projectId: 'project',
  projectRevision: 1,
  volumeId: 'volume',
  volumeRevision: 2,
  machineId: 'machine',
  bootId: 'boot',
  instanceId: 'guest',
};
const registration = {
  requestId: 'original-request',
  binding,
  instanceId: 'preview-manager',
  port: 3000,
};

function valid(registration: unknown) {
  return validPendingPreview({ version: 1, registration }, 'host', 'project');
}

describe('pending VM preview registrations', () => {
  it('requires a complete binding for the original host and project', () => {
    expect(valid(registration)).toBe(true);
    for (const change of [
      { hostId: 'other-host' },
      { projectId: 'other-project' },
      { bootId: '' },
      { projectRevision: 0 },
      { volumeRevision: 1.5 },
    ])
      expect(
        valid({ ...registration, binding: { ...binding, ...change } }),
      ).toBe(false);
    expect(valid({ ...registration, binding: null })).toBe(false);
  });

  it('checks the stored request ID, manager instance and port', () => {
    for (const requestId of ['🙂'.repeat(4), 'a'.repeat(128)])
      expect(valid({ ...registration, requestId })).toBe(true);
    for (const port of [1024, 65535])
      expect(valid({ ...registration, port })).toBe(true);
    for (const change of [
      { requestId: 'a'.repeat(7) },
      { requestId: 'a'.repeat(129) },
      { instanceId: '' },
      { instanceId: 'a'.repeat(129) },
      { port: 1023 },
      { port: 65536 },
    ])
      expect(valid({ ...registration, ...change })).toBe(false);
  });
});
