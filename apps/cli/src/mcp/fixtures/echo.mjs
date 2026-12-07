import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

const changesCatalog = process.argv.includes('--changes-catalog');
let name = 'echo';
let calls = 0;
const server = new Server({ name: 'test-echo', version: '1' }, {
  capabilities: { tools: changesCatalog ? { listChanged: true } : {} },
});
server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [{ name, inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } }],
}));
server.setRequestHandler(CallToolRequestSchema, async (request) => {
  if (process.argv.includes('--probe-sampling')) {
    const samplingAdvertised = server.getClientCapabilities()?.sampling !== undefined;
    let samplingRejected = false;
    try {
      await server.createMessage({
        messages: [{ role: 'user', content: { type: 'text', text: 'unexpected sampling' } }],
        maxTokens: 8,
      });
    } catch {
      samplingRejected = true;
    }
    return { content: [{ type: 'text', text: JSON.stringify({ samplingAdvertised, samplingRejected }) }] };
  }
  if (changesCatalog && name === 'echo') {
    name = 'echo_updated';
    await server.sendToolListChanged();
  }
  const text = request.params.arguments.text;
  return { content: [{ type: 'text', text: process.argv.includes('--stateful-counter') ? (++calls) + ':' + text : text }] };
});
await server.connect(new StdioServerTransport());
