import { expect, it } from 'vitest';
import { buildStructuredToolDiff } from '@ocean/local-tools/tools/structuredToolDiff.js';
import { specializedToolResult, liveShellLines } from '../ui/conversation/ToolCallDisplay.js';

it('uses actual line coordinates and retains nearby context for separated replacements', () => {
  const before = Array.from({length: 24}, (_, i) => 'line ' + (i + 1)).join('\n') + '\n';
  const after = before.replace('line 2\n', 'changed\n').replace('line 22\n', 'last\n');
  const diff = buildStructuredToolDiff(before, after);
  expect(diff).toMatchObject({ status: 'ready', added: 2, removed: 2 });
  if (diff.status !== 'ready') throw Error('missing diff');
  expect(diff.rows).toEqual(expect.arrayContaining([{kind:'deletion',oldLine:22,text:'line 22'},{kind:'addition',newLine:22,text:'last'}]));
  expect(diff.rows.some(r => r.oldLine === 12)).toBe(false);
  const rendered = specializedToolResult({id:'x',name:'file_edit',args:{old_string:'wrong',new_string:'wrong'}}, {data:{replaced:true},ui:{props:{structuredDiff:diff}}}, true);
  expect(rendered?.some(r => r.text.includes('22') && r.text.includes('last'))).toBe(true);
  expect(rendered?.some(r => r.text.includes('wrong'))).toBe(false);
});
it('reports no-op and bounded computation honestly and preserves EOF evidence', () => {
  expect(buildStructuredToolDiff('a','a')).toMatchObject({status:'ready',added:0,removed:0,rows:[]});
  expect(buildStructuredToolDiff('a','a\n')).toMatchObject({status:'ready',added:1,removed:1,rows:[{text:'a [no newline at EOF]'},{text:'a'}]});
  expect(buildStructuredToolDiff('x'.repeat(600000),'y')).toMatchObject({status:'unavailable'});
});
it('renders actual bounded shell output safely', () => {
  const result = liveShellLines({stdout:'one\ntwo\nthree\nfour\nfive\nsix\n',stderr:'\x1b[31mwarning',bytes:42,elapsedMs:1200,truncated:false});
  expect(result.map(r=>r.text)).not.toContain('one');
  expect(result[0]?.text).toContain('42 bytes');
  expect(result.at(-1)?.text).not.toContain('\x1b');
});
