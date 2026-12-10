// One-time offline release upgrade. The production Checkpoints runtime never
// consults these former layouts. Stop all Ocean processes before running.
import { createHash, randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { lstat, realpath, mkdir, readdir, readFile, writeFile, link, unlink } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const hash = value => createHash('sha256').update(value).digest('hex');
const scopePattern = /^[a-f0-9]{64}$/;
const recordPattern = /^[a-f0-9-]{36}\.json$/;
const missing = error => error?.code === 'ENOENT';
async function info(file) {
  try { return await lstat(file); } catch (error) { if (missing(error)) return undefined; throw error; }
}
function requireOwned(stat) {
  if (process.platform !== 'win32' && process.getuid && stat.uid !== process.getuid()) throw Error('Checkpoint path belongs to another user');
}
async function directory(root, parts, create = false, privateFrom = parts.length) {
  let current = root;
  for (const [index, part] of parts.entries()) {
    current = join(current, part);
    if (create) {
      try { await mkdir(current, { mode: 0o700 }); } catch (error) { if (error.code !== 'EEXIST') throw error; }
    }
    const stat = await info(current);
    if (!stat) return undefined;
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('Unsafe checkpoint directory');
    requireOwned(stat);
    if (index >= privateFrom && process.platform !== 'win32' && (stat.mode & 0o077)) throw Error('Checkpoint destination is not private');
  }
  return current;
}
async function bytes(file) {
  const stat = await info(file);
  if (!stat) return undefined;
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 24 * 1024 * 1024) throw Error('Unsafe checkpoint record');
  requireOwned(stat);
  if (process.platform !== 'win32' && (stat.mode & 0o077)) throw Error('Checkpoint record is not private');
  return readFile(file);
}
function validateRecord(content, name, scope) {
  const record = JSON.parse(content.toString('utf8'));
  if (record.version !== 1 || record.id + '.json' !== name ||
      typeof record.sessionId !== 'string' || typeof record.userId !== 'string' ||
      hash(JSON.stringify([record.userId, record.sessionId])) !== scope ||
      !['prepared', 'applied', 'rolling_back', 'rolled_back'].includes(record.status) ||
      !Array.isArray(record.files) || record.files.length < 1 || record.files.length > 20) throw Error('Invalid checkpoint record');
}
export async function upgradeCheckpoints(workspace, { home = homedir(), apply = false } = {}) {
  const root = await realpath(workspace);
  const userHome = await realpath(home);
  // A home-root workspace would overlap its old project store and the
  // destination. Never infer which hashes are session or workspace IDs.
  if (root === userHome) throw Error('Home-root workspace requires manual checkpoint migration');
  const key = hash(root);
  const targetParts = ['.ocean', 'checkpoints', key];
  const target = join(userHome, ...targetParts);
  const sources = [
    await directory(root, ['.ocean', 'checkpoints']),
    await directory(userHome, ['.ocean', 'file-history', key]),
  ].filter(Boolean);
  const found = new Map();
  // Validate everything before creating destination data. Never overwrite
  // a record or attempt to merge distinct versions of the same identity.
  for (const source of sources) {
    if (source === target) throw Error('Checkpoint source overlaps destination');
    for (const scope of await readdir(source)) {
      if (!scopePattern.test(scope)) throw Error('Unexpected entry or active checkpoint lock; stop Ocean and inspect the source');
      const dir = await directory(source, [scope]);
      for (const name of await readdir(dir)) {
        if (!recordPattern.test(name)) throw Error('Unexpected checkpoint record entry');
        const content = await bytes(join(dir, name));
        if (!content) throw Error('Checkpoint record disappeared');
        validateRecord(content, name, scope);
        const id = scope + '/' + name;
        const previous = found.get(id);
        if (previous && !previous.equals(content)) throw Error('Conflicting checkpoint identity; no records overwritten');
        found.set(id, content);
      }
    }
  }
  const existing = await directory(userHome, targetParts, false, 1);
  if (existing && await info(join(existing, '.workspace.lock.lock'))) throw Error('Active checkpoint lock; stop Ocean before upgrading');
  for (const [id, content] of found) {
    const [scope, name] = id.split('/');
    const dir = existing && await directory(existing, [scope], false, 0);
    const current = dir && await bytes(join(dir, name));
    if (current && !current.equals(content)) throw Error('Conflicting destination checkpoint; no records overwritten');
  }
  let imported = 0;
  if (apply && found.size) {
    const dest = await directory(userHome, targetParts, true, 1);
    for (const [id, content] of found) {
      const [scope, name] = id.split('/');
      const dir = await directory(dest, [scope], true, 0);
      const file = join(dir, name);
      const current = await bytes(file);
      if (current) {
        if (!current.equals(content)) throw Error('Conflicting destination checkpoint; no records overwritten');
        continue;
      }
      const temp = join(dir, '.upgrade-' + randomUUID());
      try {
        await writeFile(temp, content, { flag: 'wx', mode: 0o600 });
        // Atomic no-replace publication on the same filesystem.
        await link(temp, file);
        imported++;
      } finally { await unlink(temp).catch(error => { if (!missing(error)) throw error; }); }
    }
  }
  return { records: found.size, imported, applied: apply };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  if (args.length < 1 || args.length > 2 || (args.length === 2 && args[1] !== '--apply')) {
    console.error('Usage: node apps/cli/scripts/upgradeCheckpoints.mjs <workspace> [--apply]');
    process.exitCode = 2;
  } else {
    try { console.log(JSON.stringify(await upgradeCheckpoints(args[0], { apply: args[1] === '--apply' }))); }
    catch (error) { console.error('Checkpoint upgrade refused: ' + error.message); process.exitCode = 1; }
  }
}
