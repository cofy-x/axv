import { afterEach, describe, expect, it, vi } from 'vitest';
import { readVMFileDraft, writeVMFileDraft } from './vm-file-draft';

const key = 'project draft';
const binding = {
  hostId: 'host',
  projectId: 'project',
  projectRevision: 1,
  volumeId: 'volume',
  volumeRevision: 2,
  machineId: 'vm',
  bootId: 'boot',
  instanceId: 'guest',
};
const editor = {
  path: 'main.ts',
  text: 'edited\r\n',
  saved: 'original\r\n',
  sha256: 'original-sha256',
};

function tabStorage(raw?: string) {
  const records = new Map<string, string>();
  if (raw !== undefined) records.set(key, raw);
  vi.stubGlobal('sessionStorage', {
    getItem: (key: string) => records.get(key) ?? null,
    setItem: (key: string, value: string) => {
      records.set(key, value);
    },
    removeItem: (key: string) => {
      records.delete(key);
    },
  });
  return records;
}

afterEach(() => vi.unstubAllGlobals());

describe('VM file draft storage', () => {
  it('round-trips the original binding, text and acknowledged file version', () => {
    const records = tabStorage();
    expect(readVMFileDraft(key, 'host', 'project')).toBeNull();
    writeVMFileDraft(key, binding, editor);
    expect(records.get(key)).toBe(JSON.stringify({ binding, editor }));
    expect(readVMFileDraft(key, 'host', 'project')).toEqual({
      binding,
      editor,
    });
  });

  it('recovers stored string identifiers and safe integer revisions as recorded', () => {
    const draft = {
      binding: {
        ...binding,
        bootId: '',
        projectRevision: 0,
        volumeRevision: -1,
      },
      editor,
    };
    tabStorage(JSON.stringify(draft));
    expect(readVMFileDraft(key, 'host', 'project')).toEqual(draft);
  });

  it.each([
    ['empty record', ''],
    ['null record', 'null'],
    [
      'different host',
      JSON.stringify({ binding: { ...binding, hostId: 'other' }, editor }),
    ],
    [
      'different project',
      JSON.stringify({ binding: { ...binding, projectId: 'other' }, editor }),
    ],
    [
      'invalid revision',
      JSON.stringify({ binding: { ...binding, projectRevision: 0.5 }, editor }),
    ],
    [
      'missing hash',
      JSON.stringify({ binding, editor: { ...editor, sha256: undefined } }),
    ],
  ])('retains a rejected %s', (_name, raw) => {
    const records = tabStorage(raw);
    expect(() => readVMFileDraft(key, 'host', 'project')).toThrow(
      'The VM project recovery record is invalid.',
    );
    expect(records.get(key)).toBe(raw);
  });

  it('leaves malformed JSON and its parse error available to the caller', () => {
    const records = tabStorage('{');
    expect(() => readVMFileDraft(key, 'host', 'project')).toThrow(SyntaxError);
    expect(records.get(key)).toBe('{');
  });

  it.each([
    { reason: 'clean', binding, editor: { ...editor, text: editor.saved } },
    { reason: 'discarded', binding, editor: null },
    { reason: 'unbound', binding: null, editor },
  ])(
    'clears only the requested key for a $reason editor',
    ({ binding, editor }) => {
      const records = tabStorage('previous');
      records.set('other project', 'other draft');
      writeVMFileDraft(key, binding, editor);
      expect(records.has(key)).toBe(false);
      expect(records.get('other project')).toBe('other draft');
    },
  );

  it('propagates failures to read, write or discard the recovery copy', () => {
    const error = new Error('Storage unavailable');
    const fail = () => {
      throw error;
    };
    vi.stubGlobal('sessionStorage', {
      getItem: fail,
      setItem: fail,
      removeItem: fail,
    });
    expect(() => readVMFileDraft(key, 'host', 'project')).toThrow(error);
    expect(() => writeVMFileDraft(key, binding, editor)).toThrow(error);
    expect(() => writeVMFileDraft(key, binding, null)).toThrow(error);
  });
});
