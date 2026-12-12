import wrapAnsi from 'wrap-ansi';
import stripAnsi from 'strip-ansi';

export type HistoryEntry = { id?: string; title: string; text: string; user?: boolean; metadata?: string; format?: 'markdown' };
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
export function historyMatchLine(entry: HistoryEntry | undefined, query: string, width: number, page: number, layout?: LayoutReader): number {
  const needle = query.trim().toLowerCase();
  if (!entry || !needle) return 0;
  if (entry.format === 'markdown' && layout) {
    const rows = layout(entry,width).rows.map(row => stripAnsi(row).toLowerCase());
    const direct = rows.findIndex(row => row.includes(needle));
    let line = direct;
    if (line < 0) {
      const joined = rows.join('');
      const offset = joined.indexOf(needle);
      if (offset >= 0) {
        let cursor = 0;
        line = rows.findIndex(row => { cursor += row.length; return cursor > offset; });
      }
    }
    if (line >= 0) return Math.min(Math.max(0,rows.length-page),Math.max(0,line-Math.max(0,page-1)));
    // A match may exist only in raw Markdown markup; fall back to the
    // source position, clamped to the actual rendered row count below.
  }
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
  return Math.min(Math.max(0,(layout ? layout(entry,width).rows.length : historyLines(entry,width).length)-page),Math.max(0,line-Math.max(0,page-1)));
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
export function nextHistoryMatch(position: HistoryPosition, entries: readonly HistoryEntry[], query: string, width: number, page: number, direction: -1 | 1, layout?: LayoutReader): HistoryPosition {
  if (!entries.length) return {entry:0,line:0};
  const entry = (Math.max(0,Math.min(position.entry,entries.length-1))+direction+entries.length)%entries.length;
  return {entry,line:historyMatchLine(entries[entry],query,width,page,layout)};
}


/** Width-sensitive, bounded layout cache for the active history panel.
 * Wrap only entries reached by navigation or the viewport, not the transcript. */
export type HistoryLayout = { rows: string[]; starts: number[] };
export function createHistoryLayoutCache(maxRows = 8000, maxChars = 512000, formatText: (entry: HistoryEntry, width: number) => string = entry => entry.text) {
  const cache = new Map<HistoryEntry,{width:number;layout:HistoryLayout;chars:number}>();
  let rows = 0, chars = 0;
  return (entry: HistoryEntry, width: number): HistoryLayout => {
    const cached = cache.get(entry);
    if (cached?.width === width) {
      cache.delete(entry); cache.set(entry,cached);
      return cached.layout;
    }
    if (cached) { rows -= cached.layout.rows.length; chars -= cached.chars; cache.delete(entry); }
    const layout: HistoryLayout = {rows:[],starts:[]};
    const formatted = formatText(entry,width);
    for (const line of formatted.split('\n')) {
      layout.starts.push(layout.rows.length);
      for (const row of historyLines({title:'',text:line},width)) layout.rows.push(row);
    }
    const size = entry.text.length + (formatted === entry.text ? 0 : formatted.length);
    if (layout.rows.length <= maxRows && size <= maxChars) {
      while (cache.size && (rows+layout.rows.length>maxRows || chars+size>maxChars || cache.size>=12)) {
        const key=cache.keys().next().value!;
        const old=cache.get(key)!;
        rows-=old.layout.rows.length; chars-=old.chars; cache.delete(key);
      }
      cache.set(entry,{width,layout,chars:size});
      rows+=layout.rows.length; chars+=size;
    }
    return layout;
  };
}
export type HistoryAnchor = HistoryPosition & { id?:string; item?:HistoryEntry; logicalLine?:number; subrow?:number; width?:number; followLatest?:boolean };
type LayoutReader = (entry:HistoryEntry,width:number)=>HistoryLayout;
export function captureHistoryAnchor(position:HistoryPosition, entries:readonly HistoryEntry[], width:number, layout:LayoutReader, followLatest=false):HistoryAnchor {
  const item=entries[position.entry];
  if (!item) return {...position,followLatest};
  const wrapped=layout(item,width);
  const line=Math.max(0,Math.min(position.line,wrapped.rows.length-1));
  let low=0, high=wrapped.starts.length;
  while(low+1<high){const mid=(low+high)>>>1;if(wrapped.starts[mid]!<=line)low=mid;else high=mid;}
  return {...position,line,id:item.id,item,logicalLine:low,subrow:line-(wrapped.starts[low]??0),width,followLatest};
}
export function resolveHistoryAnchor(anchor:HistoryAnchor, entries:readonly HistoryEntry[], width:number, page:number, layout:LayoutReader):HistoryPosition {
  if(!entries.length)return {entry:0,line:0};
  if(anchor.followLatest){
    const entry=entries.length-1;
    return {entry,line:Math.max(0,layout(entries[entry]!,width).rows.length-page)};
  }
  let entry=anchor.id===undefined ? entries.indexOf(anchor.item!) : entries.findIndex(item=>item.id===anchor.id);
  if(entry<0)entry=Math.max(0,Math.min(anchor.entry,entries.length-1));
  const item=entries[entry]!, wrapped=layout(item,width);
  let line=anchor.line;
  if(anchor.width!==width && anchor.logicalLine!==undefined){
    const logical=Math.min(anchor.logicalLine,wrapped.starts.length-1);
    const first=wrapped.starts[logical]??0, end=wrapped.starts[logical+1]??wrapped.rows.length;
    line=first+Math.min(anchor.subrow??0,Math.max(0,end-first-1));
  }
  return {entry,line:Math.max(0,Math.min(line,Math.max(0,wrapped.rows.length-(entry===entries.length-1?page:1))))};
}

/** A bounded window across consecutive entries. The selected entry header
 * lives above the window; subsequent headers consume a visible row. */
export type HistoryViewportRow = { entry:number; line:number; text:string; heading?:boolean; metadata?:boolean };
export function historyViewport(entries:readonly HistoryEntry[], position:HistoryPosition, width:number, page:number, layout:LayoutReader):HistoryViewportRow[]{
  const rows:HistoryViewportRow[]=[];
  for(let i=position.entry;i<entries.length && rows.length<page;i++){
    const item=entries[i]!;
    if(i!==position.entry){
      rows.push({entry:i,line:-1,text:item.title,heading:true});
      if(item.metadata && rows.length<page)rows.push({entry:i,line:-2,text:item.metadata,metadata:true});
    }
    if(rows.length>=page)break;
    const lines=layout(item,width).rows;
    const start=i===position.entry?position.line:0;
    for(let j=start;j<lines.length && rows.length<page;j++)rows.push({entry:i,line:j,text:lines[j]!});
  }
  return rows;
}
export function scrollHistoryWindow(position:HistoryPosition, entries:readonly HistoryEntry[], width:number, page:number, delta:number, layout:LayoutReader):HistoryPosition{
  if(!entries.length)return {entry:0,line:0};
  let entry=Math.max(0,Math.min(position.entry,entries.length-1)), line=Math.max(0,position.line);
  const last=entries.length-1;
  const max=(i:number)=>Math.max(0,layout(entries[i]!,width).rows.length-(i===last?page:1));
  line=Math.min(line,max(entry));
  if(delta>0){
    while(delta>0){
      const remaining=max(entry)-line;
      if(delta<=remaining){line+=delta;break;}
      if(entry===last){line=max(entry);break;}
      delta-=remaining+1;entry++;line=0;
    }
  }else if(delta<0){
    let steps=-delta;
    while(steps>0){
      if(steps<=line){line-=steps;break;}
      if(entry===0){line=0;break;}
      steps-=line+1;entry--;line=max(entry);
    }
  }
  return {entry,line};
}


/** Page movement counts actual viewport rows, including intervening titles
 * and metadata. Arrow movement remains a one-body-row operation. */
export function pageHistoryWindow(position:HistoryPosition,entries:readonly HistoryEntry[],width:number,page:number,direction:-1|1,layout:LayoutReader):HistoryPosition{
  if(!entries.length)return {entry:0,line:0};
  const current=scrollHistoryWindow(position,entries,width,page,0,layout);
  if(direction===1){
    const next=historyViewport(entries,current,width,page+1,layout)[page];
    if(!next)return scrollHistoryWindow(current,entries,width,page,page,layout);
    return scrollHistoryWindow({entry:next.entry,line:Math.max(0,next.line)},entries,width,page,0,layout);
  }
  let entry=current.entry,line=current.line,remaining=page;
  while(remaining>0){
    if(remaining<=line)return {entry,line:line-remaining};
    remaining-=line;
    if(entry===0)return {entry:0,line:0};
    // The current entry's title and optional metadata were visible when
    // scrolling down from its predecessor.
    remaining-=1+(entries[entry]!.metadata?1:0);
    entry--;
    const count=layout(entries[entry]!,width).rows.length;
    if(remaining<=0)return {entry,line:Math.max(0,count-1)};
    if(remaining<=count)return {entry,line:Math.max(0,count-remaining)};
    remaining-=count;
    line=0;
  }
  return {entry,line};
}
