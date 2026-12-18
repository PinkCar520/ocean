import { describe, expect, it, vi } from 'vitest';
import { memoryAge, memoryAgeDays, memoryFreshnessText, memoryFreshnessNote } from '@ocean/local-tools/memdir/memoryAge.js';
describe('reference memory freshness', () => {
  it('uses elapsed days, clamps future timestamps and warns only after yesterday', () => {
    vi.useFakeTimers();
    try {
      const now = new Date('2026-12-12T00:00:00Z');
      vi.setSystemTime(now);
      const day = 86_400_000;
      expect(memoryAgeDays(+now + day)).toBe(0);
      expect(memoryAge(+now - day)).toBe('yesterday');
      expect(memoryFreshnessNote(+now - day)).toBe('');
      expect(memoryFreshnessText(+now - 2 * day)).toContain('2 days old');
      expect(memoryFreshnessNote(+now - 2 * day)).toContain('<system-reminder>');
    } finally { vi.useRealTimers(); }
  });
});
