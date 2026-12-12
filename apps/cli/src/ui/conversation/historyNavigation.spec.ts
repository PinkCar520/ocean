import { expect, it } from 'vitest';
import { filterHistory, historyLines, historyMatchLine, moveHistory, nextHistoryMatch, clampHistoryPosition } from './historyNavigation.js';

it('finds earlier entries without a main screen history limit and jumps to the matching line', () => {
  const entries = Array.from({length:100},(_,i)=>({title:'Ocean',text:Array.from({length:60},(_,line)=>line===45&&i===2?'rare target':'ordinary '+line).join('\n')}));
  const matches = filterHistory(entries,'RARE TARGET');
  expect(matches).toHaveLength(1);
  expect(matches[0]).toBe(entries[2]);
  const start = historyMatchLine(matches[0],'rare target',80,8);
  expect(historyLines(matches[0],80).slice(start,start+8)).toContain('rare target');
  expect(filterHistory(entries,'')).toBe(entries);
});
it('crosses entry boundaries in both directions without losing position on resize', () => {
  const entries = [{title:'You',text:'prompt'},{title:'Ocean',text:'1\n2\n3\n4\n5\n6'},{title:'Bash',text:'done'}];
  const count = (entry:typeof entries[number])=>historyLines(entry,80).length;
  expect(moveHistory({entry:0,line:0},entries,count,3,1)).toEqual({entry:1,line:0});
  expect(moveHistory({entry:1,line:0},entries,count,3,3)).toEqual({entry:1,line:3});
  expect(moveHistory({entry:1,line:3},entries,count,3,3)).toEqual({entry:2,line:0});
  expect(moveHistory({entry:2,line:0},entries,count,3,-1)).toEqual({entry:1,line:3});
  expect(clampHistoryPosition({entry:9,line:99},entries,count,3)).toEqual({entry:2,line:0});
});
it('cycles matching entries and supports a match spanning a wrapped row', () => {
  const entries=[{title:'You',text:'prefix'},{title:'Bash',text:'1234567890target'}];
  expect(filterHistory(entries,'90target')).toEqual([entries[1]]);
  expect(nextHistoryMatch({entry:1,line:0},entries,'target',10,3,1).entry).toBe(0);
  expect(nextHistoryMatch({entry:0,line:0},entries,'target',10,3,-1).entry).toBe(1);
});


import { createHistoryLayoutCache, captureHistoryAnchor, resolveHistoryAnchor, historyViewport, scrollHistoryWindow, pageHistoryWindow, type HistoryEntry } from './historyNavigation.js';
it('mounts only the visible row budget even in a 10000-entry history',()=>{
  const entries=Array.from({length:10000},(_,i)=>({id:String(i),title:'Ocean',text:'entry '+i}));
  const layout=createHistoryLayoutCache();
  let measured=0;
  const read=(entry:HistoryEntry,width:number)=>{measured++;return layout(entry,width);};
  const rows=historyViewport(entries,{entry:5000,line:0},80,12,read);
  expect(rows).toHaveLength(12);
  expect(rows[0]?.text).toBe('entry 5000');
  expect(rows.some(r=>r.text==='entry 5004')).toBe(true);
  expect(measured).toBeLessThan(12);
  expect(scrollHistoryWindow({entry:5000,line:0},entries,80,12,4,layout)).toEqual({entry:5004,line:0});
});
it('retains logical text anchor on resize and an invocation identity after new history arrives',()=>{
  const entries=[{id:'one',title:'You',text:'prompt'},{id:'tool',title:'Bash',text:'first\n'+ 'a'.repeat(100)+'\nanchor\nlast'},{id:'tail',title:'Ocean',text:'end'}];
  const layout=createHistoryLayoutCache();
  const index=layout(entries[1]!,20).starts[2]!;
  const anchor=captureHistoryAnchor({entry:1,line:index},entries,20,layout);
  const next=[{id:'inserted',title:'Ocean',text:'inserted'},...entries.map(e=>({...e})),{id:'new',title:'Ocean',text:'new'}];
  const result=resolveHistoryAnchor(anchor,next,40,3,layout);
  expect(next[result.entry]?.id).toBe('tool');
  expect(layout(next[result.entry]!,40).rows[result.line]).toBe('anchor');
  const follow=resolveHistoryAnchor({...anchor,followLatest:true},next,40,3,layout);
  expect(next[follow.entry]?.id).toBe('new');
});
it('bounds layout caching and invalidates on a terminal width change',()=>{
  const layout=createHistoryLayoutCache(10,100);
  const first={title:'a',text:'a'.repeat(40)};
  const original=layout(first,10);
  expect(layout(first,10)).toBe(original);
  expect(layout(first,20).rows).toHaveLength(2);
  const huge={title:'huge',text:'x'.repeat(200)};
  expect(layout(huge,10)).not.toBe(layout(huge,10));
});


it('pages by visible lines rather than skipping short entries with headings',()=>{
  const entries=Array.from({length:50},(_,i)=>({id:String(i),title:'Ocean',text:'body '+i}));
  const layout=createHistoryLayoutCache();
  const current={entry:0,line:0};
  const shown=historyViewport(entries,current,80,8,layout);
  expect(shown.filter(row=>!row.heading).map(row=>row.entry)).toEqual([0,1,2,3]);
  const next=pageHistoryWindow(current,entries,80,8,1,layout);
  expect(next).toEqual({entry:4,line:0});
  expect(pageHistoryWindow(next,entries,80,8,-1,layout)).toEqual(current);
  const withMetadata=entries.map(e=>({...e,metadata:'model'}));
  const viewport=historyViewport(withMetadata,current,80,8,layout);
  const after=pageHistoryWindow(current,withMetadata,80,8,1,layout);
  expect(after.entry).toBeLessThanOrEqual(viewport.at(-1)!.entry+1);
  expect(after.entry).toBeGreaterThan(0);
});


it('uses the formatted line count and locates a match in the visible rich layout', () => {
  const entry: HistoryEntry = {id:'md',title:'Ocean',text:'## Heading\n\n**target**',format:'markdown'};
  const layout = createHistoryLayoutCache(100,10000,()=>'Heading\n\nrow 1\nrow 2\nrow 3\ntarget');
  expect(layout(entry,40).rows).toHaveLength(6);
  expect(historyMatchLine(entry,'target',40,2,layout)).toBe(4);
  expect(historyViewport([entry],{entry:0,line:4},40,2,layout).map(row=>row.text)).toEqual(['row 3','target']);
});
