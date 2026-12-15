import { expect, it } from 'vitest';
import { formatHistoryMarkdown } from './Markdown.js';
import { stringWidth, stripAnsi } from './format.js';
import { createHistoryLayoutCache, historyViewport } from '../conversation/historyNavigation.js';

it('shares Markdown formatting and table width rules without exposing raw syntax',()=>{
  const source='## Result\n\n**bold answer**\n\n| Name | Result |\n| --- | --- |\n| Alpha | Passed |\n\n```ts\nconst n = 1;\n```';
  const formatted=stripAnsi(formatHistoryMarkdown(source,60));
  expect(formatted).toContain('Result');
  expect(formatted).toContain('bold answer');
  expect(formatted).not.toContain('**bold answer**');
  expect(formatted).toContain('┌');
  expect(formatted).toContain('const n = 1;');
  const entry={title:'Ocean',text:source,format:'markdown' as const};
  const layout=createHistoryLayoutCache(8000,512000,(item,width)=>formatHistoryMarkdown(item.text,width));
  const rows=historyViewport([entry],{entry:0,line:0},20,5,layout);
  expect(rows).toHaveLength(5);
  expect(rows.every(row=>stringWidth(row.text)<=20)).toBe(true);
});

it('retains text-only output and flattens hyperlink control sequences',()=>{
  expect(formatHistoryMarkdown('ordinary text',80)).toBe('ordinary text');
  expect(formatHistoryMarkdown('[docs](https://example.com)',80)).not.toContain('\x1b]');
});
