#!/usr/bin/env node
// Validate eval seed file (real-failures-v*.json) in this directory.
// No third-party dependencies. Usage: node apps/cli/scripts/eval-seeds/validate.mjs
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SEED_FILE = 'real-failures-v0.json';
const REQUIRED_FIELDS = ['id', 'source', 'kind', 'input', 'expected', 'grading'];

const seedPath = join(dirname(fileURLToPath(import.meta.url)), SEED_FILE);
const errors = [];

let raw;
try {
  raw = readFileSync(seedPath, 'utf8');
} catch (err) {
  console.error(`FAIL: cannot read ${seedPath}: ${err.message}`);
  process.exit(1);
}

let data;
try {
  data = JSON.parse(raw);
} catch (err) {
  console.error(`FAIL: ${SEED_FILE} is not valid JSON: ${err.message}`);
  process.exit(1);
}

const isNonEmptyString = (v) => typeof v === 'string' && v.trim().length > 0;
// `grading` is a structured object in v0 ({ type, check }); a plain string is also accepted.
const isNonEmptyObject = (v) =>
  v !== null && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length > 0;

if (data === null || typeof data !== 'object' || Array.isArray(data)) {
  console.error('FAIL: top level must be a JSON object');
  process.exit(1);
}

// Header fields (version / created / note) are part of the documented seed structure.
if (typeof data.version !== 'number' || !Number.isFinite(data.version)) {
  errors.push('header: "version" must be a number');
}
if (!isNonEmptyString(data.created)) errors.push('header: "created" must be a non-empty string');
if (!isNonEmptyString(data.note)) errors.push('header: "note" must be a non-empty string');

if (!Array.isArray(data.cases)) {
  console.error('FAIL: "cases" must be an array');
  process.exit(1);
}
if (data.cases.length === 0) errors.push('cases: must not be empty');

const seenIds = new Map();
data.cases.forEach((entry, index) => {
  const where = `cases[${index}]`;
  if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
    errors.push(`${where}: must be an object`);
    return;
  }

  const label = isNonEmptyString(entry.id) ? `${where} (${entry.id})` : where;

  for (const field of REQUIRED_FIELDS) {
    if (!(field in entry)) {
      errors.push(`${label}: missing required field "${field}"`);
      continue;
    }
    const value = entry[field];
    const ok = field === 'grading' ? isNonEmptyString(value) || isNonEmptyObject(value) : isNonEmptyString(value);
    if (!ok) {
      const want = field === 'grading' ? 'a non-empty string or non-empty object' : 'a non-empty string';
      errors.push(`${label}: "${field}" must be ${want}`);
    }
  }

  if (isNonEmptyString(entry.id)) {
    if (!entry.id.startsWith('rf-')) errors.push(`${label}: "id" must start with "rf-"`);
    if (seenIds.has(entry.id)) {
      errors.push(`${label}: duplicate "id" (first seen at cases[${seenIds.get(entry.id)}])`);
    } else {
      seenIds.set(entry.id, index);
    }
  }
});

if (errors.length > 0) {
  console.error(`FAIL: ${SEED_FILE} — ${errors.length} problem(s) found:`);
  for (const err of errors) console.error(`  - ${err}`);
  process.exit(1);
}

console.log(`OK: ${SEED_FILE} — ${data.cases.length} case(s) valid`);
console.log('ids:');
for (const entry of data.cases) console.log(`  - ${entry.id}`);
process.exit(0);
