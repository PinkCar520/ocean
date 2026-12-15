/** A bounded line-based projection of the actual checkpoint before/after.
 * Adapt the reference structured-hunk semantics without adding a dependency. */
export type DiffRow = { kind: 'context' | 'addition' | 'deletion'; oldLine?: number; newLine?: number; text: string };
export type StructuredToolDiff =
  | { status: 'unavailable'; reason: string }
  | { status: 'ready'; rows: DiffRow[]; added: number; removed: number; omitted: number };
const MAX_CELLS = 1_000_000;
const MAX_INPUT = 512_000;
const MAX_ROWS = 100;
const CONTEXT = 3;
const lines = (text: string): string[] => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
const display = (line: string) => {
  const text = line.replace(/\r?\n$/, '');
  return (text.length > 500 ? text.slice(0, 500) + '…' : text) + (line.endsWith('\n') ? '' : ' [no newline at EOF]');
};
export function buildStructuredToolDiff(before: string, after: string): StructuredToolDiff {
  if (before === after) return { status: 'ready', rows: [], added: 0, removed: 0, omitted: 0 };
  if (before.length + after.length > MAX_INPUT) return { status: 'unavailable', reason: 'File exceeds diff preview budget' };
  const a = lines(before), b = lines(after);
  let prefix = 0, suffix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++;
  while (suffix < a.length - prefix && suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) suffix++;
  const m = a.length - prefix - suffix, n = b.length - prefix - suffix, width = n + 1;
  if ((m + 1) * width > MAX_CELLS) return { status: 'unavailable', reason: 'Change exceeds diff computation budget' };
  const dp = new Uint32Array((m + 1) * width);
  for (let i = m - 1; i >= 0; i--) for (let j = n - 1; j >= 0; j--)
    dp[i * width + j] = a[prefix + i] === b[prefix + j] ? 1 + dp[(i + 1) * width + j + 1]!
      : Math.max(dp[(i + 1) * width + j]!, dp[i * width + j + 1]!);
  const all: DiffRow[] = [];
  const context = (i: number, j: number) => all.push({ kind: 'context', oldLine: i + 1, newLine: j + 1, text: display(a[i]!) });
  for (let i = Math.max(0, prefix - CONTEXT); i < prefix; i++) context(i, i);
  let i = 0, j = 0, added = 0, removed = 0;
  while (i < m || j < n) {
    if (i < m && j < n && a[prefix + i] === b[prefix + j]) {
      context(prefix + i++, prefix + j++);
    } else if (i < m && (j === n || dp[(i + 1) * width + j]! >= dp[i * width + j + 1]!)) {
      all.push({ kind: 'deletion', oldLine: prefix + i + 1, text: display(a[prefix + i]!) }); i++; removed++;
    } else {
      all.push({ kind: 'addition', newLine: prefix + j + 1, text: display(b[prefix + j]!) }); j++; added++;
    }
  }
  for (let k = 0; k < Math.min(suffix, CONTEXT); k++) context(a.length - suffix + k, b.length - suffix + k);
  const visible = new Set<number>();
  all.forEach((row, index) => {
    if (row.kind !== 'context') for (let k = Math.max(0, index - CONTEXT); k <= Math.min(all.length - 1, index + CONTEXT); k++) visible.add(k);
  });
  const rows = all.filter((_, index) => visible.has(index));
  return { status: 'ready', rows: rows.slice(0, MAX_ROWS), added, removed, omitted: Math.max(0, rows.length - MAX_ROWS) };
}
