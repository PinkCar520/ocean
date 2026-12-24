import { cliTestArgs } from './cliTestArgs.js';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { SessionStore } from '../utils/session-store.js';


const run = promisify(execFile);
const summary = { goal: 'Retain the closed first step', constraints: [], fileChanges: [],
  failedTests: [], completedTools: ['read-0'], pendingWork: [] };

it('compacts closed steps in a single default Core turn and reuses the saved summary in a fresh process', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-core-compaction-'));
  const home = join(root, 'home');
  const workspace = join(root, 'workspace');
  const calls: Array<{ role: string; content: string; tool_call_id?: string }[]> = [];
  const summaries: string[] = [];
  const telemetry: any[] = [];
  let modelSteps = 0;
  const server = createServer(async (req, res) => {
    try {
      if (req.method === 'POST' && req.url === '/v1/traces') {
        let raw = '';
        for await (const part of req) raw += part;
        const decoded = JSON.parse(raw);
        telemetry.push(...decoded.resourceSpans.flatMap((r: any) => r.scopeSpans.flatMap((s: any) => s.spans)));
        res.writeHead(200, { 'content-type': 'application/json' }).end('{}');
        return;
      }
      if (req.method !== 'POST' || req.url !== '/v1/chat/completions') {
        res.writeHead(404).end();
        return;
      }
      let body = '';
      for await (const part of req) body += part;
      const { messages, model, stream } = JSON.parse(body);
      const base = { id: 'compaction-fixture', model, created: 1 };
      if (messages[0]?.content?.startsWith('Summarize conversation data')) {
        summaries.push(messages[1].content);
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
          ...base, object: 'chat.completion',
          choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(summary) } }],
          usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
        }));
        return;
      }
      calls.push(messages);
      const step = modelSteps++;
      const tool = step < 3;
      const delta = tool ? {
        role: 'assistant', content: `transcript step ${step}: ` + ' detail'.repeat(8100),
        tool_calls: [{ index: 0, id: `read-${step}`, type: 'function',
          function: { name: 'Read', arguments: JSON.stringify({ file_path: 'fixture.txt' }) } }],
      } : { role: 'assistant', content: 'DONE' };
      if (!stream) throw new Error('Default CLI should use a streaming model request');
      const chunk = (delta: object, finish_reason: string | null) =>
        `data: ${JSON.stringify({ ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
      res.writeHead(200, { 'content-type': 'text/event-stream' })
        .end(chunk(delta, null) + chunk({}, tool ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n');
    } catch {
      res.destroy();
    }
  });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected local fixture');
    await mkdir(workspace);
    await mkdir(home);
    await writeFile(join(workspace, 'fixture.txt'), 'fixture');
    const args = [...cliTestArgs(), '-p', '--output-format', 'json', '--workspace', workspace,
      '--user', 'compaction-test', '--model', 'compaction-fixture', '--tools', 'file_read', '--setting-sources', ''];
    const env = { ...process.env, HOME: home, USERPROFILE: home, OCEAN_AGENT_CORE: '',
      // Pin the previous 24K proactive threshold in the fixture, not production.
      // The current 200K fallback window would never compact these three steps.
      OCEAN_AUTO_COMPACT_WINDOW: '57000', OCEAN_DISABLE_AUTO_COMPACT: '',
      OCEAN_DEBUG_LOG_LEVEL: 'debug', OCEAN_ENABLE_TELEMETRY: 'true', OTEL_SDK_DISABLED: 'false', OTEL_TRACES_EXPORTER: 'otlp',
      OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: `http://127.0.0.1:${address.port}/v1/traces`,
      OTEL_EXPORTER_OTLP_COMPRESSION: 'none', OTEL_EXPORTER_OTLP_TRACES_COMPRESSION: 'none',
      OCEAN_API_KEY: 'fixture', OCEAN_GATEWAY_URL: 'http://127.0.0.1:1',
      DEFAULT_AI_PROVIDER: 'local', LOCAL_API_KEY: 'fixture',
      LOCAL_BASE_URL: `http://127.0.0.1:${address.port}/v1`, LOCAL_MODEL: 'compaction-fixture' };
    let executions = 0;
    const diagnosticPath = (index: number) => join(root, `diagnostic-${index}.jsonl`);
    const execute = async (...extra: string[]) => {
      const processResult = run(process.execPath, [...args, '--debug-file', diagnosticPath(++executions), ...extra], { cwd: workspace, env, timeout: 14000 });
      processResult.child.stdin?.end();
      return JSON.parse((await processResult).stdout);
    };
    const first = await execute('read the fixture in three stages');
    expect(first).toMatchObject({ status: 'succeeded', sessionId: expect.any(String) });
    const sessionPath = join(home, '.ocean', 'sessions', `${first.sessionId}.json`);
    const sessions = new SessionStore(join(home, '.ocean', 'sessions'));
    const saved = await sessions.loadPersisted(first.sessionId, workspace);
    expect(saved.compaction).toMatchObject({ covered: 3, summary: JSON.stringify(summary) });
    expect(saved.messages.map((m: { role: string }) => m.role))
      .toEqual(['user', 'assistant', 'tool', 'assistant', 'tool', 'assistant', 'tool', 'assistant']);
    expect(summaries).toHaveLength(1);
    expect(summaries[0]).toContain('read-0');
    // The native Core path must preserve UI for durable replay, but not send
    // it to the model, even on summary generation and process restart.
    expect(JSON.stringify(saved.messages.filter(m => m.role === 'tool'))).toContain('"uiType":"file_preview"');
    expect(summaries[0]).not.toContain('"uiType"');
    for (const request of calls) {
      for (const message of request.filter(m => m.role === 'tool')) {
        const wire = typeof message.content === 'string' ? message.content : JSON.stringify(message.content);
        expect(wire).not.toContain('"uiType"');
        expect(wire).toContain('fixture');
      }
    }
    expect(calls[3].filter(m => m.role === 'tool').map(m => m.tool_call_id)).toEqual(['read-1', 'read-2']);

    // Simulate persisted, bounded metadata written by the existing task plan
    // and worktree helpers. The CLI must load it in the new process.
    await writeFile(sessionPath, JSON.stringify({
      ...JSON.parse(await readFile(sessionPath, 'utf8')),
      plan: { revision: 1, mode: 'plan', todo: { version: 1, source: 'model', revision: 0, toolCallsSinceUpdate: 0, closed: false, steps: [{ id: 'step-1', title: 'Persisted plan fixture', dependsOn: [], doneWhen: { kind: 'manual' }, status: 'pending' }] } },
      worktree: { path: workspace, branch: 'persisted-branch-fixture' },
      subagent: { parentSessionId: 'fixture-parent', toolCallId: 'fixture-child', agent: 'reader', inputDigest: 'fixture', status: 'unknown' },
    }), { mode: 0o600 });
    // Child transcripts are not root sessions. Exercise the rejection first,
    // then restore the valid root fixture for the compaction recovery.
    await expect(execute('--resume', first.sessionId, 'continue from saved context')).rejects.toThrow('Cannot resume a child agent as a root session');
    const rootRecord = JSON.parse(await readFile(sessionPath, 'utf8'));
    delete rootRecord.subagent;
    await writeFile(sessionPath, JSON.stringify(rootRecord), { mode: 0o600 });
    const resumed = await execute('--resume', first.sessionId, 'continue from saved context');
    expect(resumed).toMatchObject({ status: 'succeeded', sessionId: first.sessionId, text: 'DONE' });
    expect(calls).toHaveLength(5);
    expect(summaries).toHaveLength(1);
    expect(calls[4].some(m => m.content?.includes('Retain the closed first step'))).toBe(true);
    expect(calls[4].filter(m => m.role === 'tool').map(m => m.tool_call_id)).toEqual(['read-1', 'read-2']);
    expect(JSON.stringify(calls[4].filter(m => m.role === 'tool'))).not.toContain('uiType');
    const state = calls[4].filter(m => m.role !== 'system').map(m => JSON.stringify(m.content)).join(' ');
    expect(state).toContain('Persisted plan fixture');
    expect(state).toContain('persisted-branch-fixture');
    expect(state).not.toContain('fixture-child');
    expect(calls[4].filter(m => m.role === 'system').map(m => JSON.stringify(m.content)).join(' ')).not.toContain('Persisted plan fixture');
    const savedAgain = await sessions.loadPersisted(first.sessionId, workspace);
    expect(savedAgain.compaction).toEqual(saved.compaction);
    expect(JSON.stringify(savedAgain.messages)).not.toContain('Persisted plan fixture');
    expect(savedAgain.subagent).toBeUndefined();

    const attr = (span: any, key: string) => {
      const v = span.attributes?.find((a: any) => a.key === key)?.value;
      return v?.stringValue ?? (v?.intValue === undefined ? v?.boolValue : Number(v.intValue));
    };
    const compactSpans = telemetry.filter(s => s.name === 'ocean.context.compact');
    const summarized = compactSpans.find(s => attr(s, 'ocean.context.strategy') === 'summary');
    expect(summarized).toBeDefined();
    expect(attr(summarized, 'ocean.context.before_tokens_estimate')).toBeGreaterThan(attr(summarized, 'ocean.context.after_tokens_estimate'));
    expect(attr(summarized, 'ocean.context.after_tokens_estimate')).toBeLessThan(attr(summarized, 'ocean.context.budget_tokens'));
    const summaryCalls = telemetry.filter(s => s.name === 'ocean.context.summarize');
    expect(summaryCalls).toHaveLength(1);
    expect(summaryCalls[0].parentSpanId).toBe(summarized.spanId);
    expect(summaryCalls[0].traceId).toBe(summarized.traceId);
    expect(attr(summaryCalls[0], 'gen_ai.usage.input_tokens')).toBe(100);
    expect(attr(summaryCalls[0], 'gen_ai.usage.output_tokens')).toBe(20);
    expect(compactSpans.some(s => attr(s, 'ocean.context.strategy') === 'cached' && attr(s, 'ocean.context.cached') === true)).toBe(true);
    // The first and resumed CLI processes must produce independently usable
    // evidence for the same durable session; cached context must not claim a
    // second summary API request.
    const readDiagnostics = async (index: number) => (await readFile(diagnosticPath(index), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    const initialRows = await readDiagnostics(1), resumedRows = await readDiagnostics(3);
    const localCompact = initialRows.find(row => row.event === 'trace.span' && row.name === 'ocean.context.compact' && row.attributes['ocean.context.strategy'] === 'summary');
    expect(localCompact).toMatchObject({ traceId: summarized.traceId, spanId: summarized.spanId, diagnosticScope: expect.stringMatching(/^[a-f0-9]{64}$/) });
    expect(localCompact.attributes['ocean.context.before_tokens_estimate']).toBeGreaterThan(localCompact.attributes['ocean.context.after_tokens_estimate']);
    const summaryRequest = initialRows.filter(row => row.event === 'provider.request' && row.purpose === 'summary');
    expect(summaryRequest).toHaveLength(1);
    expect(summaryRequest[0]).toMatchObject({ traceId: summaryCalls[0].traceId, spanId: summaryCalls[0].spanId, apiAttempt: 1 });
    const summaryResponse = initialRows.filter(row => row.event === 'api_request' && row.attributes.purpose === 'summary');
    expect(summaryResponse).toHaveLength(1);
    expect(summaryResponse[0].attributes).toMatchObject({ request_id: summaryRequest[0].apiRequestId, input_tokens: '100', output_tokens: '20', outcome: 'success', streaming: 'false' });
    expect(resumedRows.some(row => row.event === 'trace.span' && row.name === 'ocean.context.compact' && row.attributes['ocean.context.cached'] === true)).toBe(true);
    expect(resumedRows.some(row => row.purpose === 'summary' || row.attributes?.purpose === 'summary')).toBe(false);
    for (const row of [...initialRows, ...resumedRows].filter(row => row.event === 'provider.request' || row.event === 'api_query')) expect(row.diagnosticScope).toBe(localCompact.diagnosticScope);
    const wire = JSON.stringify(telemetry) + JSON.stringify(initialRows) + JSON.stringify(resumedRows);
    for (const privateText of ['Retain the closed first step', 'Persisted plan fixture', 'read-0', 'fixture.txt', 'compaction-fixture', workspace, 'transcript step']) {
      expect(wire).not.toContain(privateText);
    }

  } finally {
    server.close();
    server.closeAllConnections();
    await rm(root, { recursive: true, force: true });
  }
}, 35000);
