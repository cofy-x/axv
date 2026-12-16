import { describe, expect, it } from 'vitest';
import { assessAudit } from './audit-js.mjs';

const sampleAdvisory = {
  github_advisory_id: 'GHSA-aaaa-bbbb-cccc',
  module_name: 'example-package',
  severity: 'low',
};

function report(advisories, result = {}) {
  const vulnerabilities = {
    info: 0,
    low: 0,
    moderate: 0,
    high: 0,
    critical: 0,
  };
  for (const entry of advisories) vulnerabilities[entry.severity]++;
  const blockingCount = advisories.filter(
    (entry) => entry.severity !== 'info',
  ).length;
  return {
    stdout: JSON.stringify({
      advisories: Object.fromEntries(advisories.map((entry, i) => [i, entry])),
      metadata: { vulnerabilities },
    }),
    stderr: '',
    code: blockingCount ? 1 : 0,
    ...result,
  };
}

describe('JavaScript dependency audit', () => {
  it('accepts a complete clean report', async () => {
    await expect(assessAudit(report([]))).resolves.toBeUndefined();
  });

  it('ignores info-only advisories when pnpm audit exits cleanly', async () => {
    await expect(
      assessAudit(report([{ ...sampleAdvisory, severity: 'info' }])),
    ).resolves.toBeUndefined();
  });

  it.each(['low', 'moderate', 'high', 'critical'])(
    'rejects unresolved %s advisories',
    async (severity) => {
      await expect(
        assessAudit(report([{ ...sampleAdvisory, severity }])),
      ).rejects.toThrow('Unresolved');
    },
  );

  it.each([
    [
      'registry failure',
      report([sampleAdvisory], { stderr: 'Registry unavailable' }),
    ],
    ['unexpected exit', report([sampleAdvisory], { code: 2 })],
    ['unexplained failure', report([], { code: 1 })],
    ['incomplete report', report([], { stdout: '{}' })],
    ['invalid JSON', report([], { stdout: 'Scan interrupted' })],
  ])('rejects %s', async (_label, result) => {
    await expect(assessAudit(result)).rejects.toThrow();
  });
});
