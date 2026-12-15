import { describe, it, expect } from 'vitest';
import { computeWheelStep, initWheelAccel, dragScrollDirection, modalPagerAction } from './ScrollKeybindingHandler.js';
const key={ctrl:false,meta:false,shift:false,upArrow:false,downArrow:false,home:false,end:false};
describe('reference scroll input algorithms',()=>{
  it('preserves composer modifiers and maps modal paging',()=>{
    expect(modalPagerAction('u',{...key,ctrl:true})).toBe('halfPageUp');
    expect(modalPagerAction('G',key)).toBe('bottom');
    expect(modalPagerAction('gG',key)).toBeNull();
    expect(modalPagerAction('u',{...key,meta:true})).toBeNull();
  });
  it('debounces a native direction reversal',()=>{
    const state=initWheelAccel();
    expect(computeWheelStep(state,1,100)).toBe(1);
    expect(computeWheelStep(state,-1,120)).toBe(0);
    expect(computeWheelStep(state,-1,140)).toBe(1);
  });
  it('rejects autoscroll without an active drag',()=>{
    expect(dragScrollDirection(null,2,10)).toBe(0);
    const sel={anchor:{row:0,col:0},focus:{row:11,col:0},isDragging:true,scrolledOffAbove:[],scrolledOffBelow:[],scrolledOffAboveSW:[],scrolledOffBelowSW:[]};
    expect(dragScrollDirection(sel,2,10)).toBe(0);
    expect(dragScrollDirection({...sel,anchor:{row:5,col:0}},2,10)).toBe(1);
  });
});
