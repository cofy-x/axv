import { describe, expect, it } from 'vitest';
import type { ReviewConfig } from '../api';
import {
  configDraft,
  configFromDraft,
  emptyPolicyDraft,
  hasPolicy,
  invalidSettings,
  isWatchedRepositoryName,
  testProfileConfig,
  testProfileDraft,
  type SettingsDraft,
} from './review-settings';

function makeDraft(overrides: Partial<SettingsDraft> = {}): SettingsDraft {
  return {
    watchOnly: false,
    repositories: ['Octo/Work'],
    policies: {},
    vmTargets: {},
    intervalMinutes: '15',
    dailyLimit: '25',
    enabled: true,
    revision: 3,
    ...overrides,
  };
}

describe('isWatchedRepositoryName', () => {
  it('accepts valid owner/repository selectors', () => {
    expect(isWatchedRepositoryName('octo/work')).toBe(true);
    expect(isWatchedRepositoryName('Cofy-X/axv.v2_test-1')).toBe(true);
  });

  it('rejects malformed, dot-segment, or oversized names', () => {
    expect(isWatchedRepositoryName('octo')).toBe(false);
    expect(isWatchedRepositoryName('-octo/work')).toBe(false);
    expect(isWatchedRepositoryName('octo/.')).toBe(false);
    expect(isWatchedRepositoryName('octo/..')).toBe(false);
    expect(isWatchedRepositoryName('octo/work/extra')).toBe(false);
    expect(isWatchedRepositoryName(`${'a'.repeat(40)}/work`)).toBe(false);
    expect(isWatchedRepositoryName(`octo/${'r'.repeat(101)}`)).toBe(false);
  });
});

describe('testProfileDraft and testProfileConfig', () => {
  it('round-trips lines while trimming metadata and omitting empty appliesTo', () => {
    const draft = testProfileDraft({
      id: 'p1',
      name: '  Unit suite  ',
      entryPath: '  package.json  ',
      appliesTo: ['  apps/dashboard  ', '', 'packages/nextstep/'],
      command: ['pnpm', 'test'],
    });
    expect(draft).toEqual({
      id: 'p1',
      name: '  Unit suite  ',
      entryPath: '  package.json  ',
      appliesTo: '  apps/dashboard  \n\npackages/nextstep/',
      command: 'pnpm\ntest',
    });

    expect(testProfileConfig(draft)).toEqual({
      id: 'p1',
      name: 'Unit suite',
      entryPath: 'package.json',
      appliesTo: ['apps/dashboard', 'packages/nextstep/'],
      command: ['pnpm', 'test'],
    });

    expect(
      testProfileConfig({
        id: 'p2',
        name: 'Quick',
        entryPath: 'go.mod',
        appliesTo: '  \n  ',
        command: '\ngo\ntest\n',
      }),
    ).toEqual({
      id: 'p2',
      name: 'Quick',
      entryPath: 'go.mod',
      command: ['go', 'test'],
    });
  });
});

describe('configDraft and configFromDraft', () => {
  it('maps lowercase policy/vm target keys and strips empty policies on save', () => {
    const config: ReviewConfig = {
      enabled: true,
      watchOnly: true,
      revision: 7,
      repositories: ['Octo/Work', 'Octo/Idle'],
      publishRepositories: ['ignored/repo'],
      repositoryPolicies: {
        'OCTO/WORK': {
          rules: 'Check boundaries',
          testCommand: ['pnpm', 'check'],
          testProfiles: [
            {
              id: 'p1',
              name: 'Check',
              entryPath: 'package.json',
              appliesTo: ['apps/dashboard/'],
              command: ['pnpm', 'check'],
            },
          ],
          comparisonRuntimes: [
            {
              id: 'r1',
              name: ' Node ',
              command: ['node', '', '-e'],
            },
          ],
          autoCandidateValidation: true,
        },
        'OCTO/IDLE': {
          rules: '',
          testCommand: [],
        },
      },
      repositoryVmTargets: {
        'OCTO/WORK': {
          name: 'dev-vm',
          hostId: 'h1',
          machineId: 'm1',
          projectId: 'proj1',
        },
      },
      intervalMinutes: 10,
      dailyLimit: 50,
    };

    const draft = configDraft(config);
    expect(draft.policies['octo/work']?.rules).toBe('Check boundaries');
    expect(hasPolicy(draft.policies['octo/idle']!)).toBe(false);

    const serialized = configFromDraft(draft);
    expect(serialized).toEqual({
      enabled: true,
      watchOnly: true,
      revision: 7,
      repositories: ['Octo/Work', 'Octo/Idle'],
      publishRepositories: [],
      repositoryPolicies: {
        'Octo/Work': {
          rules: 'Check boundaries',
          testCommand: ['pnpm', 'check'],
          testProfiles: [
            {
              id: 'p1',
              name: 'Check',
              entryPath: 'package.json',
              appliesTo: ['apps/dashboard/'],
              command: ['pnpm', 'check'],
            },
          ],
          comparisonRuntimes: [
            {
              id: 'r1',
              name: 'Node',
              command: ['node', '-e'],
            },
          ],
          autoCandidateValidation: true,
        },
      },
      repositoryVmTargets: {
        'Octo/Work': {
          name: 'dev-vm',
          hostId: 'h1',
          machineId: 'm1',
          projectId: 'proj1',
        },
      },
      intervalMinutes: 10,
      dailyLimit: 50,
    });
  });

  it('omits optional top-level fields when watchOnly and vmTargets are empty', () => {
    const serialized = configFromDraft(makeDraft());
    expect(serialized).toEqual({
      enabled: true,
      revision: 3,
      repositories: ['Octo/Work'],
      publishRepositories: [],
      repositoryPolicies: {},
      intervalMinutes: 15,
      dailyLimit: 25,
    });
    expect('watchOnly' in serialized).toBe(false);
    expect('repositoryVmTargets' in serialized).toBe(false);
  });
});

describe('invalidSettings', () => {
  it('validates scan interval and daily review limit integers within bounds', () => {
    expect(invalidSettings(makeDraft())).toBeUndefined();
    expect(invalidSettings(makeDraft({ intervalMinutes: '0' }))).toEqual({
      kind: 'schedule',
      issue: {
        field: 'intervalMinutes',
        message: 'Enter a scan interval in minutes from 1 to 1,440.',
      },
    });
    expect(invalidSettings(makeDraft({ intervalMinutes: '1440.5' }))).toEqual({
      kind: 'schedule',
      issue: {
        field: 'intervalMinutes',
        message: 'Enter a scan interval in minutes from 1 to 1,440.',
      },
    });
    expect(invalidSettings(makeDraft({ dailyLimit: '1001' }))).toEqual({
      kind: 'schedule',
      issue: {
        field: 'dailyLimit',
        message: 'Enter a daily Codex review limit from 1 to 1,000.',
      },
    });
  });

  it('validates repository rules, commands, test profiles, and comparison runtimes', () => {
    expect(
      invalidSettings(
        makeDraft({
          policies: {
            'octo/work': {
              ...emptyPolicyDraft,
              rules: 'Line 1\n\tLine 2',
            },
          },
        }),
      ),
    ).toBeUndefined();

    expect(
      invalidSettings(
        makeDraft({
          policies: {
            'octo/work': {
              ...emptyPolicyDraft,
              rules: 'bad\u0007bell',
            },
          },
        }),
      ),
    ).toEqual({
      kind: 'repository',
      repository: 'Octo/Work',
      issue: {
        kind: 'rules',
        message: 'Use up to 4,096 UTF-8 bytes of plain text for review rules.',
      },
    });

    expect(
      invalidSettings(
        makeDraft({
          policies: {
            'octo/work': {
              ...emptyPolicyDraft,
              command: Array.from({ length: 33 }, (_, i) => `arg${i}`).join(
                '\n',
              ),
            },
          },
        }),
      ),
    ).toEqual({
      kind: 'repository',
      repository: 'Octo/Work',
      issue: {
        kind: 'quick-test',
        field: 'command',
        message:
          'Use up to 32 nonblank arguments, one per line, with at most 512 UTF-8 bytes per argument.',
      },
    });

    expect(
      invalidSettings(
        makeDraft({
          policies: {
            'octo/work': {
              ...emptyPolicyDraft,
              profiles: [
                {
                  id: 'p1',
                  name: 'Tests',
                  entryPath: '../secret',
                  appliesTo: '',
                  command: 'pnpm test',
                },
              ],
            },
          },
        }),
      ),
    ).toEqual({
      kind: 'repository',
      repository: 'Octo/Work',
      issue: {
        kind: 'quick-test',
        profileId: 'p1',
        field: 'entryPath',
        message: 'Enter a file path relative to this repository.',
      },
    });

    expect(
      invalidSettings(
        makeDraft({
          policies: {
            'octo/work': {
              ...emptyPolicyDraft,
              profiles: [
                {
                  id: 'p1',
                  name: 'Tests',
                  entryPath: 'apps/dashboard/package.json',
                  appliesTo: '.git/config',
                  command: 'pnpm\ntest',
                },
              ],
            },
          },
        }),
      )?.issue,
    ).toEqual({
      kind: 'quick-test',
      profileId: 'p1',
      field: 'appliesTo',
      message: 'Enter up to 16 repository-relative file or directory paths.',
    });

    expect(
      invalidSettings(
        makeDraft({
          policies: {
            'octo/work': {
              ...emptyPolicyDraft,
              runtimes: [
                {
                  id: 'r1',
                  name: 'Custom Runtime',
                  command: [''],
                },
              ],
            },
          },
        }),
      ),
    ).toEqual({
      kind: 'repository',
      repository: 'Octo/Work',
      issue: {
        kind: 'runtime',
        runtimeId: 'r1',
        field: 'command',
        message:
          'Enter a launcher. Use up to 32 nonblank arguments, one per line, with at most 512 UTF-8 bytes per argument.',
      },
    });
  });
});
