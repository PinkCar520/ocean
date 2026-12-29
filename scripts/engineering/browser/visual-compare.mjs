import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';

/**
 * Visual comparison between approved-preview screenshots (baseline) and
 * implementation screenshots (candidate), per surface in a manifest.
 *
 * Usage:
 *   node scripts/engineering/browser/visual-compare.mjs \
 *     --baseline <preview-screenshot-dir> \
 *     --candidate <implementation-screenshot-dir> \
 *     [--manifest scripts/engineering/browser/visual-surfaces.json] \
 *     [--out <deviation-report.json>] [--json] [--no-fail] \
 *     [--pixel-threshold 8] [--max-diff-ratio 0.01] [--max-mean-delta 1]
 *
 * Both directories hold one PNG per surface, named by the manifest
 * (`file`, or `baselineFile`/`candidateFile` overrides). The report lists
 * every surface as pass / deviation / missing with size, differing-pixel
 * ratio and mean per-channel delta. Target surfaces whose implementation
 * has not migrated yet appear as missing-candidate deviations.
 * Exit code is 1 when any surface deviates or is missing (unless
 * --no-fail), so the report can gate a delivery checklist.
 *
 * PNG decoding is pure Node (zlib inflate + unfiltering) so the tool
 * needs no new dependency and no browser launch. It supports the PNG
 * shapes screenshot tools emit: 8/16-bit gray, RGB, palette, gray+alpha
 * and RGBA, non-interlaced. Interlaced PNGs are rejected explicitly.
 */

const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

export function decodePng(buffer) {
  const signature = [137, 80, 78, 71, 13, 10, 26, 10];
  if (buffer.length < 8 || signature.some((byte, i) => buffer[i] !== byte)) {
    throw new Error('not a PNG file');
  }
  let offset = 8;
  let header = null;
  let palette = null;
  let transparency = null;
  const idat = [];
  while (offset + 8 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('ascii', offset + 4, offset + 8);
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    if (data.length < length) throw new Error(`truncated PNG chunk ${type}`);
    if (type === 'IHDR') {
      header = {
        width: data.readUInt32BE(0),
        height: data.readUInt32BE(4),
        bitDepth: data[8],
        colorType: data[9],
        interlace: data[12],
      };
    } else if (type === 'PLTE') {
      palette = data;
    } else if (type === 'tRNS') {
      transparency = data;
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
    offset += 12 + length;
  }
  if (!header) throw new Error('PNG has no IHDR chunk');
  const { width, height, bitDepth, colorType, interlace } = header;
  if (interlace !== 0) throw new Error('interlaced PNG is not supported; re-export without interlacing');
  if (!(colorType in CHANNELS)) throw new Error(`unsupported PNG color type ${colorType}`);
  if (bitDepth !== 8 && bitDepth !== 16) throw new Error(`unsupported PNG bit depth ${bitDepth}`);
  if (colorType === 3 && !palette) throw new Error('palette PNG has no PLTE chunk');

  const channels = CHANNELS[colorType];
  const bytesPerSample = bitDepth / 8;
  const rowBytes = width * channels * bytesPerSample;
  const raw = inflateSync(Buffer.concat(idat));
  if (raw.length < height * (rowBytes + 1)) throw new Error('PNG pixel data is truncated');

  // Undo per-row filters (None/Sub/Up/Average/Paeth).
  const unfiltered = Buffer.alloc(height * rowBytes);
  const bpp = Math.max(1, channels * bytesPerSample);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (rowBytes + 1)];
    const rowStart = y * (rowBytes + 1) + 1;
    const outStart = y * rowBytes;
    for (let x = 0; x < rowBytes; x += 1) {
      const value = raw[rowStart + x];
      const left = x >= bpp ? unfiltered[outStart + x - bpp] : 0;
      const up = y > 0 ? unfiltered[outStart - rowBytes + x] : 0;
      const upLeft = y > 0 && x >= bpp ? unfiltered[outStart - rowBytes + x - bpp] : 0;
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
      } else if (filter !== 0) {
        throw new Error(`unsupported PNG row filter ${filter}`);
      }
      unfiltered[outStart + x] = (value + predictor) & 0xff;
    }
  }

  // Expand to RGBA bytes; 16-bit samples keep their high byte.
  const pixels = new Uint8Array(width * height * 4);
  const sample = (index) => unfiltered[index * bytesPerSample];
  for (let i = 0; i < width * height; i += 1) {
    const out = i * 4;
    if (colorType === 6) {
      pixels.set([sample(i * 4), sample(i * 4 + 1), sample(i * 4 + 2), sample(i * 4 + 3)], out);
    } else if (colorType === 2) {
      pixels.set([sample(i * 3), sample(i * 3 + 1), sample(i * 3 + 2), 255], out);
    } else if (colorType === 4) {
      const gray = sample(i * 2);
      pixels.set([gray, gray, gray, sample(i * 2 + 1)], out);
    } else if (colorType === 0) {
      const gray = sample(i);
      pixels.set([gray, gray, gray, 255], out);
    } else {
      const index = sample(i);
      pixels.set([
        palette[index * 3] ?? 0,
        palette[index * 3 + 1] ?? 0,
        palette[index * 3 + 2] ?? 0,
        transparency?.[index] ?? 255,
      ], out);
    }
  }
  return { width, height, pixels };
}

export function compareImages(baseline, candidate, { pixelThreshold = 8 } = {}) {
  const width = Math.min(baseline.width, candidate.width);
  const height = Math.min(baseline.height, candidate.height);
  let diffPixels = 0;
  let deltaSum = 0;
  let maxDelta = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const a = (y * baseline.width + x) * 4;
      const b = (y * candidate.width + x) * 4;
      let differs = false;
      for (let channel = 0; channel < 4; channel += 1) {
        const delta = Math.abs(baseline.pixels[a + channel] - candidate.pixels[b + channel]);
        deltaSum += delta;
        if (delta > maxDelta) maxDelta = delta;
        if (delta > pixelThreshold) differs = true;
      }
      if (differs) diffPixels += 1;
    }
  }
  const comparedPixels = width * height;
  return {
    baselineSize: { width: baseline.width, height: baseline.height },
    candidateSize: { width: candidate.width, height: candidate.height },
    sizeMatch: baseline.width === candidate.width && baseline.height === candidate.height,
    comparedPixels,
    diffPixels,
    diffRatio: comparedPixels === 0 ? 0 : diffPixels / comparedPixels,
    meanDelta: comparedPixels === 0 ? 0 : deltaSum / (comparedPixels * 4),
    maxDelta,
  };
}

export const DEFAULT_THRESHOLDS = { pixelThreshold: 8, maxDiffRatio: 0.01, maxMeanDelta: 1 };

export function compareDirectories({ baselineDir, candidateDir, manifest, thresholds = DEFAULT_THRESHOLDS }) {
  if (!manifest || !Array.isArray(manifest.surfaces)) {
    throw new Error('manifest must be an object with a surfaces array');
  }
  const surfaces = manifest.surfaces.map((surface) => {
    const file = surface.file ?? `${surface.id}.png`;
    const baselineFile = surface.baselineFile ?? file;
    const candidateFile = surface.candidateFile ?? file;
    const entry = {
      id: surface.id,
      name: surface.name ?? surface.id,
      status: surface.status ?? 'current',
      spec: surface.spec ?? null,
      baselineFile,
      candidateFile,
      result: 'pass',
      deviations: [],
      metrics: null,
    };
    const baselinePath = path.join(baselineDir, baselineFile);
    const candidatePath = path.join(candidateDir, candidateFile);
    const hasBaseline = existsSync(baselinePath);
    const hasCandidate = existsSync(candidatePath);
    if (!hasBaseline) entry.deviations.push('missing-baseline');
    if (!hasCandidate) entry.deviations.push('missing-candidate');
    if (!hasBaseline || !hasCandidate) {
      entry.result = 'missing';
      return entry;
    }
    try {
      const metrics = compareImages(
        decodePng(readFileSync(baselinePath)),
        decodePng(readFileSync(candidatePath)),
        thresholds,
      );
      entry.metrics = metrics;
      if (!metrics.sizeMatch) entry.deviations.push('size-mismatch');
      if (metrics.diffRatio > thresholds.maxDiffRatio) entry.deviations.push('pixel-diff');
      if (metrics.meanDelta > thresholds.maxMeanDelta) entry.deviations.push('mean-delta');
    } catch (error) {
      entry.deviations.push('decode-error');
      entry.error = error instanceof Error ? error.message : String(error);
    }
    entry.result = entry.deviations.length === 0 ? 'pass' : 'deviation';
    return entry;
  });
  const summary = {
    total: surfaces.length,
    pass: surfaces.filter((s) => s.result === 'pass').length,
    deviation: surfaces.filter((s) => s.result === 'deviation').length,
    missing: surfaces.filter((s) => s.result === 'missing').length,
  };
  return { thresholds, summary, surfaces };
}

export function formatSummary(report) {
  const lines = report.surfaces.map((surface) => {
    const label = `${surface.id} (${surface.name})`;
    if (surface.result === 'missing') {
      const note = surface.status === 'target-not-migrated' && surface.deviations.includes('missing-candidate')
        ? ' [target surface, implementation not migrated]'
        : '';
      return `MISSING   ${label}: ${surface.deviations.join(', ')}${note}`;
    }
    const m = surface.metrics;
    const size = m.sizeMatch
      ? `${m.baselineSize.width}x${m.baselineSize.height}`
      : `baseline ${m.baselineSize.width}x${m.baselineSize.height} vs candidate ${m.candidateSize.width}x${m.candidateSize.height}`;
    const stats = `${size}, diff ${(m.diffRatio * 100).toFixed(2)}% (${m.diffPixels}/${m.comparedPixels}px), mean delta ${m.meanDelta.toFixed(2)}, max delta ${m.maxDelta}`;
    return surface.result === 'pass'
      ? `PASS      ${label}: ${stats}`
      : `DEVIATION ${label}: ${surface.deviations.join(', ')}; ${stats}${surface.error ? `; ${surface.error}` : ''}`;
  });
  const { total, pass, deviation, missing } = report.summary;
  lines.push(`Summary: ${pass}/${total} pass, ${deviation} deviation, ${missing} missing`);
  return lines.join('\n');
}

export function parseArgs(argv) {
  const options = { thresholds: { ...DEFAULT_THRESHOLDS }, json: false, noFail: false };
  const valueFlags = {
    '--baseline': 'baselineDir',
    '--candidate': 'candidateDir',
    '--manifest': 'manifestPath',
    '--out': 'outPath',
  };
  const thresholdFlags = {
    '--pixel-threshold': 'pixelThreshold',
    '--max-diff-ratio': 'maxDiffRatio',
    '--max-mean-delta': 'maxMeanDelta',
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') options.json = true;
    else if (arg === '--no-fail') options.noFail = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg in valueFlags) {
      if (i + 1 >= argv.length) throw new Error(`${arg} requires a value`);
      options[valueFlags[arg]] = argv[++i];
    } else if (arg in thresholdFlags) {
      const value = Number(argv[++i]);
      if (!Number.isFinite(value) || value < 0) throw new Error(`${arg} requires a non-negative number`);
      options.thresholds[thresholdFlags[arg]] = value;
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  return options;
}

const HELP = `Usage: node scripts/engineering/browser/visual-compare.mjs --baseline <dir> --candidate <dir> [options]

Compares approved-preview screenshots (baseline) with implementation
screenshots (candidate), one PNG per surface in the manifest.

Options:
  --manifest <path>        Surface manifest (default: visual-surfaces.json beside this script)
  --out <path>             Also write the JSON deviation report to this path
  --json                   Print the JSON report instead of the human summary
  --no-fail                Exit 0 even when deviations or missing surfaces exist
  --pixel-threshold <n>    Per-channel delta above which a pixel counts as differing (default 8)
  --max-diff-ratio <n>     Maximum differing-pixel ratio to pass (default 0.01)
  --max-mean-delta <n>     Maximum mean per-channel delta to pass (default 1)`;

function main(argv) {
  const options = parseArgs(argv);
  if (options.help) {
    console.log(HELP);
    return 0;
  }
  if (!options.baselineDir || !options.candidateDir) {
    console.error(HELP);
    return 2;
  }
  const manifestPath = options.manifestPath
    ?? fileURLToPath(new URL('./visual-surfaces.json', import.meta.url));
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const report = {
    baselineDir: options.baselineDir,
    candidateDir: options.candidateDir,
    manifest: manifestPath,
    ...compareDirectories({ ...options, manifest }),
  };
  if (options.outPath) {
    mkdirSync(path.dirname(path.resolve(options.outPath)), { recursive: true });
    writeFileSync(options.outPath, `${JSON.stringify(report, null, 2)}\n`);
  }
  console.log(options.json ? JSON.stringify(report, null, 2) : formatSummary(report));
  const failed = report.summary.deviation + report.summary.missing > 0;
  return failed && !options.noFail ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 2;
  }
}
