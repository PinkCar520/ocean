import { test } from 'vitest';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { offPeakStatus, runCiGate } from './offPeakGuard.mjs';

// Beijing is UTC+8: 2026-12-21 is a Monday, 2026-12-19 a Saturday.
const PEAK = new Date('2026-12-21T02:00:00Z'); // Mon 10:00 Beijing
const LUNCH = new Date('2026-12-21T04:30:00Z'); // Mon 12:30 Beijing
const WEEKEND = new Date('2026-12-19T02:00:00Z'); // Sat 10:00 Beijing

test('offPeakStatus flags weekday peak and passes lunch/weekend', async () => {
  const peak = await offPeakStatus(PEAK);
  assert.equal(peak.peak, true);
  assert.equal(peak.nextOffPeakStart.toISOString(), '2026-12-21T04:00:00.000Z');
  assert.equal((await offPeakStatus(LUNCH)).peak, false);
  assert.equal((await offPeakStatus(WEEKEND)).peak, false);
});

test('CI gate skips neutrally at peak and writes peak=true', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'offpeak-gate-'));
  try {
    const output = join(dir, 'github-output');
    const lines = [];
    const peak = await runCiGate({ now: PEAK, outputPath: output, log: line => lines.push(line) });
    assert.equal(peak, true);
    assert.equal(await readFile(output, 'utf8'), 'peak=true\n');
    assert.match(lines.join('\n'), /skipped: peak pricing window/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('CI gate passes off-peak and writes peak=false', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'offpeak-gate-'));
  try {
    const output = join(dir, 'github-output');
    const peak = await runCiGate({ now: WEEKEND, outputPath: output, log: () => {} });
    assert.equal(peak, false);
    assert.equal(await readFile(output, 'utf8'), 'peak=false\n');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
