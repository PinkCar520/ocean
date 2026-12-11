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
