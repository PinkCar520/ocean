import {describe,it,expect} from 'vitest';
import {computeSliceStart,type SliceAnchor} from './nativeMessageWindow.js';
describe('reference native render cap',()=>{
 const rows=Array.from({length:1000},(_,i)=>({uuid:String(i)}));
 it('advances in 50-row steps after the 200-row budget',()=>{
   const anchor:{current:SliceAnchor}={current:null};
   expect(computeSliceStart(rows.slice(0,250),anchor)).toBe(0);
   expect(computeSliceStart(rows.slice(0,251),anchor)).toBe(51);
   expect(computeSliceStart(rows.slice(0,300),anchor)).toBe(51);
   expect(computeSliceStart(rows.slice(0,302),anchor)).toBe(102);
 });
 it('recovers from replaced and cleared transcripts',()=>{
   const anchor:{current:SliceAnchor}={current:null};
   expect(computeSliceStart(rows,anchor)).toBe(800);
   expect(computeSliceStart(rows.slice(900),anchor)).toBe(0);
   expect(computeSliceStart([],anchor)).toBe(0);
   expect(anchor.current).toBeNull();
 });
});
