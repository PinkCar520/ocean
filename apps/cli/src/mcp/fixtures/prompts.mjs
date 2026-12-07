import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ListPromptsRequestSchema, GetPromptRequestSchema } from '@modelcontextprotocol/sdk/types.js';
const server=new Server({name:'ocean-prompt-fixture',version:'1'},{capabilities:{prompts:{}}});
server.setRequestHandler(ListPromptsRequestSchema,async ({params})=>params?.cursor==='next'
  ? {prompts:[{name:'second',description:'Second prompt'}]}
  : {prompts:[{name:'review',description:'Review a file',arguments:[{name:'target',required:true}]}],nextCursor:'next'});
server.setRequestHandler(GetPromptRequestSchema,async ({params})=>({messages:[{role:'user',content:{type:'text',text:'Review '+params.arguments?.target}}]}));
await server.connect(new StdioServerTransport());
