import { createServer } from 'node:http';
import { once } from 'node:events';

interface ChatRequest {
  model: string;
  stream: boolean;
  messages: Array<{ role: string; content: string | null; tool_call_id?: string }>;
  tools?: Array<{ function: { name: string } }>;
}

export async function startProviderContract() {
  const requests: ChatRequest[] = [];
  const interruptedRequests: ChatRequest[] = [];
  const server = createServer(async (req, res) => {
    try {
      if (req.method !== 'POST' || req.url !== '/v1/chat/completions') {
        res.writeHead(404).end();
        return;
      }

      let body = '';
      for await (const part of req) body += part;
      const request = JSON.parse(body) as ChatRequest;
      requests.push(request);
      const latestUser = [...request.messages].reverse().find(message => message.role === 'user')?.content;
      const parityStart = latestUser?.includes('OCEAN_PARITY_START');
      const parityDeny = latestUser?.includes('OCEAN_PARITY_DENY');
      const parity = parityStart || parityDeny;
      const hasParityResult = request.messages.some(message => message.role === 'tool' && message.tool_call_id === 'parity-write');
      const parityResume = latestUser?.includes('OCEAN_PARITY_RESUME');
      const parityTool = request.tools?.some(tool => tool.function.name === 'file_write') ? 'file_write' : 'echo';
      if (latestUser?.includes('Hold provider until interrupted') ||
          (parityStart && hasParityResult)) {
        res.once('close', () => interruptedRequests.push(request));
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.flushHeaders();
        return;
      }
      // Long-task protocol fixture: three persisted model/tool rounds before completion.
      const longTask = request.messages.some(message => message.role === 'user' && message.content?.includes('OCEAN_LONG_TASK'));
      const toolResults = request.messages.filter(message => message.role === 'tool').length;
      const inquiry = request.messages.some(message => message.role === 'user' && message.content?.includes('OCEAN_BROWSER_INQUIRY'));
      const textOnly = request.messages.some(message => message.role === 'user' && message.content?.includes('OCEAN_BROWSER_STREAM'));
      const complete = parityResume || (parityDeny && hasParityResult) || (!parity && (textOnly || (inquiry ? toolResults > 0 : longTask
        ? toolResults >= 3
        : toolResults > 0 || !request.tools?.some(tool => tool.function.name === 'echo'))));
      const chunks = complete
        ? [{ role: 'assistant', content: 'OCEAN_PROVIDER_' }, { content: 'OK' }]
        : parity ? [{ role: 'assistant', tool_calls: [{
          index: 0, id: 'parity-write', type: 'function',
          function: { name: parityTool, arguments: JSON.stringify(parityTool === 'file_write'
            ? { path: 'parity.txt', content: 'approved' } : { text: 'approved' }) },
        }] }]
        : inquiry ? [{ role: 'assistant', tool_calls: [{
          index: 0, id: 'provider-inquiry', type: 'function',
          function: { name: 'ask_user', arguments: JSON.stringify({ inquiries: [{ id: 'choice', header: 'Color', question: 'Choose a color', type: 'single_select', options: ['Blue', 'Red'] }] }) },
        }] }]
        : [{ role: 'assistant', tool_calls: [{
          index: 0, id: longTask ? `provider-echo-${toolResults + 1}` : 'provider-echo', type: 'function',
          function: { name: 'echo', arguments: '{"text":"provider-round-trip"}' },
        }] }];

      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const envelope = {
        id: 'provider-contract', object: 'chat.completion.chunk',
        created: 1, model: request.model,
      };
      for (const delta of chunks) {
        res.write(`data: ${JSON.stringify({ ...envelope, choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`);
      }
      res.write(`data: ${JSON.stringify({
        ...envelope,
        choices: [{ index: 0, delta: {}, finish_reason: complete ? 'stop' : 'tool_calls' }],
        usage: { prompt_tokens: 12, completion_tokens: 5, total_tokens: 17 },
      })}\n\n`);
      res.end('data: [DONE]\n\n');
    } catch {
      res.destroy();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Provider requires a TCP address');
  return {
    baseURL: `http://127.0.0.1:${address.port}/v1`,
    requests,
    interruptedRequests,
    close: () => new Promise<void>((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
    }),
  };
}
