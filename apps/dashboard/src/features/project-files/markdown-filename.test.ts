import { describe, expect, it } from 'vitest';
import { isMarkdownFilename } from './markdown-filename';

describe('isMarkdownFilename', () => {
  it('recognizes Markdown extensions without treating other text as Markdown', () => {
    for (const name of ['Plan.md', 'README.MD', '说明.Markdown'])
      expect(isMarkdownFilename(name)).toBe(true);
    for (const name of ['Plan.txt', 'markdown', 'Plan.md.txt', 'md'])
      expect(isMarkdownFilename(name)).toBe(false);
  });
});
