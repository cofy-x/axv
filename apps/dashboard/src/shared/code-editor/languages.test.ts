import { expect, test } from 'vitest';
import { languageFor } from './languages';

test('language detection uses the leaf name, even under dotted directories', () => {
  expect(languageFor('cmd/server/main.go')?.name).toBe('Go');
  expect(languageFor('config.v2/SETTINGS.JSON')?.name).toBe('JSON');
  expect(languageFor('build/Dockerfile.dev')?.name).toBe('Dockerfile');
  expect(languageFor('tools/Makefile')?.name).toBe('Shell');
  expect(languageFor('Dockerfile.dev/notes.txt')).toBeNull();
});
