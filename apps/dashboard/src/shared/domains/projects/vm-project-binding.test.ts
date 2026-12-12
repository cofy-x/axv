import { describe, expect, it } from 'vitest';
import {
  projectBindingKey,
  sameProjectBinding,
  validBoundProjectRequest,
} from './vm-project-binding';
import type { VMProjectBinding } from './vm-project-binding';

const binding: VMProjectBinding = {
  hostId: 'host-1',
  projectId: 'proj-1',
  projectRevision: 1,
  volumeId: 'vol-1',
  volumeRevision: 2,
  machineId: 'vm-1',
  bootId: 'boot-1',
  instanceId: 'inst-1',
};

describe('vm-project-binding', () => {
  it('validates bound project requests and rejects stale or malformed fields', () => {
    expect(
      validBoundProjectRequest(
        { requestId: 'req-12345678', binding },
        'host-1',
        'proj-1',
      ),
    ).toBe(true);
    expect(
      validBoundProjectRequest(
        { requestId: 'short', binding },
        'host-1',
        'proj-1',
      ),
    ).toBe(false);
    expect(
      validBoundProjectRequest(
        { requestId: 'req-12345678', binding: { ...binding, bootId: '' } },
        'host-1',
        'proj-1',
      ),
    ).toBe(false);
    expect(
      validBoundProjectRequest(
        {
          requestId: 'req-12345678',
          binding: { ...binding, projectRevision: 0 },
        },
        'host-1',
        'proj-1',
      ),
    ).toBe(false);
  });

  it.each(Object.keys(binding) as (keyof VMProjectBinding)[])(
    'distinguishes a change to %s in keys and receipt comparisons',
    (field) => {
      const value = binding[field];
      const changed = {
        ...binding,
        [field]: typeof value === 'number' ? value + 1 : value + ':changed',
      };
      expect(sameProjectBinding(binding, changed)).toBe(false);
      expect(projectBindingKey(binding)).not.toBe(projectBindingKey(changed));
    },
  );

  it('ignores property order and transport metadata when identifying a bound project', () => {
    const reordered = Object.fromEntries(
      Object.entries(binding).reverse(),
    ) as unknown as VMProjectBinding;
    const received = { ...reordered, diagnostic: 'unrelated' };
    expect(sameProjectBinding(binding, received)).toBe(true);
    expect(projectBindingKey(binding)).toBe(projectBindingKey(received));
  });
});
