import { isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import { stat } from 'node:fs/promises';
import open from 'open';
import { diagnosticStatus } from './diagnosticPaths.js';

/** Only process-owned local paths are used; never interpret model or user text as a URL. */
export function diagnosticFileUri(path: string): string | undefined {
  if (!isAbsolute(path) || /[\x00-\x1f\x7f-\x9f]/.test(path)) return undefined;
  return pathToFileURL(path).href;
}

/** Explicit local UI command for terminals without native clickable links. */
export async function openDiagnosticFile(target: string, currentDebugPath?: string): Promise<string> {
  const kind = target === 'debug' ? 'metadata' : target === 'sensitive' ? 'sensitive' : undefined;
  if (!kind) return 'Usage: /debug open <debug|sensitive>';
  const path = (kind === 'metadata' ? currentDebugPath : undefined)
    ?? diagnosticStatus().find(entry => entry.kind === kind)?.filePath;
  if (!path || !diagnosticFileUri(path)) return 'Diagnostic file unavailable. Use /debug paths.';
  try {
    if (!(await stat(path)).isFile()) return 'Diagnostic file unavailable. Use /debug paths.';
    await open(path, {wait: false});
    return kind === 'sensitive'
      ? 'Requested opening sensitive diagnostic file locally. Never share without review.'
      : 'Requested opening diagnostic file locally.';
  } catch {
    return 'Unable to open diagnostic file. Use /debug paths.';
  }
}
