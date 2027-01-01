import { describe, expect, it } from 'vitest';
import { resolveStickyListing } from './useStickyListing';

describe('resolveStickyListing', () => {
  it('retains cached entries while refreshing the same target key', () => {
    const initial = resolveStickyListing(null, 'proj:root:', ['README.md']);
    expect(initial.data).toEqual(['README.md']);

    const refreshing = resolveStickyListing(
      initial.cached,
      'proj:root:',
      undefined,
    );
    expect(refreshing.data).toEqual(['README.md']);
    expect(refreshing.cached).toBe(initial.cached);
  });

  it('clears previous entries when the target key changes before new data arrives', () => {
    const initial = resolveStickyListing(null, 'proj:root:', ['README.md']);
    const navigating = resolveStickyListing(
      initial.cached,
      'proj:src:',
      undefined,
    );
    expect(navigating.data).toBeUndefined();
    expect(navigating.cached).toBe(initial.cached);

    const loaded = resolveStickyListing(navigating.cached, 'proj:src:', [
      'index.ts',
    ]);
    expect(loaded.data).toEqual(['index.ts']);
    expect(loaded.cached).toEqual({
      targetKey: 'proj:src:',
      data: ['index.ts'],
    });
  });
});
