import type { DeepImmutable, Permutations } from './types/utils.js';
import type { QuerySource } from './constants/querySource.js';
import type { NotebookCell, NotebookContent, NotebookCellSource } from './types/notebook.js';

declare const state: DeepImmutable<{
  nested: { values: string[] };
  tuple: [number, { ok: boolean }];
  callback: (value: string) => number;
  map: Map<string, { count: number }>;
  set: Set<{ name: string }>;
}>;
const callable: number = state.callback('x');
// @ts-expect-error nested readonly array
state.nested.values.push('x');
// @ts-expect-error nested readonly tuple member
state.tuple[1].ok = false;
// @ts-expect-error readonly map
state.map.set('x', { count: 0 });
// @ts-expect-error map values are readonly
state.map.get('x')!.count++;
// @ts-expect-error readonly set
state.set.add({ name: 'x' });
const a: Permutations<'a' | 'b'> = ['a', 'b'];
const b: Permutations<'a' | 'b'> = ['b', 'a'];
const empty: Permutations<never> = [];
// @ts-expect-error missing member
const missing: Permutations<'a' | 'b'> = ['a'];
// @ts-expect-error duplicate member
const duplicate: Permutations<'a' | 'b'> = ['a', 'a'];
const sources: QuerySource[] = ['sdk', 'compact', 'agent:builtin:fork', 'repl_main_thread:outputStyle:Learning'];
// @ts-expect-error unobserved source must not be silently accepted
const invalid: QuerySource = 'unknown-source';
const cell: NotebookCell = { cell_type:'code', metadata:{}, source:['print(1)'], execution_count:null, outputs:[] };
cell.cell_type = 'markdown';
const notebook: NotebookContent = { cells:[cell], metadata:{language_info:{name:'python'}}, nbformat:4, nbformat_minor:5 };
const result: NotebookCellSource = { cellType:'code', cell_id:'cell-0', source:'print(1)', outputs:[{output_type:'stream',text:'1'}] };
void [callable,a,b,empty,sources,notebook,result];
