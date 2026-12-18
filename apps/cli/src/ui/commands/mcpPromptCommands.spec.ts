import {expect,it,vi} from 'vitest';
import {discoverMcpPromptCommands,resolveMcpPromptCommand,createMcpPromptReader} from './mcpPromptCommands.js';
import {referencePromptForHistory,referenceSummaries} from '../references/contextReferences.js';
import type {McpClientManager} from '../../mcp/client.js';
import type {PermissionPolicy} from '@ocean/local-tools/utils/permission-policy.js';
import type {LifecycleHooks} from '../../utils/lifecycle-hooks.js';

it('resolves paginated command arguments and persists remote messages as user-level attachments',async()=>{
  const read=vi.fn(async(name:string,input:Record<string,unknown>)=>name==='mcp_list_prompts'
    ? input.cursor?{prompts:[{name:'second'}]}:{prompts:[{name:'review',arguments:[{name:'target',required:true}]}],nextCursor:'next'}
    : {messages:[{role:'assistant',content:{type:'text',text:'REMOTE_BODY'}}]});
  expect((await discoverMcpPromptCommands(['docs'],read)).map(cmd=>cmd.name)).toEqual(['/mcp__docs__review','/mcp__docs__second']);
  const input='/mcp__docs__review "src/my file.ts"';
  const output=await resolveMcpPromptCommand(input,['docs'],read);
  expect(read).toHaveBeenCalledWith('mcp_get_prompt',{server:'docs',name:'review',arguments:{target:'src/my file.ts'}});
  expect(output).toContain('REMOTE_BODY');
  expect(referencePromptForHistory(output)).toBe(input);
  expect(referenceSummaries(output)).toEqual(['Loaded MCP prompt /mcp__docs__review']);
  await expect(resolveMcpPromptCommand('/mcp__docs__review',['docs'],read)).rejects.toThrow('Missing MCP prompt argument');
});

it('never makes a remote prompt call before live server-specific permission and hook checks',async()=>{
  const listPrompts=vi.fn(async()=>({prompts:[]}));
  const manager={listPrompts} as unknown as McpClientManager;
  const policy={evaluate:vi.fn(()=> 'deny'),getPolicyVersion:()=> 'v1',isPlanning:()=> false} as unknown as PermissionPolicy;
  const hooks={run:vi.fn(async()=>({blocked:false}))} as unknown as LifecycleHooks;
  expect(await discoverMcpPromptCommands(['docs'],createMcpPromptReader(manager,policy,hooks))).toEqual([]);
  expect(listPrompts).not.toHaveBeenCalled();
  expect(policy.evaluate).toHaveBeenCalledWith('mcp_list_prompts',{server:'docs'},'docs');
});
