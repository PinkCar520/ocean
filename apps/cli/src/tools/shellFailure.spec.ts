import { describe, expect, it } from 'vitest';
import { describeShellFailure } from '@ocean/local-tools/tools/core-tools.js';

describe('shell failure diagnostics', () => {
  it('preserves exit code and stderr without echoing the full command', () => {
    expect(describeShellFailure({ code: 2, message: 'Command failed: huge command', stderr: 'invalid option' }, false, 120000, 4)).toBe('Command exited with code 2\nstderr: invalid option');
  });
  it('distinguishes cancellation, signal, deadline and output limits', () => {
    expect(describeShellFailure({ code: 'ABORT_ERR' }, true, 100, 20)).toBe('Command cancelled');
    expect(describeShellFailure({ signal: 'SIGTERM', killed: true }, false, 100, 10)).toBe('Command terminated by SIGTERM');
    expect(describeShellFailure({ signal: 'SIGTERM', killed: true }, false, 100, 120)).toContain('100 ms deadline');
    expect(describeShellFailure({ code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' }, false, 100, 20)).toContain('buffer limit');
    expect(describeShellFailure({ code: 1, stderr: 'x'.repeat(5000) }, false, 100, 20).length).toBeLessThan(2100);
  });
});
