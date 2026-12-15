import { describe,it,expect } from 'vitest';
import { filterForBriefTool,dropTextInBriefTurns,computeSliceStart,type SliceAnchor } from './Messages.js';

describe('Messages reference algorithms',()=>{
  it('keeps a brief tool result only for its matching tool use',()=>{
    const rows=[
      {type:'user',message:{content:[{type:'text'}]}},
      {type:'assistant',message:{content:[{type:'text'}]}},
      {type:'assistant',message:{content:[{type:'tool_use',name:'Brief',id:'one'}]}},
      {type:'user',message:{content:[{type:'tool_result',tool_use_id:'one'}]}},
      {type:'user',message:{content:[{type:'tool_result',tool_use_id:'other'}]}},
    ];
    expect(filterForBriefTool(rows,['Brief'])).toEqual([rows[0],rows[2],rows[3]]);
  });
  it('drops redundant text only in a turn that includes brief output',()=>{
    const rows=[
      {type:'user',message:{content:[{type:'text'}]}},
      {type:'assistant',message:{content:[{type:'text'}]}},
      {type:'assistant',message:{content:[{type:'tool_use',name:'Brief'}]}},
      {type:'user',message:{content:[{type:'text'}]}},
      {type:'assistant',message:{content:[{type:'text'}]}},
    ];
    expect(dropTextInBriefTurns(rows,['Brief'])).toEqual([rows[0],rows[2],rows[3],rows[4]]);
  });
  it('retains the reference cap anchor after prepending messages',()=>{
    const rows=Array.from({length:300},(_,i)=>({uuid:String(i)}));
    const anchor:{current:SliceAnchor}={current:null};
    expect(computeSliceStart(rows,anchor)).toBe(100);
    expect(computeSliceStart([{uuid:'earlier'},...rows],anchor)).toBe(101);
  });
});
