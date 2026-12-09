import { readFileSync } from 'node:fs';
import { lstat, mkdir, open, readdir, unlink } from 'node:fs/promises';
import * as path from 'node:path';
import { checkReadableInternalPath, type InternalPathResource } from '@ocean/core';
import { internalDigest, privateDirectory, privateFile, storageRoot } from './internalStorage.js';
import { projectToolResultValue } from '../../llm/messageNormalization.js';

export const TOOL_RESULTS_SUBDIR = 'tool-results';
export const PREVIEW_SIZE_BYTES = 2000;
const PERSIST_THRESHOLD = 50_000;
const MAX_BATCH_RESULT_CHARS = 200_000;
const TOOL_RESULT_THRESHOLDS: Readonly<Record<string, number>> = { bash: 30_000, powershell: 30_000, grep: 20_000, glob: 100_000 };
const MAX_RESULT_BYTES = 16 * 1024 * 1024;
const MAX_JOURNAL_BYTES = 20 * 1024 * 1024;
const MAX_SESSION_RESULTS = 256;
const MAX_SESSION_RESULT_BYTES = 128 * 1024 * 1024;
// Preserve structured tool contracts (including images, skill activation,
// checkpoint IDs and subagent results). Only these text-producing tools
// opt into the file-backed result representation for now.
const TEXT_OUTPUT_TOOLS = new Set(['bash', 'powershell', 'grep', 'glob']);

/** Adapt the reference per-message budget to Ocean's sequential durable
 * batch commits. Reserve an equal share before the first effect; do not
 * rewrite a settled journal, and never include Read or structured receipts. */
export function toolBatchResultThresholds(calls: readonly { id: string; name: string }[]): ReadonlyMap<string, number> {
  const eligible = calls.filter(call => TEXT_OUTPUT_TOOLS.has(call.name));
  if (eligible.length < 2) return new Map();
  const share = Math.max(4000, Math.floor(MAX_BATCH_RESULT_CHARS / eligible.length));
  return new Map(eligible.map(call => [call.id, share]));
}

const digest = internalDigest;
const callKey = (id: string, toolCallId: string) => digest(JSON.stringify([id, toolCallId]));

/** Reference session-scoped tool-results directory, adapted to SessionStore's
 * layout. Hash both workspace and session identity, not model-controlled paths. */
export function getToolResultsDir(rootDir: string, id: string, workspace: string): string {
  return path.join(storageRoot(rootDir), TOOL_RESULTS_SUBDIR, digest(JSON.stringify([path.resolve(workspace), id])));
}

async function ensureToolResultsDir(rootDir: string, id: string, workspace: string): Promise<string> {
  const dir = getToolResultsDir(rootDir, id, workspace);
  for (const candidate of [path.dirname(dir), dir]) {
    try { await mkdir(candidate, { mode: 0o700 }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    if (!privateDirectory(candidate)) throw new Error('Unsafe tool-results directory');
  }
  return dir;
}

export function generatePreview(content: string, maxBytes: number): { preview: string; hasMore: boolean } {
  if (content.length <= maxBytes) return { preview: content, hasMore: false };
  const truncated = content.slice(0, maxBytes);
  const lastNewline = truncated.lastIndexOf('\n');
  const cutPoint = lastNewline > maxBytes * 0.5 ? lastNewline : maxBytes;
  return { preview: content.slice(0, cutPoint), hasMore: true };
}

interface PersistedOutput {
  filepath: string;
  digest: string;
  originalSize: number;
  isJson: true;
}

function buildLargeToolResultMessage(result: PersistedOutput, content: string): string {
  const { preview, hasMore } = generatePreview(content, PREVIEW_SIZE_BYTES);
  return '<persisted-output>\nOutput too large (' + result.originalSize + ' bytes). Full output saved to: ' +
    result.filepath + '\n\nPreview:\n' + preview + (hasMore ? '\n...\n' : '\n') + '</persisted-output>';
}

export async function maybePersistLargeToolResult(
  rootDir: string, id: string, workspace: string, toolCallId: string, toolName: string, output: any, batchThreshold?: number,
): Promise<any> {
  if (!TEXT_OUTPUT_TOOLS.has(toolName) || !output || typeof output !== 'object' ||
      output.error || output.persistedOutput || !output.data) return output;
  try {
    // Persistence threshold and preview are based on semantic output, not
    // the duplicate UI representation. Retain the exact original durable
    // payload and digest for compatible journal replay and authorized Read.
    const modelContent = JSON.stringify(projectToolResultValue(output));
    const threshold = Math.min(PERSIST_THRESHOLD, TOOL_RESULT_THRESHOLDS[toolName] ?? PERSIST_THRESHOLD,
      typeof batchThreshold === 'number' && Number.isSafeInteger(batchThreshold) && batchThreshold >= 4000 ? batchThreshold : PERSIST_THRESHOLD);
    if (modelContent.length <= threshold) return output;
    const content = JSON.stringify(output);
    const originalSize = Buffer.byteLength(content);
    if (originalSize > MAX_RESULT_BYTES) return output;
    const hash = digest(content);
    const dir = await ensureToolResultsDir(rootDir, id, workspace);
    const filepath = path.join(dir, callKey(id, toolCallId) + '-' + hash + '.json');
    if (!privateFile(filepath, MAX_RESULT_BYTES)) {
      const entries = await readdir(dir);
      if (entries.length >= MAX_SESSION_RESULTS) return output;
      let total = 0;
      for (const name of entries) {
        const info = await lstat(path.join(dir, name));
        if (!info.isFile() || info.isSymbolicLink()) return output;
        total += info.size;
      }
      if (total + originalSize > MAX_SESSION_RESULT_BYTES) return output;
      // Exclusive creation matches the reference's idempotency boundary.
      // A failed write never becomes an authorized result.
      let handle;
      try { handle = await open(filepath, 'wx', 0o600); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
      if (handle) {
        try { await handle.writeFile(content, 'utf8'); await handle.sync(); }
        catch (error) {
          await handle.close();
          await unlink(filepath).catch(() => undefined);
          throw error;
        }
        await handle.close();
        if (process.platform !== 'win32') {
          const directory = await open(dir, 'r');
          try { await directory.sync(); } finally { await directory.close(); }
        }
      }
    }
    if (!privateDirectory(dir) || !privateFile(filepath, MAX_RESULT_BYTES) ||
        digest(readFileSync(filepath)) !== hash) return output;
    const persistedOutput: PersistedOutput = { filepath, digest: hash, originalSize, isJson: true };
    const message = buildLargeToolResultMessage(persistedOutput, modelContent);
    return { data: { message }, persistedOutput,
      ui: { uiType: 'code_block', props: { output: message, status: 'success', language: 'text' } } };
  } catch {
    // Reference fallback: persistence failure must not replay or lose a
    // completed side effect. The existing Core output bound still applies.
    return output;
  }
}

/** A directory name alone is not authority. Only an exact result backed by
 * a terminal journal receipt for this session/workspace is readable.
 * This survives process restart without granting access to raw journals. */
export function toolResultResourceForPath(
  rootDir: string, id: string, workspace: string, lexical: string, resolved: string,
): InternalPathResource | undefined {
  if (lexical !== resolved) return undefined;
  try {
    const dir = getToolResultsDir(rootDir, id, workspace);
    if (path.dirname(lexical) !== dir) return undefined;
    const match = /^([a-f0-9]{64})-([a-f0-9]{64})\.json$/.exec(path.basename(lexical));
    if (!match || !privateDirectory(path.dirname(dir)) || !privateDirectory(dir) ||
        !privateFile(lexical, MAX_RESULT_BYTES)) return undefined;
    const [, key, hash] = match;
    const journal = path.join(storageRoot(rootDir), 'journal-' + key + '.json');
    if (!privateFile(journal, MAX_JOURNAL_BYTES)) return undefined;
    const record = JSON.parse(readFileSync(journal, 'utf8'));
    if (record.version !== 1 || record.state !== 'succeeded' || record.sessionId !== id ||
        record.workspace !== path.resolve(workspace) || typeof record.toolCallId !== 'string' ||
        callKey(id, record.toolCallId) !== key || !TEXT_OUTPUT_TOOLS.has(record.toolName)) return undefined;
    const receipt = record.output?.persistedOutput as PersistedOutput | undefined;
    if (!receipt || receipt.filepath !== lexical || receipt.digest !== hash || receipt.isJson !== true) return undefined;
    const content = readFileSync(lexical);
    if (content.length !== receipt.originalSize || digest(content) !== hash) return undefined;
    const resource: InternalPathResource = { kind: 'toolResult', path: lexical, scope: 'file', readable: true, editable: false };
    return checkReadableInternalPath([lexical, resolved], [resource]).behavior === 'allow' ? resource : undefined;
  } catch { return undefined; }
}
