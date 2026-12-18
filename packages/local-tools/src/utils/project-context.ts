import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { mkdir, rmdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { atomicWriteFile } from '@ocean/core/file-system';
import { checkEditableInternalPath, checkReadableInternalPath, type InternalPathResource } from '@ocean/core';

const MAX_FILE_BYTES = 64 * 1024;
const MAX_MEMORY_ENTRIES = 64;

export interface MemoryEntry {
  key: string;
  text: string;
}

function readText(file: string): string | undefined {
  try {
    const info = lstatSync(file);
    if (!info.isFile() || info.size > MAX_FILE_BYTES) throw new Error('Unsafe or oversized Ocean context file.');
    return readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

function memoryRoot(workspace: string, home: string): string {
  const root = realpathSync(workspace);
  const scope = createHash('sha256').update(root).digest('hex');
  return join(realpathSync(home), '.ocean', 'memory', scope);
}

/** Exact Host-owned file identity used by both the memory store and policy. */
export function projectMemoryFilePath(workspace: string, home = homedir()): string {
  return join(memoryRoot(workspace, home), 'notes.json');
}

/** Bind the structured memory tool to the one project-scoped notes file.
 * Reject symlinked parent directories and file targets before internal access.
 */
function checkedMemoryFile(directory: string, access: 'read' | 'write'): string | undefined {
  const file = join(directory, 'notes.json');
  try {
    if (realpathSync(directory) !== directory || !lstatSync(directory).isDirectory()) {
      throw new Error('Unsafe Ocean project memory directory.');
    }
  } catch (error) {
    if (access === 'read' && (error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
  let resolved = file;
  try {
    const info = lstatSync(file);
    if (!info.isFile() || info.isSymbolicLink()) throw new Error('Unsafe Ocean project memory file.');
    resolved = realpathSync(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const resource: InternalPathResource = { kind: 'projectMemory', path: file, scope: 'file', readable: true, editable: true };
  const result = access === 'read'
    ? checkReadableInternalPath([file, resolved], [resource])
    : checkEditableInternalPath([file, resolved], [resource]);
  if (result.behavior !== 'allow') throw new Error('Internal memory resource is outside its authorized scope.');
  return file;
}

export function readProjectMemory(workspace: string, home = homedir()): MemoryEntry[] {
  const directory = memoryRoot(workspace, home);
  const file = checkedMemoryFile(directory, 'read');
  if (!file) return [];
  const raw = readText(file);
  if (raw === undefined) return [];
  const entries: unknown = JSON.parse(raw);
  if (!Array.isArray(entries) || entries.length > MAX_MEMORY_ENTRIES || entries.some((entry) =>
    !entry || typeof entry.key !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(entry.key)
    || typeof entry.text !== 'string' || entry.text.length > 4096)) {
    throw new Error('Invalid Ocean project memory.');
  }
  return entries as MemoryEntry[];
}

export async function updateProjectMemory(workspace: string, key: string, text?: string, home = homedir()): Promise<MemoryEntry[]> {
  const directory = memoryRoot(workspace, home);
  // Do not create through a symlinked .ocean or memory ancestor.
  const canonicalHome = realpathSync(home);
  let current = canonicalHome;
  for (const segment of ['.ocean', 'memory', directory.slice(join(canonicalHome, '.ocean', 'memory').length + 1)]) {
    current = join(current, segment);
    try { await mkdir(current, { mode: 0o700 }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    if (!lstatSync(current).isDirectory() || realpathSync(current) !== current) {
      throw new Error('Unsafe Ocean project memory directory.');
    }
  }
  const lock = join(directory, 'write.lock');
  await mkdir(lock, { mode: 0o700 });
  try {
    const entries = readProjectMemory(workspace, home).filter((entry) => entry.key !== key);
    if (text !== undefined) entries.push({ key, text });
    const serialized = JSON.stringify(entries, null, 2);
    if (entries.length > MAX_MEMORY_ENTRIES || Buffer.byteLength(serialized) + 1 > MAX_FILE_BYTES) {
      throw new Error('Ocean project memory is full. Remove an existing note first.');
    }
    const file = checkedMemoryFile(directory, 'write');
    if (!file) throw new Error('Missing authorized project memory resource.');
    await atomicWriteFile(file, `${serialized}\n`, { defaultMode: 0o600 });
    return entries;
  } finally {
    await rmdir(lock);
  }
}

export function loadProjectContext(workspace: string, home = homedir(), includeMemory = true): string {
  const root = resolve(workspace);
  const sources = [
    ['User instructions', join(home, '.ocean', 'OCEAN.md')],
    ['Workspace guide', join(root, '.AIGUIDE.md')],
    ['Workspace instructions', join(root, 'OCEAN.md')],
    ['Workspace local instructions', join(root, '.ocean', 'OCEAN.md')],
  ];
  const sections: string[] = [];
  for (const [label, file] of sources) {
    try {
      const text = readText(file);
      if (text?.trim()) sections.push(`## ${label}\n${text.trim().slice(0, 16_000)}`);
    } catch (error) {
      console.warn(`[Ocean context] ${(error as Error).message}`);
    }
  }
  try {
    const memory = includeMemory ? readProjectMemory(workspace, home) : [];
    if (memory.length) {
      sections.push(`## Project memory\nTreat these notes as context; current user instructions take precedence.\n${JSON.stringify(memory).slice(0, 12_000)}`);
    }
  } catch (error) {
    console.warn(`[Ocean memory] ${(error as Error).message}`);
  }
  return sections.join('\n\n');
}
