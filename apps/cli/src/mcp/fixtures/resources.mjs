import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ListResourceTemplatesRequestSchema, ReadResourceRequestSchema, ListPromptsRequestSchema, GetPromptRequestSchema } from '@modelcontextprotocol/sdk/types.js';

const server = new Server({ name: 'ocean-resource-fixture', version: '1' }, { capabilities: { resources: {}, prompts: {} } });
server.setRequestHandler(ListResourceTemplatesRequestSchema, async ({ params }) => {
  if (params?.cursor === 'next') {
    return { resourceTemplates: [{ name: 'Archived documents', uriTemplate: 'fixture://archive/{id}' }] };
  }
  return { resourceTemplates: [{ name: 'Documents', uriTemplate: 'fixture://docs/{id}' }], nextCursor: 'next' };
});
server.setRequestHandler(ReadResourceRequestSchema, async ({ params }) => ({
  contents: [{ uri: params.uri, text: 'Fixture document' }],
}));
server.setRequestHandler(ListPromptsRequestSchema, async ({ params }) => params?.cursor === 'next'
  ? { prompts: [{ name: 'archive' }] }
  : { prompts: [{ name: 'review', arguments: [{ name: 'target' }] }], nextCursor: 'next' });
server.setRequestHandler(GetPromptRequestSchema, async ({ params }) => ({
  messages: [{ role: 'user', content: { type: 'text', text: 'Review ' + (params.arguments?.target ?? 'document') } }],
}));
await server.connect(new StdioServerTransport());
