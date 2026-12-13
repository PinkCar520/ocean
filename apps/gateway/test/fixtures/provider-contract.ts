import { createServer } from 'node:http';
import { once } from 'node:events';

interface ChatRequest {
  model: string;
  stream: boolean;
  messages: Array<{ role: string; content: string | null; tool_call_id?: string; tool_calls?: Array<{ id: string }> }>;
  tools?: Array<{ function: { name: string } }>;
}

export async function startProviderContract() {
  const requests: ChatRequest[] = [];
  const interruptedRequests: ChatRequest[] = [];
  const droppedContinuations: ChatRequest[] = [];
  const droppedCompactions: ChatRequest[] = [];
  const server = createServer(async (req, res) => {
    try {
      if (req.method !== 'POST' || req.url !== '/v1/chat/completions') {
        res.writeHead(404).end();
        return;
      }

      let body = '';
      for await (const part of req) body += part;
      const request = JSON.parse(body) as ChatRequest;
      const user = [...request.messages].reverse().find(message => message.role === 'user')?.content;
      const holdFirst = user?.includes('OCEAN_RESUME_FIRST_REQUEST') &&
        !requests.some(previous => previous.messages.some(message => message.role === 'user' && message.content === user));
      const budgetRounds = user?.startsWith('OCEAN_BUDGET_ROUNDS:');
      const advertised = new Set(request.tools?.map(tool => tool.function.name));
      const budgetTool = advertised.has('Read') ? 'Read' : advertised.has('file_read') ? 'file_read' : 'echo';
      const budgetResults = request.messages.filter(message => message.role === 'tool' &&
        /^budget-round-[12]$/.test(message.tool_call_id ?? '')).length;
      const holdBudgetContinuation = budgetRounds && user?.includes('resume') && (budgetTool === 'Read' || budgetTool === 'file_read') &&
        budgetResults === 1 && !requests.some(previous => previous.messages.some(message => message.role === 'user' && message.content === user) &&
          previous.messages.some(message => message.tool_call_id === 'budget-round-1'));
      const retryProbe = user?.startsWith('OCEAN_PROVIDER_RETRY_PROBE:');
      const firstRetryProbe = retryProbe && !requests.some(previous => previous.messages.some(message => message.role === 'user' && message.content === user));
      requests.push(request);
      if (firstRetryProbe) {
        res.writeHead(503, { 'content-type': 'application/json', 'retry-after': '0' }).end(JSON.stringify({
          error: { type: 'server_error', message: 'PRIVATE_RETRY_RESPONSE_CANARY' },
        }));
        return;
      }
      const parityStart = user?.includes('OCEAN_PARITY_START');
      const parityDeny = user?.includes('OCEAN_PARITY_DENY');
      const parity = parityStart || parityDeny;
      const hasParityResult = request.messages.some(message => message.role === 'tool' && message.tool_call_id === 'parity-write');
      const parityResume = user?.includes('OCEAN_PARITY_RESUME');
      const parityTool = advertised.has('Write') ? 'Write' : advertised.has('file_write') ? 'file_write' : 'echo';
      if (holdFirst || holdBudgetContinuation || user?.includes('Hold provider until interrupted') ||
          (parityStart && hasParityResult)) {
        res.once('close', () => interruptedRequests.push(request));
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.flushHeaders();
        return;
      }
      // Long-task protocol fixture: three persisted model/tool rounds before completion.
      const longTask = request.messages.some(message => message.role === 'user' && message.content?.includes('OCEAN_LONG_TASK'));
      const results = request.messages.filter(message => message.role === 'tool');
      const toolResults = results.length;
      const summaryRequest = user?.startsWith('Summarize the completed tool rounds for task continuation.');
      const compactTask = user?.includes('OCEAN_COMPACT_TASK') || request.messages.some(message =>
        message.role === 'user' && message.content?.startsWith('OCEAN_COMPACT_TASK:'));
      const latestRound = compactTask
        ? Math.max(0, ...results.map(message => Number(message.tool_call_id?.match(/^provider-echo-([1-3])$/)?.[1] ?? 0)))
        : toolResults;
      const inquiry = request.messages.some(message => message.role === 'user' && message.content?.includes('OCEAN_BROWSER_INQUIRY'));
      if (inquiry && toolResults === 0 && (!advertised.has('AskUserQuestion') || advertised.has('ask_user')))
        throw new Error('Browser inquiry requires the canonical Core tool contract');
      if (toolResults > 0 && request.messages.some(m => m.role === 'user' && m.content?.includes('OCEAN_PROVIDER_BAD_REQUEST'))) {
        res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({
          error: { type: 'invalid_request_error', message: 'Invalid request after tool result' },
        }));
        return;
      }
      const promptHook = user?.startsWith('OCEAN_PROMPT_HOOK_FIXTURE:');
      const hookVerdict = user?.includes('OCEAN_HOOK_MALFORMED') ? 'not a verdict'
        : JSON.stringify({ ok: !user?.includes('OCEAN_HOOK_BLOCK'), reason: 'fixture veto' });
      const batch = user?.includes('OCEAN_HISTORY_BATCH_START');
      const textOnly = request.messages.some(message => message.role === 'user' && message.content?.includes('OCEAN_BROWSER_STREAM'));
      const dynamicSkill = user?.startsWith('OCEAN_DYNAMIC_SKILL: ') ? user.slice('OCEAN_DYNAMIC_SKILL: '.length) : undefined;
      const dynamicCatalog = 'Available registry Skills (metadata only; use activate_skill with exact name and revision):\n';
      const dynamicItem = dynamicSkill && toolResults === 0 ? (JSON.parse(request.messages.find(message => message.content?.startsWith(dynamicCatalog))?.content?.slice(dynamicCatalog.length) ?? '[]') as Array<{ name: string; revision: string }>).find(skill => skill.name === dynamicSkill) : undefined;
      if (dynamicSkill && toolResults === 0 && !dynamicItem) throw new Error('Missing registry catalog entry');
      const plan = request.messages.some(m => m.role === 'user' && m.content?.includes('OCEAN_BROWSER_PLAN'));
      const draftPath = plan && request.messages.map(m => m.content).join(' ').match(/ocean-plan:\/\/[a-f0-9]+\/plan\.md/)?.[0];
      const enterFirst = plan && request.messages.some(m => m.role === 'user' && m.content?.includes('OCEAN_BROWSER_PLAN_ENTRY'));
      const entering = enterFirst && toolResults === 0;
      if (entering && !advertised.has('EnterPlanMode')) throw Error('Expected interactive plan entry');
      const planRound = toolResults - Number(enterFirst);
      const planning = plan && !entering && planRound < 2;
      if (planning && (!draftPath || !advertised.has('Write') || !advertised.has('ExitPlanMode')))
        throw new Error('Expected private planning tools and a bound document');
      const complete = plan ? !entering && !planning : dynamicSkill ? toolResults >= 1 : (budgetRounds && budgetResults >= 2) || promptHook || summaryRequest || parityResume || (parityDeny && hasParityResult) || (!parity && (textOnly || (inquiry ? toolResults > 0 : (longTask || compactTask)
        ? latestRound >= 3
        : !budgetRounds && (toolResults > 0 || !request.tools?.some(tool => tool.function.name === 'echo')))));
      const chunks = entering ? [{ role: 'assistant', tool_calls: [{
        index: 0, id: 'provider-entry', type: 'function', function: { name: 'EnterPlanMode', arguments: '{}' },
      }] }] : planning ? [{ role: 'assistant', tool_calls: [{
        index: 0, id: planRound ? 'provider-review' : 'provider-draft', type: 'function',
        function: planRound ? { name: 'ExitPlanMode', arguments: '{}' }
          : { name: 'Write', arguments: JSON.stringify({ path: draftPath, content: 'Review the isolated fixture and verify its result.' }) },
      }] }] : promptHook
        ? [{ role: 'assistant', content: hookVerdict }]
        : summaryRequest
        ? [{ role: 'assistant', content: 'Earlier echo rounds completed; preserve the remaining result.' }]
        : complete
        ? [{ role: 'assistant', content: 'OCEAN_PROVIDER_' }, { content: 'OK' }]
        : dynamicItem ? [{ role: 'assistant', tool_calls: [{
          index: 0, id: 'dynamic-skill-activation', type: 'function',
          function: { name: 'activate_skill', arguments: JSON.stringify({ skill_name: dynamicItem.name, revision: dynamicItem.revision, args: '"two files"' }) },
        }] }]
        : budgetRounds ? [{ role: 'assistant', tool_calls: [{
          index: 0, id: 'budget-round-' + (budgetResults + 1), type: 'function',
          function: { name: budgetTool, arguments: JSON.stringify(budgetTool === 'Read' ? { file_path: 'note.txt' } : budgetTool === 'file_read'
            ? { path: 'note.txt' } : { text: 'budget-receipt' }) },
        }] }]
        : parity ? [{ role: 'assistant', tool_calls: [{
          index: 0, id: 'parity-write', type: 'function',
          function: { name: parityTool, arguments: JSON.stringify(parityTool === 'Write' || parityTool === 'file_write'
            ? { path: 'parity.txt', content: 'approved' } : { text: 'approved' }) },
        }] }]
        : batch ? [{ role: 'assistant', tool_calls: ['one', 'two'].map((text, index) => ({
          index, id: `history-echo-${text}`, type: 'function',
          function: { name: 'echo', arguments: JSON.stringify({ text }) },
        })) }]
        : inquiry ? [{ role: 'assistant', tool_calls: [{
          index: 0, id: 'provider-inquiry', type: 'function',
          function: { name: 'AskUserQuestion', arguments: JSON.stringify({ questions: [{ header: 'Color', question: 'Choose a color', multiSelect: false, options: [{ label: 'Blue', description: 'Choose blue' }, { label: 'Red', description: 'Choose red' }] }] }) },
        }] }]
        : [{ role: 'assistant', tool_calls: [{
          index: 0, id: (longTask || compactTask) ? `provider-echo-${latestRound + 1}` : 'provider-echo', type: 'function',
          function: { name: 'echo', arguments: '{"text":"provider-round-trip"}' },
        }] }];

      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const envelope = {
        id: 'provider-contract', object: 'chat.completion.chunk',
        created: 1, model: request.model,
      };
      const dropAfterTool = toolResults > 0 && droppedContinuations.length === 0 &&
        request.messages.some(m => m.role === 'user' && m.content?.includes('OCEAN_TRANSPORT_RETRY'));
      const dropAfterCompaction = compactTask && latestRound === 3 && droppedCompactions.length === 0;
      if (dropAfterTool || dropAfterCompaction) {
        (dropAfterCompaction ? droppedCompactions : droppedContinuations).push(request);
        // Send a valid SSE delta, then close the connection before the finish
        // frame. This is a failed stream, not an HTTP status or user cancel.
        res.write(`data: ${JSON.stringify({
          ...envelope, choices: [{ index: 0, delta: { role: 'assistant', content: 'partial' }, finish_reason: null }],
        })}\n\n`);
        setTimeout(() => res.destroy(), 25);
        return;
      }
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
    droppedContinuations,
    droppedCompactions,
    close: () => new Promise<void>((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
    }),
  };
}
