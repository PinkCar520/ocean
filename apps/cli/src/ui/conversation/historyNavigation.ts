import wrapAnsi from 'wrap-ansi';

export type HistoryEntry = { title: string; text: string; user?: boolean; metadata?: string };
export type HistoryPosition = { entry: number; line: number };
const searchCache = new WeakMap<HistoryEntry, string>();
export function filterHistory<T extends HistoryEntry>(entries: readonly T[], query: string): readonly T[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return entries;
  return entries.filter(entry => {
    let searchable = searchCache.get(entry);
    if (searchable === undefined) {
      searchable = [entry.title, entry.metadata, entry.text].join('\n').toLowerCase();
      searchCache.set(entry, searchable);
    }
    return searchable.includes(needle);
  });
}

export function historyLines(entry: HistoryEntry | undefined, width: number): string[] {
  return entry ? wrapAnsi(entry.text.replace(/\t/g, '    '), Math.max(2, width), { hard: true, trim: false }).split('\n') : [];
}

/** Search visible content, before wrapping; a match spanning two terminal
 * rows remains discoverable. Position the matching logical line in view. */
export function historyMatchLine(entry: HistoryEntry | undefined, query: string, width: number, page: number): number {
  const needle = query.trim().toLowerCase();
  if (!entry || !needle) return 0;
  const raw = entry.text.toLowerCase();
  const match = raw.indexOf(needle);
  if (match < 0) return 0;
  const before = entry.text.slice(0, match);
  const logicalStart = before.lastIndexOf('\n') + 1;
  const prior = logicalStart ? historyLines({title:'',text:entry.text.slice(0,logicalStart-1)},width).length : 0;
  // Include the row containing the end of a wrapped match; if a match
  // crosses a viewport boundary, prioritize the beginning of the match.
  const localBefore = before.slice(logicalStart).replace(/\t/g,'    ');
  const localRows = localBefore ? historyLines({title:'',text:localBefore},width).length - 1 : 0;
  const line = prior + localRows;
  return Math.min(Math.max(0,historyLines(entry,width).length-page),Math.max(0,line-Math.max(0,page-1)));
}

export function clampHistoryPosition(position: HistoryPosition, entries: readonly HistoryEntry[], lineCount: (entry: HistoryEntry) => number, page: number): HistoryPosition {
  const entry = Math.max(0,Math.min(position.entry,entries.length-1));
  return {entry,line:Math.max(0,Math.min(position.line,entries[entry] ? lineCount(entries[entry]!)-page : 0))};
}

/** Scroll a continuous history across entry boundaries, keeping only one
 * entry's wrapped text mounted. No dependency on the private reference Ink renderer. */
export function moveHistory(position: HistoryPosition, entries: readonly HistoryEntry[], lineCount: (entry: HistoryEntry) => number, page: number, delta: number): HistoryPosition {
  const current = clampHistoryPosition(position,entries,lineCount,page);
  if (!entries.length || !delta) return current;
  const maxLine = Math.max(0,lineCount(entries[current.entry]!)-page);
  if (delta > 0 && current.line === maxLine && current.entry < entries.length-1) return {entry:current.entry+1,line:0};
  if (delta < 0 && current.line === 0 && current.entry > 0) {
    const entry = current.entry-1;
    return {entry,line:Math.max(0,lineCount(entries[entry]!)-page)};
  }
  return clampHistoryPosition({entry:current.entry,line:current.line+delta},entries,lineCount,page);
}
export function nextHistoryMatch(position: HistoryPosition, entries: readonly HistoryEntry[], query: string, width: number, page: number, direction: -1 | 1): HistoryPosition {
  if (!entries.length) return {entry:0,line:0};
  const entry = (Math.max(0,Math.min(position.entry,entries.length-1))+direction+entries.length)%entries.length;
  return {entry,line:historyMatchLine(entries[entry],query,width,page)};
}
