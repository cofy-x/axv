import { describe, expect, it } from 'vitest';
import { formatDate, formatDateTime } from './date';

describe('date formatting', () => {
  it('formats timestamps consistently in en-US regardless of system locale', () => {
    const sample = '2026-12-27T12:32:00.000Z';
    const dt = formatDateTime(sample, {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: 'UTC',
    });
    expect(dt).toContain('Dec 27, 2026');
    expect(dt).not.toMatch(/[年月日]/);

    const d = formatDate(sample, {
      month: 'short',
      day: 'numeric',
      timeZone: 'UTC',
    });
    expect(d).toBe('Dec 27');
  });
});
