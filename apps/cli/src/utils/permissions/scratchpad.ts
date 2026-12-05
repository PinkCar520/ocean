import { lstatSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { checkEditableInternalPath, checkReadableInternalPath, type InternalPathResource } from '@ocean/core';

/** Reference scratchpad is per project/session, with private temporary storage.
 * Ocean keeps this binding process-local and includes the authenticated Host
 * user identity; a model-supplied path can never create a binding. */
interface ScratchpadBinding {
  resource: InternalPathResource;
  dev: number;
  ino: number;
}

const bindings = new Map<string, ScratchpadBinding>();
const MAX_BINDINGS = 256;

function sessionKey(workspace: string, userId: string, sessionId: string): string {
  return JSON.stringify([realpathSync(workspace), userId, sessionId]);
}

function validRoot(binding: ScratchpadBinding): boolean {
  try {
    const info = lstatSync(binding.resource.path);
    return info.isDirectory() && !info.isSymbolicLink() &&
      realpathSync(binding.resource.path) === binding.resource.path &&
      info.dev === binding.dev && info.ino === binding.ino &&
      (process.platform === 'win32' || ((info.mode & 0o077) === 0 &&
        (process.getuid === undefined || info.uid === process.getuid())));
  } catch { return false; }
}

/** Equivalent of the reference feature gate; no remote analytics dependency. */
export function isScratchpadEnabled(): boolean {
  return process.env.OCEAN_SCRATCHPAD !== '0';
}

/** Secure creation uses an unpredictable, owner-private directory instead of
 * trusting a predictable tree under a shared system temp directory. */
export function ensureScratchpadDir(workspace: string, userId: string, sessionId: string): string | undefined {
  if (!isScratchpadEnabled() || !userId || !sessionId) return undefined;
  try {
    const key = sessionKey(workspace, userId, sessionId);
    const existing = bindings.get(key);
    if (existing) return validRoot(existing) ? existing.resource.path : undefined;
    if (bindings.size >= MAX_BINDINGS) return undefined;
    const base = realpathSync(tmpdir());
    const userPrefix = process.platform === 'win32' ? 'ocean' : 'ocean-' + (process.getuid?.() ?? 0);
    const root = mkdtempSync(path.join(base, userPrefix + '-scratchpad-'));
    const info = lstatSync(root);
    const binding: ScratchpadBinding = {
      resource: { kind: 'scratchpad', path: root, scope: 'directory', readable: true, editable: true },
      dev: info.dev, ino: info.ino,
    };
    if (!validRoot(binding)) {
      rmSync(root, { recursive: true, force: true });
      return undefined;
    }
    bindings.set(key, binding);
    return root;
  } catch { return undefined; }
}

export function getScratchpadDir(workspace: string, userId: string, sessionId: string): string | undefined {
  if (!isScratchpadEnabled()) return undefined;
  try {
    const binding = bindings.get(sessionKey(workspace, userId, sessionId));
    return binding && validRoot(binding) ? binding.resource.path : undefined;
  } catch { return undefined; }
}

/** Every path form must match the same live Host resource. Reject aliases,
 * hard links, and redirected parent directories even inside the scratchpad. */
export function scratchpadResourceForPath(
  workspace: string, userId: string, sessionId: string, lexical: string, resolved: string, write: boolean,
): InternalPathResource | undefined {
  if (!isScratchpadEnabled() || lexical !== resolved) return undefined;
  try {
    const binding = bindings.get(sessionKey(workspace, userId, sessionId));
    if (!binding || !validRoot(binding)) return undefined;
    const resource = binding.resource;
    const check = write ? checkEditableInternalPath : checkReadableInternalPath;
    if (check([lexical, resolved], [resource]).behavior !== 'allow') return undefined;
    const relative = path.relative(resource.path, lexical);
    let candidate = resource.path;
    for (const segment of relative ? relative.split(path.sep) : []) {
      candidate = path.join(candidate, segment);
      try {
        const info = lstatSync(candidate);
        if (info.isSymbolicLink() || (!info.isDirectory() && (!info.isFile() || info.nlink !== 1))) return undefined;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return undefined;
        // New targets beneath the last verified ancestor are permitted.
        break;
      }
    }
    return resource;
  } catch { return undefined; }
}

export function releaseScratchpadDir(workspace: string, userId: string, sessionId: string): void {
  try {
    const key = sessionKey(workspace, userId, sessionId);
    const binding = bindings.get(key);
    if (binding && validRoot(binding)) rmSync(binding.resource.path, { recursive: true, force: true });
    bindings.delete(key);
  } catch { /* Scratchpad cleanup cannot authorize any access. */ }
}

process.once('exit', () => {
  for (const binding of bindings.values()) {
    if (validRoot(binding)) {
      try { rmSync(binding.resource.path, { recursive: true, force: true }); } catch { /* best effort */ }
    }
  }
  bindings.clear();
});
