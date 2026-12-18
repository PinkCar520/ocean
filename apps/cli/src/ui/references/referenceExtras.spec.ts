import { expect, it, vi } from 'vitest';
import { agentReferenceSuggestions, mcpReferenceSuggestions, resolveExtraReference, rankExtraReferences, unifiedReferenceSuggestions, projectMcpResourceContents } from './referenceExtras.js';
import { attachReferences, allowedReferenceTool, referenceSummaries } from './contextReferences.js';
import type { PermissionPolicy } from '@ocean/local-tools/utils/permission-policy.js';

it('uses agent metadata from the live catalog without reading it as a file or granting execution', async () => {
  const agents = [{name:'reviewer',description:'Review changes'}];
  const read = vi.fn();
  const resolve = (path: string) => resolveExtraReference(path, () => agents, [], read);
  expect(rankExtraReferences(agentReferenceSuggestions(agents),'review')).toMatchObject([{path:'reviewer (agent)'}]);
  const content = await attachReferences('use @"reviewer (agent)"', read, resolve);
  expect(content).toContain('"agentType":"reviewer"');
  expect(referenceSummaries(content)).toEqual(['Referenced agent reviewer (agent)']);
  expect(read).not.toHaveBeenCalled();
  await expect(resolve('unknown (agent)')).rejects.toThrow('Unknown agent');
});

it('only reads MCP resources listed through the authorized adapter and keeps colon-containing URIs', async () => {
  const read = vi.fn(async (name: string) => name === 'mcp_list_resources'
    ? {resources:[{uri:'doc://a:b',name:'Manual'}]}
    : {contents:[{uri:'doc://a:b',text:'RESOURCE_BODY'}]});
  const catalog = await mcpReferenceSuggestions(['docs'], read);
  expect(catalog).toMatchObject([{path:'docs:doc://a:b',kind:'mcp_resource'}]);
  const content = await attachReferences('read @docs:doc://a:b', read,
    path => resolveExtraReference(path, () => [], ['docs'], read));
  expect(content).toContain('RESOURCE_BODY');
  expect(read).toHaveBeenCalledWith('mcp_read_resource',{server:'docs',uri:'doc://a:b'});
  await expect(resolveExtraReference('docs:doc://unknown', () => [], ['docs'], read)).rejects.toThrow('not found');
});

it('fails closed before MCP resource discovery/read when server-specific permission is not allow', async () => {
  const execute = vi.fn(async () => ({resources:[]}));
  const policy = {evaluate:vi.fn(()=>'deny'), getPolicyVersion:()=> 'v1'} as unknown as PermissionPolicy;
  const hooks = {run:vi.fn(async () => ({blocked:false}))};
  await expect(allowedReferenceTool('mcp_list_resources',{server:'docs'}, {mcp_list_resources:{execute}},policy,hooks)).rejects.toThrow('permission');
  expect(policy.evaluate).toHaveBeenCalledWith('mcp_list_resources',{server:'docs'},'docs');
  expect(execute).not.toHaveBeenCalled();
  expect(await mcpReferenceSuggestions(['docs'],async()=>{throw Error('denied')})).toEqual([]);
});


it('interleaves Fuse-ranked extras with Nucleo files and caps the unified list',()=>{
  const files=Array.from({length:20},(_,i)=>({path:'src/review'+i+'.ts',score:0.7+i/100}));
  const extras=agentReferenceSuggestions([{name:'reviewer',description:'Review changes'}]);
  const result=unifiedReferenceSuggestions(files,extras,'reviewer');
  expect(result).toHaveLength(15);
  expect(result[0]).toMatchObject({path:'reviewer (agent)',kind:'agent'});
  expect(unifiedReferenceSuggestions([{path:'reviewer (agent)',score:0}],extras,'reviewer'))
    .toMatchObject([{path:'reviewer (agent)',kind:'agent'}]);
  expect(unifiedReferenceSuggestions([],extras,'revewer')).toMatchObject([{kind:'agent'}]);
});


it('projects text and binary MCP resource content without forwarding raw bytes or inventing tool receipts',async()=>{
  const read=vi.fn(async(name:string)=>name==='mcp_list_resources'
    ? {resources:[{uri:'doc://mixed',name:'Mixed'}]}
    : {contents:[{uri:'doc://mixed',text:'VISIBLE_TEXT'},{uri:'doc://image',mimeType:'image/png',blob:'RAW_BINARY_MARKER'}]});
  const prompt='inspect @docs:doc://mixed';
  const content=await attachReferences(prompt,read,path=>resolveExtraReference(path,()=>[],['docs'],read));
  expect(content).toContain('VISIBLE_TEXT');
  expect(content).toContain('[Binary content: image/png]');
  expect(content).not.toContain('RAW_BINARY_MARKER');
  expect(projectMcpResourceContents({contents:[]})).toEqual([{kind:'empty',text:'(No content)'}]);
  expect(()=>projectMcpResourceContents({truncated:true,preview:'raw'})).toThrow('truncated');
});
