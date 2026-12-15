import { lstatSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { checkPathSafetyForAutoEdit } from './filesystem.js';

const nativeEdits = new Set(['file_edit', 'file_patch', 'file_write', 'NotebookEdit']);

/** A narrow candidate grant. Host checks still revalidate resolved paths at dispatch. */
export function autoEditEligible(tool: string, target: unknown, workspace: string): boolean {
  if (!nativeEdits.has(tool) || !isAbsolute(workspace) || typeof target !== 'string' ||
      !target.trim() || /[\x00-\x1f]/.test(target) || target.split(/[\\/]/).includes('..')) return false;
  try {
    const root = realpathSync(workspace);
    const file = resolve(root, target);
    const local = relative(root, file);
    if (!local || isAbsolute(local) || local.split(sep).some(part => part.startsWith('.'))) return false;
    if (!checkPathSafetyForAutoEdit(file, [], { workspace: root }).safe) return false;
    if (realpathSync(dirname(file)) !== dirname(file)) return false;
    try {
      const stat = lstatSync(file);
      return stat.isFile() && stat.nlink === 1 && realpathSync(file) === file;
    } catch (error) {
      return tool === 'file_write' && (error as NodeJS.ErrnoException).code === 'ENOENT';
    }
  } catch { return false; }
}
