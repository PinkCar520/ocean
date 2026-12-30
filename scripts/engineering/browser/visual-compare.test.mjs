import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import { compareDirectories, compareImages, decodePng } from './visual-compare.mjs';

// Minimal PNG encoder for fixtures: 8-bit, one filter type for all rows.
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buffer) {
  let c = 0xffffffff;
  for (const byte of buffer) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'ascii');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}
function encodePng({ width, height, colorType = 6, rows, palette = null, filter = 0 }) {
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colorType];
  const rowBytes = width * channels;
  const raw = Buffer.alloc(height * (rowBytes + 1));
  for (let y = 0; y < height; y += 1) {
    raw[y * (rowBytes + 1)] = filter;
    for (let x = 0; x < rowBytes; x += 1) {
      const value = rows[y][x];
      const left = x >= channels ? rows[y][x - channels] : 0;
      const up = y > 0 ? rows[y - 1][x] : 0;
      const upLeft = y > 0 && x >= channels ? rows[y - 1][x - channels] : 0;
      let predictor = 0;
      if (filter === 1) predictor = left;
      else if (filter === 2) predictor = up;
      else if (filter === 3) predictor = (left + up) >> 1;
      else if (filter === 4) {
        const p = left + up - upLeft;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - upLeft);
        predictor = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
      }
      raw[y * (rowBytes + 1) + 1 + x] = (value - predictor) & 0xff;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = colorType;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    ...(palette ? [chunk('PLTE', Buffer.from(palette))] : []),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
const solidRgba = (width, height, [r, g, b, a = 255]) => encodePng({
  width,
  height,
  rows: Array.from({ length: height }, () => Array.from({ length: width }, () => [r, g, b, a]).flat()),
});

test('decodes RGBA, RGB, palette and gray PNGs through every row filter', () => {
  for (const filter of [0, 1, 2, 3, 4]) {
    const rows = [
      [255, 0, 0, 255, 0, 255, 0, 128],
      [0, 0, 255, 255, 10, 20, 30, 40],
    ];
    const decoded = decodePng(encodePng({ width: 2, height: 2, rows, filter }));
    assert.deepEqual([...decoded.pixels], rows.flat(), `filter ${filter}`);
  }
  const rgb = decodePng(encodePng({ width: 1, height: 1, colorType: 2, rows: [[9, 8, 7]] }));
  assert.deepEqual([...rgb.pixels], [9, 8, 7, 255]);
  const palette = decodePng(encodePng({
    width: 2, height: 1, colorType: 3, rows: [[0, 1]], palette: [255, 0, 0, 0, 0, 255],
  }));
  assert.deepEqual([...palette.pixels], [255, 0, 0, 255, 0, 0, 255, 255]);
  const gray = decodePng(encodePng({ width: 1, height: 1, colorType: 0, rows: [[77]] }));
  assert.deepEqual([...gray.pixels], [77, 77, 77, 255]);
  assert.throws(() => decodePng(Buffer.from('not a png')), /not a PNG/);
});

test('a single changed pixel is measured, not rounded away', () => {
  const baseline = decodePng(solidRgba(10, 10, [255, 255, 255]));
  const candidateRows = Array.from({ length: 10 }, () => Array.from({ length: 10 }, () => [255, 255, 255, 255]).flat());
  candidateRows[0].splice(0, 4, 0, 255, 255, 255);
  const candidate = decodePng(encodePng({ width: 10, height: 10, rows: candidateRows }));
  const metrics = compareImages(baseline, candidate, { pixelThreshold: 8 });
  assert.equal(metrics.sizeMatch, true);
  assert.equal(metrics.diffPixels, 1);
  assert.equal(metrics.diffRatio, 0.01);
  assert.equal(metrics.maxDelta, 255);
  assert.ok(metrics.meanDelta > 0 && metrics.meanDelta < 1);
  const identical = compareImages(baseline, baseline, { pixelThreshold: 8 });
  assert.equal(identical.diffPixels, 0);
  assert.equal(identical.meanDelta, 0);
  const resized = compareImages(baseline, decodePng(solidRgba(8, 10, [255, 255, 255])), { pixelThreshold: 8 });
  assert.equal(resized.sizeMatch, false);
  assert.equal(resized.comparedPixels, 80);
});

test('directory comparison reports pass, deviation and missing target surfaces', (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'ocean-visual-compare-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const baselineDir = path.join(root, 'baseline');
  const candidateDir = path.join(root, 'candidate');
  mkdirSync(baselineDir);
  mkdirSync(candidateDir);
  writeFileSync(path.join(baselineDir, 'same.png'), solidRgba(4, 4, [20, 40, 60]));
  writeFileSync(path.join(candidateDir, 'same.png'), solidRgba(4, 4, [20, 40, 60]));
  writeFileSync(path.join(baselineDir, 'changed.png'), solidRgba(4, 4, [0, 0, 0]));
  writeFileSync(path.join(candidateDir, 'changed.png'), solidRgba(4, 4, [255, 255, 255]));
  writeFileSync(path.join(baselineDir, 'target.png'), solidRgba(4, 4, [1, 2, 3]));
  const manifest = {
    surfaces: [
      { id: 'same', name: 'Same', status: 'current' },
      { id: 'changed', name: 'Changed', status: 'current' },
      { id: 'target', name: 'Target', status: 'target-not-migrated' },
    ],
  };
  const report = compareDirectories({ baselineDir, candidateDir, manifest });
  assert.deepEqual(report.summary, { total: 3, pass: 1, deviation: 1, missing: 1 });
  assert.equal(report.surfaces[1].result, 'deviation');
  assert.ok(report.surfaces[1].deviations.includes('pixel-diff'));
  assert.deepEqual(report.surfaces[2].deviations, ['missing-candidate']);
  // Loosened thresholds turn the same pair into a pass: thresholds are real.
  const loosened = compareDirectories({
    baselineDir,
    candidateDir,
    manifest: { surfaces: [manifest.surfaces[1]] },
    thresholds: { pixelThreshold: 255, maxDiffRatio: 1, maxMeanDelta: 255 },
  });
  assert.equal(loosened.surfaces[0].result, 'pass');
});

test('CLI writes the JSON deviation report and exits non-zero on deviation', (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'ocean-visual-compare-cli-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const baselineDir = path.join(root, 'baseline');
  const candidateDir = path.join(root, 'candidate');
  mkdirSync(baselineDir);
  mkdirSync(candidateDir);
  writeFileSync(path.join(baselineDir, 'permission-picker.png'), solidRgba(6, 6, [255, 255, 255]));
  writeFileSync(path.join(candidateDir, 'permission-picker.png'), solidRgba(6, 6, [0, 0, 0]));
  const manifestPath = path.join(root, 'manifest.json');
  writeFileSync(manifestPath, JSON.stringify({
    surfaces: [{ id: 'permission-picker', name: '权限弹窗', status: 'current' }],
  }));
  const script = fileURLToPath(new URL('./visual-compare.mjs', import.meta.url));
  const outPath = path.join(root, 'report.json');
  const run = spawnSync(process.execPath, [
    script, '--baseline', baselineDir, '--candidate', candidateDir,
    '--manifest', manifestPath, '--out', outPath,
  ], { encoding: 'utf8' });
  assert.equal(run.status, 1, run.stdout + run.stderr);
  assert.match(run.stdout, /DEVIATION permission-picker/);
  const report = JSON.parse(readFileSync(outPath, 'utf8'));
  assert.equal(report.summary.deviation, 1);
  assert.equal(report.surfaces[0].metrics.diffRatio, 1);
  const noFail = spawnSync(process.execPath, [
    script, '--baseline', baselineDir, '--candidate', candidateDir,
    '--manifest', manifestPath, '--no-fail',
  ], { encoding: 'utf8' });
  assert.equal(noFail.status, 0);
});

test('surface manifest maps the migrated right-sidebar surfaces', () => {
  const manifest = JSON.parse(readFileSync(
    fileURLToPath(new URL('./visual-surfaces.json', import.meta.url)), 'utf8'));
  const byId = new Map(manifest.surfaces.map((surface) => [surface.id, surface]));
  // Right-sidebar migration batches 1-3: these surfaces are implemented,
  // so a missing candidate screenshot is a deviation, not a target.
  for (const id of [
    'activity-panel-popover', 'workspace-entry-list',
    'changes-tab', 'workspace-tabs', 'files-tab', 'terminal-tab',
    'side-chat-tab', 'browser-tab', 'ios-simulator-tab',
  ]) {
    assert.equal(byId.get(id)?.status, 'current', id);
    assert.equal(byId.get(id)?.file, `${id}.png`, id);
  }
  const files = manifest.surfaces.map((surface) => surface.file);
  assert.equal(new Set(files).size, files.length, 'surface files are unique');
});
