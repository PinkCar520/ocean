import * as fs from 'node:fs';
import * as path from 'node:path';
import { homedir } from 'node:os';
import { createHash } from 'node:crypto';

export type HistoryEntry = { display: string; timestamp: number; project: string; sessionId: string };
export const MAX_HISTORY_ITEMS = 100;
const MAX_SCAN_BYTES = 8 * 1024 * 1024;
const MAX_ENTRY_BYTES = 256 * 1024;
const READ_CHUNK = 64 * 1024;

function projectRoot(workspace: string): string {
  try { return fs.realpathSync(workspace); } catch { return path.resolve(workspace); }
}

/** Local input history is not a session transcript, and never stores resolved tool attachments. */
export class PromptHistory {
  readonly file: string;
  readonly project: string;
  constructor(userId: string, workspace: string, home = homedir()) {
    this.project = projectRoot(workspace);
    this.file = path.join(home, '.ocean', 'history-' + createHash('sha256').update(userId).digest('hex') + '.jsonl');
  }

  append(display: string, sessionId: string): void {
    if (!display.trim() || process.env.OCEAN_SKIP_PROMPT_HISTORY === '1') return;
    const entry: HistoryEntry = { display, sessionId, project: this.project, timestamp: Date.now() };
    const line = JSON.stringify(entry) + '\n';
    if (Buffer.byteLength(line) > MAX_ENTRY_BYTES) return;
    const dir = path.dirname(this.file);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (!fs.lstatSync(dir).isDirectory()) throw new Error('Unsafe prompt history directory');
    const fd = fs.openSync(this.file, fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_CREAT | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0), 0o600);
    try {
      const info = fs.fstatSync(fd);
      if (!info.isFile() || (process.platform !== 'win32' && (info.mode & 0o077))) throw new Error('Unsafe prompt history file');
      const bytes = Buffer.from(line, 'utf8');
      if (fs.writeSync(fd, bytes) !== bytes.length) throw new Error('Incomplete prompt history append');
    } finally { fs.closeSync(fd); }
  }

  /** Newest first, current project only. Bounded reverse reads avoid loading the entire log. */
  recent(): HistoryEntry[] {
    let fd: number;
    try { fd = fs.openSync(this.file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0)); }
    catch { return []; }
    try {
      const info = fs.fstatSync(fd);
      if (!info.isFile() || (process.platform !== 'win32' && (info.mode & 0o077))) return [];
      const entries: HistoryEntry[] = [];
      let end = info.size;
      const lower = Math.max(0, end - MAX_SCAN_BYTES);
      let carry: Buffer = Buffer.alloc(0);
      const consume = (line: Buffer) => {
        if (!line.length || line.length > MAX_ENTRY_BYTES || entries.length >= MAX_HISTORY_ITEMS) return;
        try {
          const e = JSON.parse(line.toString('utf8'));
          if (e && e.project === this.project && typeof e.display === 'string' && e.display.trim() &&
              typeof e.sessionId === 'string' && Number.isFinite(e.timestamp)) entries.push(e as HistoryEntry);
        } catch { /* ignore incomplete or malformed records */ }
      };
      while (end > lower && entries.length < MAX_HISTORY_ITEMS) {
        const start = Math.max(lower, end - READ_CHUNK);
        const buffer = Buffer.alloc(end - start);
        const n = fs.readSync(fd, buffer, 0, buffer.length, start);
        const combined = Buffer.concat([buffer.subarray(0, n), carry]);
        let lineEnd = combined.length;
        for (let i = combined.length - 1; i >= 0 && entries.length < MAX_HISTORY_ITEMS; i--) {
          if (combined[i] === 10) {
            consume(combined.subarray(i + 1, lineEnd));
            lineEnd = i;
          }
        }
        carry = combined.subarray(0, lineEnd);
        end = start;
      }
      if (end === 0) consume(carry);
      return entries;
    } finally { fs.closeSync(fd); }
  }

  forSession(sessionId: string, legacy: readonly string[] = []): string[] {
    const recent = this.recent();
    const current = recent.filter(e => e.sessionId === sessionId).map(e => e.display);
    // Older sessions predate the independent log. Retain their original user prompts.
    const missing = [...legacy].reverse().filter(display => !current.includes(display));
    return [...current, ...missing, ...recent.filter(e => e.sessionId !== sessionId).map(e => e.display)].slice(0, MAX_HISTORY_ITEMS);
  }
}
