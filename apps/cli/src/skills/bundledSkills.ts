import { lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync, constants } from 'node:fs';
import { mkdir, open } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { checkReadableInternalPath, type InternalPathResource } from '@ocean/core';
import type { LoadedSkill } from '../types.js';
import { internalDigest, privateDirectory, privateFile } from '../utils/permissions/internalStorage.js';

export interface BundledSkillDefinition {
  name: string;
  description: string;
  content: string;
  files: Readonly<Record<string, string>>;
}
export interface BundledSkillSession {
  workspace: string;
  userId: string;
  sessionId: string;
}
interface ExtractedFiles {
  dir: string;
  files: ReadonlyMap<string, string>;
}
interface RegisteredSkill {
  definition: BundledSkillDefinition;
  extraction?: Promise<ExtractedFiles | undefined>;
  extracted?: ExtractedFiles;
  active: Set<string>;
}

const registry = new Map<string, LoadedSkill>();
const registered = new WeakMap<LoadedSkill, RegisteredSkill>();
const MAX_FILE_BYTES = 256 * 1024;
let root: { path: string; dev: number; ino: number } | undefined;

function validRoot(): boolean {
  if (!root || !privateDirectory(root.path)) return false;
  try {
    const info = lstatSync(root.path);
    return info.dev === root.dev && info.ino === root.ino;
  } catch { return false; }
}

/** Reference per-process nonce root: mkdtemp creates the private directory
 * atomically. No predictable extraction tree is trusted. */
export function getBundledSkillsRoot(): string {
  if (root) {
    if (!validRoot()) throw new Error('Bundled skills root identity changed');
    return root.path;
  }
  const dir = mkdtempSync(path.join(realpathSync(tmpdir()), 'ocean-bundled-skills-'));
  const info = lstatSync(dir);
  root = { path: dir, dev: info.dev, ino: info.ino };
  if (!validRoot()) throw new Error('Unsafe bundled skills root');
  return dir;
}

export function resolveSkillFilePath(baseDir: string, relPath: string): string {
  const segments = relPath.split('/');
  if (!relPath || path.isAbsolute(relPath) || /[\\:\x00-\x1f]/.test(relPath) ||
      segments.some(s => !s || s === '.' || s === '..' || /[. ]$/.test(s))) {
    throw new Error('Bundled skill file path escapes skill directory');
  }
  const target = path.join(baseDir, ...segments);
  const relative = path.relative(baseDir, target);
  if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative))
    throw new Error('Bundled skill file path escapes skill directory');
  return target;
}

/** Only programmatic Host registration creates bundled provenance.
 * On-disk manifests cannot set the WeakMap identity. Keep the existing
 * shared plugin source enum for Core compatibility; the bundled ID and
 * registry identity distinguish this stricter resource subtype. */
export function registerBundledSkill(definition: BundledSkillDefinition): LoadedSkill {
  if (!/^[a-z][a-z0-9-]{0,63}$/.test(definition.name) || registry.has(definition.name) ||
      registry.size >= 64 || !definition.description.trim() || !definition.content.trim())
    throw new Error('Invalid or duplicate bundled skill');
  const files = Object.entries(definition.files);
  if (files.length > 64 || files.some(([key, value]) => {
    resolveSkillFilePath('/bundled', key);
    return typeof value !== 'string' || Buffer.byteLength(value) > MAX_FILE_BYTES;
  })) throw new Error('Invalid bundled skill files');
  const snapshot = { ...definition, files: Object.freeze({ ...definition.files }) };
  const revision = internalDigest(JSON.stringify(snapshot));
  const skill: LoadedSkill = {
    manifest: { name: snapshot.name, description: snapshot.description },
    content: snapshot.content, source: 'plugin',
    // Stable across process restarts; actual extraction directory is a
    // separate activation result field and is never used as revision input.
    sourcePath: 'bundled:ocean/' + snapshot.name + '/' + revision,
  };
  registered.set(skill, { definition: snapshot, active: new Set() });
  registry.set(snapshot.name, skill);
  return skill;
}

export function getBundledSkills(): LoadedSkill[] {
  return [...registry.values()];
}

function sessionKey(session: BundledSkillSession): string {
  if (!session.userId || !session.sessionId) throw new Error('Missing bundled skill session identity');
  return JSON.stringify([realpathSync(session.workspace), session.userId, session.sessionId]);
}

export function getBundledSkillExtractDir(name: string): string {
  if (!/^[a-z][a-z0-9-]{0,63}$/.test(name)) throw new Error('Invalid bundled skill name');
  return path.join(getBundledSkillsRoot(), name);
}

function safeParents(dir: string, target: string): boolean {
  if (!validRoot() || !privateDirectory(dir)) return false;
  const relative = path.relative(dir, path.dirname(target));
  if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) return false;
  let parent = dir;
  for (const segment of relative ? relative.split(path.sep) : []) {
    parent = path.join(parent, segment);
    if (!privateDirectory(parent)) return false;
  }
  return true;
}

async function extractBundledSkillFiles(definition: BundledSkillDefinition): Promise<ExtractedFiles | undefined> {
  try {
    const dir = getBundledSkillExtractDir(definition.name);
    await mkdir(dir, { mode: 0o700 });
    if (!validRoot() || !privateDirectory(dir)) return undefined;
    const files = new Map<string, string>();
    for (const [relative, content] of Object.entries(definition.files)) {
      const target = resolveSkillFilePath(dir, relative);
      let parent = dir;
      for (const part of relative.split('/').slice(0, -1)) {
        parent = path.join(parent, part);
        try { await mkdir(parent, { mode: 0o700 }); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
        if (!privateDirectory(parent)) throw new Error('Unsafe bundled skill directory');
      }
      if (!safeParents(dir, target)) throw new Error('Unsafe bundled skill parent');
      // Reference exclusive no-follow write; never unlink and retry on EEXIST.
      const flags = process.platform === 'win32' ? 'wx' :
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0);
      const handle = await open(target, flags, 0o600);
      try { await handle.writeFile(content, 'utf8'); await handle.sync(); }
      finally { await handle.close(); }
      if (!privateFile(target, MAX_FILE_BYTES)) throw new Error('Unsafe bundled skill file');
      files.set(target, internalDigest(content));
    }
    return { dir, files };
  } catch { return undefined; }
}

/** Reference promise memoization: concurrent activations share one extraction.
 * Grant only the selected skill and current Host session, not all temp files. */
export async function activateBundledSkill(skill: LoadedSkill, session: BundledSkillSession): Promise<string | undefined> {
  const entry = registered.get(skill);
  if (!entry || !Object.keys(entry.definition.files).length) return undefined;
  try {
    const key = sessionKey(session);
    entry.extraction ??= extractBundledSkillFiles(entry.definition);
    const extracted = await entry.extraction;
    if (!extracted || !validRoot() || !privateDirectory(extracted.dir)) return undefined;
    if (entry.active.size >= 256 && !entry.active.has(key)) return undefined;
    entry.extracted = extracted;
    entry.active.add(key);
    return extracted.dir;
  } catch { return undefined; }
}

export function bundledSkillResourceForPath(
  skills: readonly LoadedSkill[], session: BundledSkillSession, lexical: string, resolved: string,
  authorizeSkill: (name: string) => boolean,
): InternalPathResource | undefined {
  if (lexical !== resolved || !validRoot()) return undefined;
  try {
    const key = sessionKey(session);
    for (const skill of skills) {
      const entry = registered.get(skill);
      const extracted = entry?.extracted;
      const hash = extracted?.files.get(lexical);
      if (!entry || !extracted || !hash || !entry.active.has(key) ||
          !authorizeSkill(entry.definition.name) || !safeParents(extracted.dir, lexical) ||
          !privateFile(lexical, MAX_FILE_BYTES) || internalDigest(readFileSync(lexical)) !== hash) continue;
      const resource: InternalPathResource = { kind: 'bundledSkill', path: lexical, scope: 'file', readable: true, editable: false };
      if (checkReadableInternalPath([lexical, resolved], [resource]).behavior === 'allow') return resource;
    }
  } catch { /* Fail closed. */ }
  return undefined;
}

process.once('exit', () => {
  if (root && validRoot()) {
    try { rmSync(root.path, { recursive: true, force: true }); } catch { /* best effort */ }
  }
});
