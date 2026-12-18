import type { DeepImmutable, Permutations } from '../../../apps/cli/src/types/utils.js';
import type { QuerySource } from '../../../apps/cli/src/constants/querySource.js';
import type { NotebookCell, NotebookContent, NotebookCellSource } from '../../../packages/local-tools/src/types/notebook.js';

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

import type { ObservedToolProgressData, ShellProgress, MCPProgress } from '../../../apps/cli/src/types/tools.js';
import type { ProgressMessage, SystemCompactBoundaryMessage, UserMessage } from '../../../apps/cli/src/types/message.js';
const shell: ShellProgress = { type: 'bash_progress', output: 'ok', fullOutput: 'ok', elapsedTimeSeconds: 1, totalLines: 1 };
const mcp: MCPProgress = { type: 'mcp_progress', status: 'progress', serverName: 'test', toolName: 'tool', progress: 1, total: 3 };
const progress: ProgressMessage<ObservedToolProgressData> = { type: 'progress', uuid: 'message-id', timestamp: '2026-12-12T00:00:00Z', toolUseID: 'child', parentToolUseID: 'parent', data: shell };
// @ts-expect-error shell progress requires elapsedTimeSeconds and totalLines
const invalidShell: ShellProgress = { type: 'bash_progress', output: 'ok', fullOutput: 'ok' };
// @ts-expect-error MCP producer has no such status
const invalidMcp: MCPProgress = { type: 'mcp_progress', status: 'unknown', serverName: 'test', toolName: 'tool' };
// @ts-expect-error hook events are not observed tool progress
const invalidProgress: ObservedToolProgressData = { type: 'hook_progress' };
const boundary: SystemCompactBoundaryMessage = { type:'system', subtype:'compact_boundary', uuid:'boundary', timestamp:'2026-12-12T00:00:00Z', content:'compacted', isMeta:false, level:'info', compactMetadata:{trigger:'auto',preTokens:100} };
const user: UserMessage<{type:'text';text:string}> = { type:'user', uuid:'user', timestamp:'2026-12-12T00:00:00Z', message:{role:'user',content:[{type:'text',text:'hello'}]} };
// @ts-expect-error cannot substitute assistant role in user payload
const invalidUser: UserMessage = { type:'user', uuid:'user', timestamp:'now', message:{role:'assistant',content:'hello'} };
void [mcp,progress,boundary,user];
