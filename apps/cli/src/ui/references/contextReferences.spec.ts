import { expect, it, vi } from 'vitest';
import { activeReference, attachReferences, completeReference, completeReferenceAt, parseReferences, rankReferences, allowedReferenceTool, parseReferenceRange, referencePromptForHistory, attachMcpPrompt } from './contextReferences.js';
import type { PermissionPolicy } from '@ocean/local-tools/utils/permission-policy.js';

it('parses multiple quoted references, ignores email and ranks relative paths', () => {
  expect(parseReferences('mail a@b.com read @src/a.ts @"space dir/a.txt" @src/ @src/a.ts')).toEqual(['src/a.ts','space dir/a.txt','src/']);
  expect(activeReference('read @src/a')).toEqual({start:5,query:'src/a'});
  expect(activeReference('a@b.com')).toBeUndefined();
  expect(completeReference('read @sp', 'space dir/a.txt')).toBe('read @"space dir/a.txt" ');
  expect(rankReferences(['src/app.ts','src/utils/foo.ts','README.md'],'app')).toContain('src/app.ts');
  expect(rankReferences(['src/app.ts'],'src')).toContain('src/');
});
it('attaches actual text and directory listing and rejects oversized or nontext results', async () => {
  const read = vi.fn(async (name: string) => name === 'glob' ? {files:['a.ts']} : {content:'FIXTURE_TEXT'});
  expect(await attachReferences('read @a.ts @src/', read)).toContain('FIXTURE_TEXT');
  expect(read).toHaveBeenCalledWith('glob',{path:'src/',pattern:'**/*'});
  expect(await attachReferences('no reference', read)).toBe('no reference');
  await expect(attachReferences('@a.png', async () => ({kind:'image'}))).rejects.toThrow('Invalid reference image');
  await expect(attachReferences('@a', async () => ({content:'x'.repeat(50001)}))).rejects.toThrow('context budget');
});
it('never reads a denied or ask-gated path and respects hooks and policy drift', async () => {
  const execute = vi.fn(async () => ({data:{content:'text'}}));
  const gate = {execute, additionalPermission: vi.fn(async ():Promise<'ask'|undefined> => undefined)};
  const policy = {evaluate:vi.fn(()=>'allow'),getPolicyVersion:vi.fn(()=>'v1')} as unknown as PermissionPolicy;
  const hooks = {run:vi.fn(async ():Promise<{blocked:boolean}> => ({blocked:false}))};
  vi.mocked(policy.evaluate).mockReturnValue('deny');
  await expect(allowedReferenceTool('file_read',{path:'a'},{file_read:gate},policy,hooks)).rejects.toThrow('Read permission');
  vi.mocked(policy.evaluate).mockReturnValue('allow');
  gate.additionalPermission.mockResolvedValueOnce('ask');
  await expect(allowedReferenceTool('file_read',{path:'a'},{file_read:gate},policy,hooks)).rejects.toThrow('Read permission');
  hooks.run.mockResolvedValueOnce({blocked:true});
  await expect(allowedReferenceTool('file_read',{path:'a'},{file_read:gate},policy,hooks)).rejects.toThrow('hook');
  expect(execute).not.toHaveBeenCalled();
  expect(await allowedReferenceTool('file_read',{path:'a'},{file_read:gate},policy,hooks)).toEqual({content:'text'});
});

it('passes bounded one-based line ranges to the existing read adapter', async () => {
  expect(parseReferenceRange('src/a.ts#L10-20')).toEqual({path:'src/a.ts',offset:9,limit:11});
  expect(parseReferenceRange('src/a.ts#L1')).toEqual({path:'src/a.ts',offset:0,limit:1});
  for (const invalid of ['a#L0','a#L8-2','a#L1-1001','a#L99999999999999999']) expect(() => parseReferenceRange(invalid)).toThrow('Invalid');
  const read = vi.fn(async () => ({content:'selected lines'}));
  const prompt = 'review @src/a.ts#L10-20';
  const expanded = await attachReferences(prompt, read);
  expect(read).toHaveBeenCalledWith('file_read',{path:'src/a.ts',offset:9,limit:11});
  expect(expanded).toContain('selected lines');
  expect(referencePromptForHistory(expanded)).toBe(prompt);
  expect(referencePromptForHistory('ordinary text')).toBe('ordinary text');
});

it('maps validated image and notebook data into real AI SDK image parts', async () => {
  const base64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a81sAAAAASUVORK5CYII=';
  const image = {kind:'image',mediaType:'image/png',base64};
  const prompt = 'inspect @a.png @b.ipynb';
  const content = await attachReferences(prompt, async (_name, input) =>
    input.path === 'a.png' ? image : {kind:'notebook',cellCount:1,parts:[{type:'text',text:'NOTEBOOK_CELL'}, {type:'image',mediaType:image.mediaType,base64}]});
  expect(Array.isArray(content)).toBe(true);
  if (typeof content === 'string') throw Error('Expected multimodal prompt');
  expect(content.filter(p=>p.type==='image')).toEqual(Array.from({length:2},()=>({type:'image',image:'data:image/png;base64,'+base64,mediaType:'image/png'})));
  expect(content[0]).toMatchObject({type:'text',text:expect.stringContaining('NOTEBOOK_CELL')});
  expect(referencePromptForHistory(content)).toBe(prompt);
  await expect(attachReferences('@a.png',async()=>({...image,mediaType:'image/jpeg'}))).rejects.toThrow('Invalid reference image');
});

it('completes the whole reference token at the cursor without dropping following prompt text', () => {
  const input = 'read @src/old.ts and explain';
  const offset = 'read @src/o'.length;
  expect(activeReference(input, offset)).toEqual({start:5,query:'src/o'});
  expect(completeReferenceAt(input, 'src/new.ts', offset)).toEqual({
    value:'read @src/new.ts and explain', cursorOffset:'read @src/new.ts '.length,
  });
  const quoted = 'read @"space dir/old.txt" and explain';
  expect(completeReferenceAt(quoted, 'space dir/new.txt', 'read @"space dir/o'.length)).toEqual({
    value:'read @"space dir/new.txt" and explain', cursorOffset:'read @"space dir/new.txt" '.length,
  });
  expect(activeReference('mail a@b.com', 8)).toBeUndefined();
});


it('bounds image input before decoding and describes embedded binary MCP prompt resources',async()=>{
  await expect(attachReferences('@large.png',async()=>({kind:'image',mediaType:'image/png',base64:'A'.repeat(3*1024*1024)}))).rejects.toThrow('Invalid reference image');
  const output=attachMcpPrompt('/mcp__docs__review','/mcp__docs__review',{messages:[{role:'user',content:{type:'resource',resource:{uri:'doc://image',mimeType:'image/png',blob:'RAW_BINARY_MARKER'}}}]});
  expect(output).toContain('[Binary content: image/png]');
  expect(output).not.toContain('RAW_BINARY_MARKER');
  expect(referencePromptForHistory(output)).toBe('/mcp__docs__review');
});
