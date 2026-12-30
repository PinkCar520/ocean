import { ChatService } from './chat.service';

function configOf(value: string | undefined) {
  return {
    get: jest.fn((key: string, fallback?: string) => value ?? fallback),
  } as never;
}

function runServiceMock() {
  const eventsByRun = new Map<string, any[]>();
  const statusByRun = new Map<string, string>();
  return {
    _eventsByRun: eventsByRun,
    _statusByRun: statusByRun,
    create: jest.fn(async (userId: string, request: any) => {
      const runId = `run_${eventsByRun.size + 1}`;
      statusByRun.set(runId, 'queued');
      eventsByRun.set(runId, [
        {
          id: `ev0_${runId}`,
          runId,
          sequence: 0,
          occurredAt: new Date().toISOString(),
          type: 'run.created',
          status: 'queued',
        },
      ]);
      return {
        run: {
          id: runId,
          status: 'queued',
          userId,
          spaceId: request.space.id,
          spaceType: request.space.type,
          input: request.input,
          priority: request.priority,
          metadata: request.metadata ?? null,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        events: [...(eventsByRun.get(runId) ?? [])],
      };
    }),
    listEvents: jest.fn(
      async (runId: string, _userId: string, after?: number) => {
        const all = eventsByRun.get(runId) ?? [];
        return all.filter((e) => e.sequence > (after ?? -1));
      },
    ),
    getStatus: jest.fn(
      async (runId: string) => statusByRun.get(runId) ?? 'queued',
    ),
  } as never;
}

describe('ChatService.runChatStream (Run 驱动聊天转译)', () => {
  it('always uses Run mode even with the retired legacy configuration', () => {
    expect(
      new ChatService(configOf(undefined), runServiceMock()).isRunMode(),
    ).toBe(true);
    expect(
      new ChatService(configOf('false'), runServiceMock()).isRunMode(),
    ).toBe(true);
    expect(
      new ChatService(configOf('true'), runServiceMock()).isRunMode(),
    ).toBe(true);
  });

  it('创建 Run 并把 output_delta 转换为标准 UI message chunks', async () => {
    const run = runServiceMock() as any;
    const service = new ChatService(configOf('true'), run);
    const chunks: unknown[] = [];
    const promise = service.runChatStream(
      [{ role: 'user', parts: [{ type: 'text', text: '你好' }] }],
      { userId: 'u1', userMessage: '你好', search: true, interactionMode: 'auto', planOnly: true },
      'model-x',
      'session_1',
      (c) => chunks.push(c),
    );
    // 注入 output_delta + succeeded 事件，让轮询收敛
    const runId = 'run_1';
    const base = {
      id: 'e1',
      runId,
      sequence: 1,
      occurredAt: new Date().toISOString(),
    };
    run._eventsByRun
      .get(runId)
      .push({ ...base, type: 'run.output_delta', delta: '你好，' });
    run._eventsByRun.get(runId).push({
      ...base,
      id: 'e2',
      sequence: 2,
      type: 'run.output_delta',
      delta: '世界',
    });
    run._eventsByRun.get(runId).push({
      ...base,
      id: 'e3',
      sequence: 3,
      type: 'run.status_changed',
      status: 'succeeded',
    });
    run._statusByRun.set(runId, 'succeeded');
    await expect(promise).resolves.toBe('你好，世界');

    expect(run.create).toHaveBeenCalledWith(
      'u1',
      expect.objectContaining({
        space: { id: 'work', type: 'work' },
        priority: 'interactive',
        // interactionMode is stamped by RunService from the Session row, never forwarded.
        metadata: { sessionId: 'session_1', modelId: 'model-x', planOnly: true },
      }),
    );
    expect(run.create.mock.calls[0][1].input).toContain('user: 你好');
    expect(run.create.mock.calls[0][1].input).toContain(
      '[context] search: on | model: model-x',
    );
    expect(chunks).toEqual([
      { type: 'start' },
      { type: 'text-start', id: 'run-output' },
      { type: 'text-delta', id: 'run-output', delta: '你好，' },
      { type: 'text-delta', id: 'run-output', delta: '世界' },
      { type: 'text-end', id: 'run-output' },
      { type: 'finish', finishReason: 'stop' },
    ]);
  });

  it('streams a pending file approval and clears it when the Run resumes', async () => {
    const run = runServiceMock() as any;
    const service = new ChatService(configOf('true'), run);
    const chunks: unknown[] = [];
    const pending = service.runChatStream([{ role: 'user', content: 'edit' }],
      { userId: 'u1' }, 'model-x', 'session', chunk => chunks.push(chunk));
    const runId = 'run_1';
    const toolCall = { id: 'patch', name: 'local_file_patch', input: { path: 'demo.tsx' } };
    const events = [
      { type: 'run.output_delta', delta: 'Found file' },
      { type: 'tool.requested', toolCall },
      { type: 'run.status_changed', status: 'waiting_for_approval' },
      { type: 'approval.requested', approval: { id: 'approval', toolCallId: 'patch', status: 'pending' } },
      { type: 'run.status_changed', status: 'queued' },
      { type: 'run.output_delta', delta: 'Edited' },
      { type: 'run.status_changed', status: 'succeeded' },
    ];
    run._eventsByRun.get(runId).push(...events.map((event, index) => ({ ...event, sequence: index + 1 })));
    await expect(pending).resolves.toBe('Found fileEdited');
    expect(chunks).toEqual([
      { type: 'start' },
      { type: 'text-start', id: 'run-output' },
      { type: 'text-delta', id: 'run-output', delta: 'Found file' },
      { type: 'data-conversation-escalation', transient: true, data: { kind: 'escalate', from: 'chat', to: 'work', trigger: 'model', sessionId: 'session', runId, toolName: toolCall.name } },
      { type: 'text-end', id: 'run-output' },
      { type: 'data-run-approval', transient: true, data: { id: 'approval', runId, toolName: toolCall.name, args: toolCall.input, rulePattern: 'local_file_patch(demo.tsx)' } },
      { type: 'data-run-approval', transient: true, data: null },
      { type: 'text-start', id: 'run-output' },
      { type: 'text-delta', id: 'run-output', delta: 'Edited' },
      { type: 'text-end', id: 'run-output' },
      { type: 'finish', finishReason: 'stop' },
    ]);
  });

  it('ctx.spaceId 透传：Run 归属当前 Space（Phase 6 6b）', async () => {
    const run = runServiceMock() as any;
    const service = new ChatService(configOf('true'), run);
    const promise = service.runChatStream(
      [{ role: 'user', content: 'hi' }],
      { userId: 'u1', userMessage: 'hi', search: false, spaceId: 'life-u1' },
      'model-x',
      undefined,
      () => {},
    );
    const runId = 'run_1';
    const base = {
      id: 'e1',
      runId,
      sequence: 1,
      occurredAt: new Date().toISOString(),
    };
    run._eventsByRun
      .get(runId)
      .push({ ...base, type: 'run.output_delta', delta: 'ok' });
    run._eventsByRun.get(runId).push({
      ...base,
      id: 'e2',
      sequence: 2,
      type: 'run.status_changed',
      status: 'succeeded',
    });
    run._statusByRun.set(runId, 'succeeded');
    await promise;

    expect(run.create).toHaveBeenCalledWith(
      'u1',
      expect.objectContaining({
        space: { id: 'life-u1', type: 'work' },
      }),
    );
    // Issue 11: the web toggle state is stated explicitly either way.
    expect(run.create.mock.calls[0][1].input).toContain('search: off');
  });

  it.each([
    [
      { type: 'run.status_changed', status: 'failed' },
      'Run failed. See gateway logs for details.',
    ],
    [
      { type: 'run.failed', code: 'tool_execution_failed', message: 'Local permission policy denied this device operation.' },
      'Local permission policy denied this device operation.',
    ],
  ])('失败事件 %j 立即结束聊天流', async (event, errorText) => {
    const run = runServiceMock() as any;
    const service = new ChatService(configOf('true'), run);
    const chunks: unknown[] = [];
    const promise = service.runChatStream(
      [],
      { userId: 'u1' },
      undefined,
      undefined,
      (c) => chunks.push(c),
    );
    const runId = 'run_1';
    const base = {
      id: 'e1',
      runId,
      sequence: 1,
      occurredAt: new Date().toISOString(),
    };
    run._eventsByRun
      .get(runId)
      .push({ ...base, ...event });
    run._statusByRun.set(runId, 'failed');
    await promise;
    expect(chunks).toEqual([
      { type: 'start' },
      { type: 'error', errorText },
      { type: 'finish', finishReason: 'error' },
    ]);
  });

  it('cancelled 终态以 interrupted reason 结束', async () => {
    const run = runServiceMock() as any;
    const service = new ChatService(configOf('true'), run);
    const chunks: unknown[] = [];
    const promise = service.runChatStream(
      [],
      { userId: 'u1' },
      undefined,
      undefined,
      (c) => chunks.push(c),
    );
    const runId = 'run_1';
    const base = {
      id: 'e1',
      runId,
      sequence: 1,
      occurredAt: new Date().toISOString(),
    };
    run._eventsByRun
      .get(runId)
      .push({ ...base, type: 'run.status_changed', status: 'cancelled' });
    run._statusByRun.set(runId, 'cancelled');
    await promise;
    expect(chunks).toEqual([
      { type: 'start' },
      { type: 'finish', finishReason: 'interrupted' },
    ]);
  });
});

describe('Run speech text projection', () => {
  it('validates ownership before yielding, emits only public deltas, and reads terminal events', async () => {
    const runs = {
      getStatus: jest.fn().mockResolvedValue('succeeded'),
      listEvents: jest.fn().mockResolvedValue([
        { sequence: 0, type: 'run.created', input: 'private user prompt' },
        { sequence: 1, type: 'run.output_delta', delta: 'visible ' },
        { sequence: 2, type: 'tool.requested', toolCall: { input: 'private tool input' } },
        { sequence: 3, type: 'run.output_delta', delta: 'answer.' },
        { sequence: 4, type: 'run.status_changed', status: 'succeeded' },
      ]),
    };
    const service = new ChatService(configOf(undefined), runs as never);
    const source = await service.openRunSpeechText('r1', 'u1');
    expect(runs.getStatus).toHaveBeenCalledWith('r1', 'u1');
    expect(runs.listEvents).not.toHaveBeenCalled();
    const result: string[] = [];
    for await (const delta of source(new AbortController().signal)) result.push(delta);
    expect(result).toEqual(['visible ', 'answer.']);
    expect(runs.listEvents).toHaveBeenCalledWith('r1','u1',-1);
    runs.getStatus.mockRejectedValueOnce(new Error('forbidden'));
    await expect(service.openRunSpeechText('r1', 'other')).rejects.toThrow('forbidden');
  });
  it('does not report a failed run as a successful speech turn', async () => {
    const runs = { getStatus: jest.fn().mockResolvedValue('failed'), listEvents: jest.fn().mockResolvedValue([{ sequence: 0, type: 'run.failed', message: 'private error' }]) };
    const service = new ChatService(configOf(undefined), runs as never);
    const source = await service.openRunSpeechText('r1', 'u1');
    await expect(source(new AbortController().signal)[Symbol.asyncIterator]().next()).rejects.toThrow('Run speech source failed');
  });
});

describe('ChatService attachment refs (A1)', () => {
  it('puts current and historical attachment refs (no bytes) into Run metadata', async () => {
    const run = runServiceMock() as any;
    const service = new ChatService(configOf('true'), run);
    const attachments = [{ id: '11111111-1111-4111-8111-111111111111', name: 'photo.png', contentType: 'image/png', url: '/api/attachments/11111111-1111-4111-8111-111111111111/content' }];
    const historyAttachments = [{ id: '22222222-2222-4222-8222-222222222222', name: 'old.md', contentType: 'text/markdown', url: '/api/attachments/22222222-2222-4222-8222-222222222222/content' }];
    const pending = service.runChatStream(
      [{ role: 'user', content: 'look' }],
      { userId: 'u1', userMessage: 'look', attachments },
      'model-x',
      'session_1',
      () => {},
      undefined,
      { userMessageId: 'user-2', messages: [
        { id: 'user-1', role: 'user', text: 'earlier', attachments: historyAttachments },
        { id: 'assistant-1', parentId: 'user-1', role: 'assistant', text: 'answer' },
      ] },
    );
    run._eventsByRun.get('run_1').push({ sequence: 9, type: 'run.status_changed', status: 'succeeded' });
    await pending;
    const metadata = run.create.mock.calls[0][1].metadata;
    expect(metadata.attachments).toEqual(attachments);
    expect(metadata.chatHistory[0].attachments).toEqual(historyAttachments);
    expect(JSON.stringify(metadata)).not.toContain('base64');
  });
});

describe('ChatService unified-entry escalation', () => {
  const toolEvent = (sequence: number, name: string) => ({
    sequence, type: 'tool.requested', toolCall: { id: `tc${sequence}`, name, input: {} },
  });
  const done = { sequence: 9, type: 'run.status_changed', status: 'succeeded' };

  it('records first tool call as model escalation once and notifies UI', async () => {
    const run = runServiceMock() as any;
    const audit = { recordEscalation: jest.fn(async () => ({ id: 'e1' })) };
    const service = new ChatService(configOf('true'), run, audit as never);
    const chunks: any[] = [];
    const pending = service.runChatStream([{ role: 'user', content: 'research this' }],
      { userId: 'u1', autoEscalation: true }, 'model-x', 'session', c => chunks.push(c));
    run._eventsByRun.get('run_1').push(toolEvent(1, 'web_search'), toolEvent(2, 'web_fetch'), done);
    await pending;
    const escalations = chunks.filter(c => c.type === 'data-conversation-escalation');
    expect(escalations).toHaveLength(1);
    expect(escalations[0].data).toMatchObject({ kind: 'escalate', trigger: 'model', toolName: 'web_search' });
    expect(audit.recordEscalation).toHaveBeenCalledTimes(1);
    expect(audit.recordEscalation).toHaveBeenCalledWith('u1', 'work',
      expect.objectContaining({ kind: 'escalate', sessionId: 'session', runId: 'run_1' }));
  });

  it('surfaces memory write-back as a visible notice, without content (issue 5)', async () => {
    const run = runServiceMock() as any;
    const service = new ChatService(configOf('true'), run);
    const chunks: any[] = [];
    const pending = service.runChatStream([{ role: 'user', content: 'remember I like tea' }],
      { userId: 'u1', autoEscalation: true }, 'model-x', 'session', c => chunks.push(c));
    run._eventsByRun.get('run_1').push(
      { sequence: 1, type: 'tool.requested', toolCall: { id: 'tc1', name: 'memory', input: { action: 'save', content: 'likes tea' } } },
      { sequence: 2, type: 'tool.completed', toolCallId: 'tc1', result: { saved: true, id: 'm1', deduplicated: false } },
      { sequence: 3, type: 'tool.requested', toolCall: { id: 'tc2', name: 'memory', input: { action: 'save', content: 'password: x' } } },
      { sequence: 4, type: 'tool.completed', toolCallId: 'tc2', result: { saved: false, error: 'refused' } },
      { sequence: 5, type: 'tool.requested', toolCall: { id: 'tc3', name: 'memory', input: { action: 'save', content: 'sensitive fact', sensitiveTopic: true } } },
      { sequence: 6, type: 'tool.completed', toolCallId: 'tc3', result: { saved: true, id: 'm2', deduplicated: false, sensitiveTopic: true } },
      done,
    );
    await pending;
    const notices = chunks.filter(c => c.type === 'data-memory');
    expect(notices).toEqual([
      { type: 'data-memory', data: { action: 'saved', runId: 'run_1', toolCallId: 'tc1' } },
      { type: 'data-memory', data: { action: 'saved', runId: 'run_1', toolCallId: 'tc3', sensitiveTopic: true } },
    ]);
    expect(JSON.stringify(notices)).not.toContain('likes tea');
    expect(JSON.stringify(notices)).not.toContain('sensitive fact');
    // Memory write-back alone is not a work escalation.
    expect(chunks.some(c => c.type === 'data-conversation-escalation')).toBe(false);
  });

  it('does not escalate while the master switch is off', async () => {
    const run = runServiceMock() as any;
    const audit = { recordEscalation: jest.fn(async () => ({ id: 'e1' })) };
    const service = new ChatService(configOf('true'), run, audit as never);
    const chunks: any[] = [];
    const pending = service.runChatStream([{ role: 'user', content: 'just chat' }],
      { userId: 'u1', autoEscalation: false }, 'model-x', 'session', c => chunks.push(c));
    run._eventsByRun.get('run_1').push(done);
    await pending;
    expect(chunks.some(c => c.type === 'data-conversation-escalation')).toBe(false);
    expect(audit.recordEscalation).not.toHaveBeenCalled();
    expect(run.create.mock.calls[0][1].metadata).toMatchObject({ autoEscalation: false });
  });
});
