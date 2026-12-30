import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { createNode, manualDefinition } from './model';
import { Versions } from './Versions';
import type { Version } from './types';

describe('Versions diff', () => {
  it('marks nodes that are both moved and edited and opens them by default', () => {
    const a = manualDefinition('Goal');
    const first = createNode('work', 0, []);
    const second = createNode('verify', 1, [first]);
    const v1: Version = {
      version: 1,
      reason: 'Initial',
      createdAt: '2026-12-29T00:00:00Z',
      definition: { ...a, nodes: [first, second] },
    };
    const v2: Version = {
      version: 2,
      reason: 'Reordered and updated',
      createdAt: '2026-12-29T00:01:00Z',
      definition: {
        ...a,
        nodes: [{ ...second, prompt: 'Updated verification prompt.' }, first],
      },
    };
    const html = renderToStaticMarkup(
      createElement(Versions, { versions: [v2, v1] }),
    );
    expect(html).toContain('Verify outputs');
    expect(html).toContain('data-kind="changed">Moved from 2 to 1 · Edited');
    expect(html).toContain('Produce work');
    expect(html).toContain('data-kind="moved">Moved from 1 to 2');
    expect(html).not.toContain('Moved from 1 to 2 · Edited');
    expect(html).toMatch(
      /<details class="wf-section" open=""><summary class="ns-disclosure"><strong class="wf-grow">Verify outputs<\/strong><span class="wf-diff-badge" data-kind="changed">Moved from 2 to 1 · Edited<\/span><\/summary>/,
    );
  });

  it('hides comparison selects when only a single version exists', () => {
    const v1: Version = {
      version: 1,
      reason: 'Initial',
      createdAt: '2026-12-29T00:00:00Z',
      definition: manualDefinition('Goal'),
    };
    const html = renderToStaticMarkup(
      createElement(Versions, { versions: [v1] }),
    );
    expect(html).not.toContain('Earlier version');
    expect(html).not.toContain('Compare with');
    expect(html).toContain('Only v1 exists so far.');
  });
});
