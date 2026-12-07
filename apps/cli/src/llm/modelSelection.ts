import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import { homedir } from 'node:os';
import * as path from 'node:path';

export type ModelEffort = 'low' | 'medium' | 'high';
export type ModelSelection = { model: string | null; effort?: ModelEffort };
export const effortLevels: readonly ModelEffort[] = ['low', 'medium', 'high'];
export function preferencePath(userId: string, home = homedir()): string {
  return path.join(home, '.ocean', 'model-' + createHash('sha256').update(userId).digest('hex') + '.json');
}

export function readModelSelection(file: string): ModelSelection | undefined {
  try {
    const info = fs.lstatSync(file);
    if (!info.isFile() || info.size > 4096 || (process.platform !== 'win32' && (info.mode & 0o077))) return;
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (value && (value.model === null || typeof value.model === 'string') &&
      (value.effort === undefined || effortLevels.includes(value.effort))) return { model: value.model, effort: value.effort };
  } catch { /* missing or invalid preference: use configured default */ }
}

export function writeModelSelection(file: string, selection: ModelSelection): void {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!fs.lstatSync(dir).isDirectory()) throw new Error('Unsafe model preference directory');
  const temp = file + '.' + randomUUID();
  try {
    fs.writeFileSync(temp, JSON.stringify(selection) + '\n', { flag: 'wx', mode: 0o600 });
    fs.renameSync(temp, file);
  } finally {
    if (fs.existsSync(temp)) fs.unlinkSync(temp);
  }
}
