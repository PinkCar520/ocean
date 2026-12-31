import { BadRequestException, ForbiddenException, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { IS_PUBLIC_KEY } from '../auth/sso.guard';

jest.mock('../skill/skill.orchestrator', () => ({
  SkillOrchestrator: class {},
}));
jest.mock('../skill/skill.loader', () => ({ SkillLoader: class {} }));
jest.mock('./rpc.gateway', () => ({ RpcGateway: class {} }));
jest.mock('../session/session.service', () => ({ SessionService: class {} }));
jest.mock('./chat.service', () => ({ ChatService: class {} }));
jest.mock('ai', () => ({
  createUIMessageStream: ({ execute }: any) =>
    new ReadableStream({
      start(controller) {
        Promise.resolve(
          execute({
            writer: {
              write: (chunk: unknown) => controller.enqueue(chunk),
            },
          }),
        ).then(
          () => controller.close(),
          (error) => controller.error(error),
        );
      },
    }),
  pipeUIMessageStreamToResponse: async ({ response, stream }: any) => {
    response.setHeaders(
      new Headers({ 'x-vercel-ai-ui-message-stream': 'v1' }),
    );
    response.writeHead(200);
    const reader = stream.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      response.write(new TextEncoder().encode(JSON.stringify(value)));
    }
    response.end();
  },
}));

import { ChatController, normalizeAutoModelId } from './chat.controller';
import type { ChatService } from './chat.service';

describe('ChatController contract boundaries', () => {
  const controller = new ChatController(
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );

  it('rejects an empty streaming chat request before writing a response', async () => {
    await expect(
      controller.handleChatStream({}, {}, {} as never),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects an invalid title request', async () => {
    await expect(
      controller.generateTitle({ message: '' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects an invalid autocomplete request', async () => {
    await expect(
      controller.autocomplete({ prefix: 42 }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it.each([true, false])('rejects inaccessible session binding before streaming in Run mode=%s', async runMode => {
    const sessionService = { getSessionById: jest.fn().mockRejectedValue(new ForbiddenException()) };
    const chatService = { isRunMode: jest.fn().mockReturnValue(runMode), runChatStream: jest.fn() };
    const controller = new ChatController({} as never, {} as never, {} as never,
      sessionService as never, chatService as never);
    const response = { writeHead: jest.fn(), setHeaders: jest.fn() };
    const body = { sessionId: 'session-1', messages: [{ role: 'user', content: 'continue' }] };
    await expect(controller.handleChatStream(body, {}, response as never)).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(controller.handleChatStream(body, { user: { dbId: 'user-db' } }, response as never))
      .rejects.toBeInstanceOf(ForbiddenException);
    expect(response.writeHead).not.toHaveBeenCalled();
    expect(chatService.runChatStream).not.toHaveBeenCalled();
  });

  it.each([
    { prompt: '/plan follow-up', constraint: { planOnly: true } },
    { prompt: '/plan --review follow-up', constraint: { reviewBeforeExecution: true } },
  ])('persists Run replies and sends the selected branch with $prompt', async ({ prompt, constraint }) => {
    const history = [
      { id: 'user-1', role: 'user', content: 'first question' },
      {
        id: 'assistant-1',
        role: 'assistant',
        content: 'first answer',
        parentId: 'user-1',
      },
    ];
    const sessionService = {
      getSessionById: jest.fn().mockResolvedValue({ spaceId: 'work', permissionMode: 'manual' }),
      getMessages: jest.fn().mockResolvedValue(history),
      addMessage: jest
        .fn()
        .mockResolvedValueOnce('user-2')
        .mockResolvedValueOnce('assistant-2'),
      updateSession: jest.fn(),
    };
    const runChatStream: ChatService['runChatStream'] = (
      _messages,
      _ctx,
      _modelId,
      _sessionId,
      onChunk,
      _reasoningEffort,
      _context,
    ) => {
      onChunk({ type: 'start' });
      onChunk({ type: 'text-start', id: 'run-output' });
      onChunk({
        type: 'text-delta',
        id: 'run-output',
        delta: 'follow-up answer',
      });
      onChunk({ type: 'text-end', id: 'run-output' });
      onChunk({ type: 'finish', finishReason: 'stop' });
      return Promise.resolve('follow-up answer');
    };
    const chatService = {
      isRunMode: jest.fn().mockReturnValue(true),
      runChatStream: jest.fn(runChatStream),
    };
    const controller = new ChatController(
      {} as never,
      {} as never,
      {} as never,
      sessionService as never,
      chatService as never,
    );
    const responseChunks: Uint8Array[] = [];
    const response = {
      setHeaders: jest.fn(),
      writeHead: jest.fn(),
      once: jest.fn(),
      off: jest.fn(),
      destroyed: false,
      writableFinished: false,
      write: jest.fn((chunk: Uint8Array) => {
        responseChunks.push(chunk);
        return true;
      }),
      end: jest.fn(() => {
        response.writableFinished = true;
      }),
    };

    await controller.handleChatStream(
      {
        modelId: 'deepseek-flash',
        // Forged client mode: the controller must use the Session row instead.
        interactionMode: 'bypass',
        sessionId: 'session-1',
        parentId: 'assistant-1',
        messages: [
          {
            role: 'user',
            parts: [{ type: 'text', text: prompt }],
          },
        ],
      },
      { user: { dbId: 'user-db', workId: 'user-work' } },
      response as never,
    );

    expect(chatService.runChatStream.mock.calls[0][1]).toMatchObject({ interactionMode: 'manual', ...constraint });
    expect(chatService.runChatStream.mock.calls[0][0]).toEqual([
      { role: 'user', content: prompt },
    ]);
    expect(chatService.runChatStream.mock.calls[0][6]?.messages).toEqual(
      history.map(({ id, parentId, role, content }) => ({ id, parentId, role, text: content })),
    );
    expect(sessionService.addMessage).toHaveBeenNthCalledWith(1, 'session-1', {
      role: 'user',
      content: prompt,
      parentId: 'assistant-1',
      parts: [{ type: 'text', text: prompt }],
      attachments: undefined,
    });
    expect(sessionService.addMessage).toHaveBeenCalledTimes(1);
    const responseBody = Buffer.concat(responseChunks).toString('utf8');
    expect(responseBody).toContain('"type":"text-delta"');
    expect(responseBody).toContain('"delta":"follow-up answer"');
    expect(responseBody).not.toContain('0:');
    expect(response.setHeaders.mock.calls[0][0].get('x-vercel-ai-ui-message-stream')).toBe('v1');
  });

  it('claims owned attachment refs and passes them toward the Run (A1 + issue 2)', async () => {
    const historyAttachments = [{ id: '22222222-2222-4222-8222-222222222222', name: 'old.png', contentType: 'image/png', url: '/api/attachments/22222222-2222-4222-8222-222222222222/content' }];
    const attachments = [{ id: '11111111-1111-4111-8111-111111111111', name: 'photo.png', contentType: 'image/png', url: '/api/attachments/11111111-1111-4111-8111-111111111111/content' }];
    const history = [
      { id: 'user-1', role: 'user', content: 'first', experimental_attachments: historyAttachments },
      { id: 'assistant-1', role: 'assistant', content: 'answer', parentId: 'user-1' },
    ];
    const sessionService = {
      getSessionById: jest.fn().mockResolvedValue({ spaceId: 'work' }),
      getMessages: jest.fn().mockResolvedValue(history),
      addMessage: jest.fn().mockResolvedValue('user-2'),
      updateSession: jest.fn(),
    };
    const chatService = {
      isRunMode: jest.fn().mockReturnValue(true),
      runChatStream: jest.fn(async (...args: any[]) => {
        const onChunk = args[4] as (chunk: unknown) => void;
        onChunk({ type: 'start' });
        onChunk({ type: 'finish', finishReason: 'stop' });
        return '';
      }),
    };
    const attachmentService = {
      claimForMessage: jest.fn().mockResolvedValue(attachments),
    };
    const controller = new ChatController(
      {} as never, {} as never, {} as never,
      sessionService as never, chatService as never, undefined,
      attachmentService as never,
    );
    const response = {
      setHeaders: jest.fn(), writeHead: jest.fn(), once: jest.fn(), off: jest.fn(),
      destroyed: false, writableFinished: false,
      write: jest.fn(() => true),
      end: jest.fn(function (this: { writableFinished: boolean }) { this.writableFinished = true; }),
    };
    await controller.handleChatStream(
      {
        sessionId: 'session-1',
        parentId: 'assistant-1',
        messages: [{
          role: 'user',
          parts: [{ type: 'text', text: 'look at this' }],
          experimental_attachments: attachments,
        }],
      },
      { user: { dbId: 'user-db', workId: 'user-work' } },
      response as never,
    );
    expect(attachmentService.claimForMessage).toHaveBeenCalledWith(expect.objectContaining({
      ownerUserId: 'user-db', spaceId: 'work', sessionId: 'session-1', refs: attachments,
    }));
    expect(chatService.runChatStream.mock.calls[0][1]).toMatchObject({ attachments });
    expect((chatService.runChatStream.mock.calls[0][6] as { messages: unknown[] }).messages).toEqual([
      { id: 'user-1', parentId: undefined, role: 'user', text: 'first', runId: undefined, attachments: historyAttachments },
      { id: 'assistant-1', parentId: 'user-1', role: 'assistant', text: 'answer', runId: undefined },
    ]);
    expect(sessionService.addMessage).toHaveBeenCalledWith('session-1',
      expect.objectContaining({ attachments }));
  });

  it('rejects a foreign attachment ref with 404 before streaming (issue 2)', async () => {
    const sessionService = {
      getSessionById: jest.fn().mockResolvedValue({ spaceId: 'work' }),
      getMessages: jest.fn().mockResolvedValue([]),
      addMessage: jest.fn(), updateSession: jest.fn(),
    };
    const chatService = { runChatStream: jest.fn() };
    const attachmentService = {
      claimForMessage: jest.fn().mockRejectedValue(new NotFoundException('Attachment not found')),
    };
    const controller = new ChatController(
      {} as never, {} as never, {} as never,
      sessionService as never, chatService as never, undefined,
      attachmentService as never,
    );
    await expect(controller.handleChatStream(
      {
        sessionId: 'session-1',
        messages: [{
          role: 'user', content: 'look',
          experimental_attachments: [{ id: '11111111-1111-4111-8111-111111111111', name: 'photo.png', contentType: 'image/png', url: '/api/attachments/11111111-1111-4111-8111-111111111111/content' }],
        }],
      },
      { user: { dbId: 'user-db' } },
      {} as never,
    )).rejects.toBeInstanceOf(NotFoundException);
    expect(chatService.runChatStream).not.toHaveBeenCalled();
    expect(sessionService.addMessage).not.toHaveBeenCalled();
  });

  it('rejects an external attachment url at ingress (A1)', async () => {
    const controller = new ChatController({} as never, {} as never, {} as never, {} as never, {} as never);
    await expect(controller.handleChatStream(
      { messages: [{ role: 'user', content: 'x', experimental_attachments: [
        { name: 'x.png', contentType: 'image/png', url: 'https://evil.example/x.png' },
      ] }] },
      { user: { dbId: 'user-db' } },
      {} as never,
    )).rejects.toBeInstanceOf(BadRequestException);
  });
});


describe('ElevenLabs speech provider boundary', () => {
  const controller = new ChatController({} as never, {} as never, {} as never, {} as never,
    {} as never);
  const audio = { buffer: Buffer.from('fixture audio'), originalname: 'recording.wav', mimetype: 'audio/wav' } as Express.Multer.File;
  const originalEnv = process.env;
  beforeEach(() => {
    process.env = { ...originalEnv };
    for (const key of ['ELEVENLABS_API_KEY','ELEVENLABS_BASE_URL','ELEVENLABS_STT_MODEL','SPEECH_API_KEY','OPENAI_API_KEY','DEEPSEEK_API_KEY']) delete process.env[key];
  });
  afterEach(() => { process.env = originalEnv; jest.restoreAllMocks(); });

  it('requires the existing global authentication guard for paid transcription', () => {
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, ChatController.prototype.transcribeAudio)).not.toBe(true);
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, ChatController)).not.toBe(true);
  });

  it('never borrows credentials from previous speech or chat providers', async () => {
    Object.assign(process.env, { DEEPSEEK_API_KEY: 'chat-only', OPENAI_API_KEY: 'openai-only', SPEECH_API_KEY: 'old-stt' });
    const fetchMock = jest.spyOn(globalThis, 'fetch');
    await expect(controller.transcribeAudio(audio)).rejects.toThrow('Speech provider is not configured');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('uses the real ElevenLabs multipart protocol and configured default model', async () => {
    process.env.ELEVENLABS_API_KEY = 'speech-key';
    const fetchMock = jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ text: ' hello ' })));
    await expect(controller.transcribeAudio(audio)).resolves.toEqual({ success: true, text: 'hello' });
    expect(fetchMock).toHaveBeenCalledWith('https://api.elevenlabs.io/v1/speech-to-text', expect.objectContaining({
      method: 'POST', headers: { 'xi-api-key': 'speech-key' }, redirect: 'error', signal: expect.any(AbortSignal),
    }));
    const form = fetchMock.mock.calls[0]?.[1]?.body as FormData;
    expect(form.get('model_id')).toBe('scribe_v3');
    expect(form.get('tag_audio_events')).toBe('false');
    expect(form.get('timestamps_granularity')).toBe('none');
    const file = form.get('file') as File;
    expect(file.name).toBe('audio.wav');
    expect(await file.text()).toBe('fixture audio');
    expect(form.has('temperature')).toBe(false);
  });

  it('rejects malformed output and hides upstream error details', async () => {
    process.env.ELEVENLABS_API_KEY = 'fixture';
    const fetchMock = jest.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({ text: 42 })))
      .mockResolvedValueOnce(new Response('private provider details', { status: 502 }));
    await expect(controller.transcribeAudio(audio)).rejects.toThrow('Speech provider failed');
    await expect(controller.transcribeAudio(audio)).rejects.toThrow('Speech provider failed');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('aborts the provider request on client disconnect and removes the listener', async () => {
    process.env.ELEVENLABS_API_KEY = 'fixture';
    const response = Object.assign(new EventEmitter(), { writableFinished: false, destroyed: false });
    let signal: AbortSignal | null | undefined;
    const fetchMock = jest.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      signal = init?.signal;
      response.emit('close');
      return new Response(JSON.stringify({ text: 'late result' }));
    });
    await expect(controller.transcribeAudio(audio, response as never)).rejects.toThrow('Speech provider failed');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(signal?.aborted).toBe(true);
    expect(response.listenerCount('close')).toBe(0);
  });
});


describe('Eleven v4 HTTP dialogue audio', () => {
  const controller = new ChatController({} as never, {} as never, {} as never, {} as never, {} as never);
  const originalEnv = process.env;
  beforeEach(() => {
    process.env = { ...originalEnv, ELEVENLABS_API_KEY: 'fixture-key', ELEVENLABS_VOICE_ID: 'fixed-voice' };
    delete process.env.ELEVENLABS_BASE_URL;
  });
  afterEach(() => { process.env = originalEnv; jest.restoreAllMocks(); });
  function sink() {
    const response = Object.assign(new PassThrough(), { status: jest.fn(), setHeader: jest.fn() });
    const bytes: Buffer[] = [];
    response.on('data', chunk => bytes.push(Buffer.from(chunk)));
    return { response, bytes };
  }

  it('streams binary audio through the authenticated controller using the server-owned voice', async () => {
    const fetchMock = jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(new Uint8Array([1, 2, 3]), { headers: { 'Content-Type': 'audio/mpeg' } }));
    const { response, bytes } = sink();
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, ChatController.prototype.synthesizeAudio)).not.toBe(true);
    await controller.synthesizeAudio({ text: 'Hello', voice_id: 'untrusted', model_id: 'untrusted' }, response as never);
    expect(fetchMock).toHaveBeenCalledWith('https://api.elevenlabs.io/v1/text-to-dialogue/stream?output_format=mp3_44100_128', expect.objectContaining({
      headers: { 'xi-api-key': 'fixture-key', 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
      body: JSON.stringify({ model_id: 'eleven_v4', inputs: [{ text: 'Hello', voice_id: 'fixed-voice' }] }),
      signal: expect.any(AbortSignal), redirect: 'error',
    }));
    expect(response.setHeader).toHaveBeenCalledWith('Content-Type', 'audio/mpeg');
    expect(Buffer.concat(bytes)).toEqual(Buffer.from([1, 2, 3]));
  });

  it('rejects oversized or empty text before a paid request', async () => {
    const fetchMock = jest.spyOn(globalThis, 'fetch');
    for (const text of [' ', 'x'.repeat(2001)]) {
      await expect(controller.synthesizeAudio({ text }, sink().response as never)).rejects.toBeInstanceOf(BadRequestException);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not dispatch without the configured voice', async () => {
    delete process.env.ELEVENLABS_VOICE_ID;
    const fetchMock = jest.spyOn(globalThis, 'fetch');
    await expect(controller.synthesizeAudio({ text: 'hello' }, sink().response as never)).rejects.toThrow('Speech provider is not configured');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects upstream non-audio output without streaming private error details', async () => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('private upstream error', { headers: { 'Content-Type': 'application/json' } }));
    const { response, bytes } = sink();
    await expect(controller.synthesizeAudio({ text: 'hello' }, response as never)).rejects.toThrow('Speech provider failed');
    expect(bytes).toEqual([]);
  });

  it('aborts an active upstream request when the client closes', async () => {
    const { response, bytes } = sink();
    let providerSignal: AbortSignal | null | undefined;
    jest.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      providerSignal = init?.signal;
      response.destroy();
      return new Response(new Uint8Array([9]), { headers: { 'Content-Type': 'audio/mpeg' } });
    });
    await controller.synthesizeAudio({ text: 'hello' }, response as never);
    expect(providerSignal?.aborted).toBe(true);
    expect(bytes).toEqual([]);
  });
});


describe('realtime STT HTTP boundary', () => {
  const controller = new ChatController({} as never, {} as never, {} as never, {} as never, {} as never);
  const originalEnv = process.env;
  beforeEach(() => { process.env = { ...originalEnv }; delete process.env.ELEVENLABS_API_KEY; });
  afterEach(() => { process.env = originalEnv; jest.restoreAllMocks(); });
  it('requires auth and rejects unsupported input before any provider request', async () => {
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, ChatController.prototype.transcribeLiveAudio)).not.toBe(true);
    const fetchMock = jest.spyOn(globalThis, 'fetch');
    await expect(controller.transcribeLiveAudio({ originalname: 'audio.wav', buffer: Buffer.alloc(3200) } as never)).rejects.toBeInstanceOf(BadRequestException);
    await expect(controller.transcribeLiveAudio({ originalname: 'audio.pcm', buffer: Buffer.alloc(3201) } as never)).rejects.toBeInstanceOf(BadRequestException);
    await expect(controller.transcribeLiveAudio({ originalname: 'audio.pcm', buffer: Buffer.alloc(3200) } as never)).rejects.toThrow('Speech provider is not configured');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});


describe('browser realtime speech token boundary', () => {
  const originalEnv = process.env;
  beforeEach(() => { process.env = { ...originalEnv }; delete process.env.ELEVENLABS_REALTIME_BROWSER_ENABLED; delete process.env.ELEVENLABS_REALTIME_CLI_ENABLED; });
  afterEach(() => { process.env = originalEnv; jest.restoreAllMocks(); });
  const fixture = () => ({
    controller: new ChatController({} as never, {} as never, {} as never, {} as never, {} as never),
    response: Object.assign(new EventEmitter(), { setHeader: jest.fn(), destroyed: false, writableFinished: false }),
  });
  it('requires identity and does not mint a token in recorded mode', async () => {
    const { controller, response } = fixture();
    const fetchMock = jest.spyOn(globalThis, 'fetch');
    await expect(controller.createRealtimeAudioSession({}, response as never)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, ChatController.prototype.createRealtimeAudioSession)).not.toBe(true);
    await expect(controller.createRealtimeAudioSession({ user: { dbId: 'u1' } }, response as never)).resolves.toEqual({ mode: 'recorded' });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(response.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
  });
  it('keeps CLI opt-in independent and shares the issuance budget across hosts', async () => {
    const { controller, response } = fixture();
    const req = { user: { dbId: 'u1' } };
    Object.assign(process.env, { ELEVENLABS_REALTIME_BROWSER_ENABLED: 'true', ELEVENLABS_API_KEY: 'server-key', ELEVENLABS_BASE_URL: 'https://api.elevenlabs.io/v1' });
    const fetchMock = jest.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify({ token: 'sutkn_fixture' })));
    await expect(controller.createRealtimeCliAudioSession({}, response as never)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, ChatController.prototype.createRealtimeCliAudioSession)).not.toBe(true);
    await expect(controller.createRealtimeCliAudioSession(req, response as never)).resolves.toEqual({ mode: 'recorded' });
    expect(fetchMock).not.toHaveBeenCalled();
    process.env.ELEVENLABS_REALTIME_CLI_ENABLED = 'true';
    for (let i = 0; i < 3; i++) {
      await expect(controller.createRealtimeCliAudioSession(req, response as never)).resolves.toEqual({ mode: 'realtime', token: 'sutkn_fixture' });
      await expect(controller.createRealtimeAudioSession(req, response as never)).resolves.toEqual({ mode: 'realtime', token: 'sutkn_fixture' });
    }
    await expect(controller.createRealtimeCliAudioSession(req, response as never)).rejects.toThrow('session limit');
    expect(fetchMock).toHaveBeenCalledTimes(6);
  });
  it('returns only a single-use token and bounds issuance per principal', async () => {
    Object.assign(process.env, { ELEVENLABS_REALTIME_BROWSER_ENABLED: 'true', ELEVENLABS_API_KEY: 'server-key', ELEVENLABS_BASE_URL: 'https://api.elevenlabs.io/v1' });
    const { controller, response } = fixture();
    const fetchMock = jest.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify({ token: 'sutkn_fixture' })));
    for (let i = 0; i < 6; i++) {
      await expect(controller.createRealtimeAudioSession({ user: { dbId: 'u1' } }, response as never)).resolves.toEqual({ mode: 'realtime', token: 'sutkn_fixture' });
    }
    await expect(controller.createRealtimeAudioSession({ user: { dbId: 'u1' } }, response as never)).rejects.toThrow('session limit');
    expect(fetchMock).toHaveBeenCalledTimes(6);
    expect(response.listenerCount('close')).toBe(0);
  });
});


describe('Eleven v4 Turbo Gateway mode', () => {
  const controller = new ChatController({} as never, {} as never, {} as never, {} as never, {} as never);
  const originalEnv = process.env;
  const previous = globalThis.WebSocket;
  beforeEach(() => { process.env = { ...originalEnv, ELEVENLABS_API_KEY: 'fixture-key', ELEVENLABS_VOICE_ID: 'fixed-voice', ELEVENLABS_BASE_URL: 'https://api.elevenlabs.io/v1' }; });
  afterEach(() => { process.env = originalEnv; globalThis.WebSocket = previous; jest.restoreAllMocks(); });
  it('routes selected mode through Turbo and streams actual binary response without HTTP provider fallback', async () => {
    const sent: any[] = [];
    const socket = Object.assign(new EventTarget(), {
      readyState: 1,
      close: jest.fn(),
      send: (raw: string) => {
        const frame = JSON.parse(raw); sent.push(frame);
        if (frame.close_socket) queueMicrotask(() => socket.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ audio: 'AQID', is_final: true }) })));
      },
    });
    globalThis.WebSocket = function () { queueMicrotask(() => socket.dispatchEvent(new Event('open'))); return socket; } as unknown as typeof WebSocket;
    const fetchMock = jest.spyOn(globalThis, 'fetch');
    const response = Object.assign(new PassThrough(), { status: jest.fn(), setHeader: jest.fn() });
    const bytes: Buffer[] = []; response.on('data', chunk => bytes.push(Buffer.from(chunk)));
    await controller.synthesizeAudio({ text: 'Hello', mode: 'realtime', voice_id: 'untrusted' }, response as never);
    expect(sent).toEqual([{ voices: ['fixed-voice'], xi_api_key: 'fixture-key' }, { inputs: [{ text: 'Hello', voice_id: 'fixed-voice' }] }, { close_socket: true }]);
    expect(Buffer.concat(bytes)).toEqual(Buffer.from([1,2,3]));
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('rejects an arbitrary provider mode before any provider I/O', async () => {
    const fetchMock = jest.spyOn(globalThis, 'fetch');
    await expect(controller.synthesizeAudio({ text: 'Hello', mode: 'untrusted' }, new PassThrough() as never)).rejects.toBeInstanceOf(BadRequestException);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('owned Run realtime narration HTTP boundary', () => {
  const env = process.env, previous = globalThis.WebSocket;
  beforeEach(() => { process.env = { ...env, ELEVENLABS_REALTIME_RUN_ENABLED: 'true', ELEVENLABS_API_KEY: 'fixture-key', ELEVENLABS_VOICE_ID: 'fixed-voice', ELEVENLABS_BASE_URL: 'https://api.elevenlabs.io/v1' }; });
  afterEach(() => { process.env = env; globalThis.WebSocket = previous; jest.restoreAllMocks(); });
  it('checks identity and owner before socket creation; disabled mode cannot spend', async () => {
    const chat = { openRunSpeechText: jest.fn().mockRejectedValue(new Error('forbidden')) };
    const controller = new ChatController({} as never, {} as never, {} as never, {} as never, chat as never);
    const ws = jest.fn(); globalThis.WebSocket = ws as unknown as typeof WebSocket;
    const response = new PassThrough() as never;
    await expect(controller.readRunAudio({runId:'r1'}, {}, response)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, ChatController.prototype.readRunAudio)).not.toBe(true);
    await expect(controller.readRunAudio({runId:'r1'}, {user:{dbId:'u2'}}, response)).rejects.toThrow('forbidden');
    expect(chat.openRunSpeechText).toHaveBeenCalledWith('r1','u2');
    process.env.ELEVENLABS_REALTIME_RUN_ENABLED = 'false';
    await expect(controller.readRunAudio({runId:'r1'}, {user:{dbId:'u2'}}, response)).rejects.toThrow('disabled');
    expect(ws).not.toHaveBeenCalled();
  });
  it('connects real Run source to Turbo and returns binary speech', async () => {
    const chat = { openRunSpeechText: jest.fn().mockResolvedValue(async function* () { yield 'First.'; yield ' Second.'; }) };
    const controller = new ChatController({} as never, {} as never, {} as never, {} as never, chat as never);
    const sent: any[] = [];
    const socket = Object.assign(new EventTarget(), {
      readyState: 1, bufferedAmount: 0, close: jest.fn(),
      send: (raw: string) => {
        const frame = JSON.parse(raw); sent.push(frame);
        if (frame.close_socket) queueMicrotask(() => socket.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ audio: 'AQID', is_final: true }) })));
      },
    });
    globalThis.WebSocket = function () { queueMicrotask(() => socket.dispatchEvent(new Event('open'))); return socket; } as unknown as typeof WebSocket;
    const response = Object.assign(new PassThrough(), { status: jest.fn(), setHeader: jest.fn() });
    const bytes: Buffer[] = []; response.on('data', chunk => bytes.push(Buffer.from(chunk)));
    await controller.readRunAudio({ runId: 'r1', text: 'ignore client supplied text' }, {user:{dbId:'u1'}}, response as never);
    expect(chat.openRunSpeechText).toHaveBeenCalledWith('r1','u1');
    expect(sent.slice(1,-1).flatMap(frame => frame.inputs).map(input=>input.text).join('')).toBe('First. Second.');
    expect(Buffer.concat(bytes)).toEqual(Buffer.from([1,2,3]));
  });
});


describe('ChatController tool context loading (2.2 判定点)', () => {
  async function runWith(body: Record<string, unknown>, binding: unknown) {
    const sessionService = {
      getSessionById: jest
        .fn()
        .mockResolvedValue({ spaceId: 'work', binding }),
      getMessages: jest.fn().mockResolvedValue([]),
      addMessage: jest.fn().mockResolvedValue('user-1'),
      updateSession: jest.fn(),
    };
    const chatService = {
      runChatStream: jest.fn().mockResolvedValue('answer'),
    };
    const controller = new ChatController(
      {} as never,
      {} as never,
      {} as never,
      sessionService as never,
      chatService as never,
    );
    const response = {
      setHeaders: jest.fn(),
      writeHead: jest.fn(),
      once: jest.fn(),
      off: jest.fn(),
      destroyed: false,
      writableFinished: false,
      write: jest.fn(() => true),
      end: jest.fn(() => {
        response.writableFinished = true;
      }),
    };
    await controller.handleChatStream(
      {
        sessionId: 'session-1',
        messages: [{ role: 'user', content: '查一下代码' }],
        ...body,
      },
      { user: { dbId: 'user-db', workId: 'user-work' } },
      response as never,
    );
    // runChatStream 第 13 个参数是判定后的 toolNames。
    return chatService.runChatStream.mock.calls[0][12] as string[];
  }

  const cloudBinding = {
    environment: 'cloud',
    repositoryId: 'repo-1',
    label: 'ocean',
    branch: 'main',
    boundAt: '2026-12-18T00:00:00.000Z',
  };

  it('bound cloud session gets code tools, no device tools, no mcp_call_tool', async () => {
    const toolNames = await runWith({}, cloudBinding);
    expect(toolNames).toEqual(
      expect.arrayContaining(['code.read', 'code.grep', 'code.glob', 'code.diff']),
    );
    expect(toolNames).not.toContain('NotebookRead');
    expect(toolNames).not.toContain('local_file_write');
    expect(toolNames).not.toContain('mcp_call_tool');
  });

  it('unbound session gets work tools without device or code tools', async () => {
    const toolNames = await runWith({}, null);
    expect(toolNames).toContain('mcp_call_tool');
    expect(toolNames).not.toContain('NotebookRead');
    expect(toolNames).not.toContain('code.read');
  });

  it('master switch off yields [] even for a bound session with explicit tools', async () => {
    await expect(
      runWith(
        { autoEscalation: false, toolNames: ['code.read', 'echo'] },
        cloudBinding,
      ),
    ).resolves.toEqual([]);
  });

  it('explicit toolNames are intersected with the binding group', async () => {
    await expect(
      runWith(
        { toolNames: ['echo', 'NotebookRead', 'code.read'] },
        null,
      ),
    ).resolves.toEqual(['echo']);
  });
});


describe('ChatController local-session hard gate (#3)', () => {
  it('rejects continuing a Desktop-local session with 400 before streaming', async () => {
    const sessionService = {
      getSessionById: jest.fn().mockResolvedValue({
        spaceId: 'work', executionEnvironment: 'local',
      }),
    };
    const chatService = { runChatStream: jest.fn() };
    const controller = new ChatController(
      {} as never, {} as never, {} as never,
      sessionService as never, chatService as never,
    );
    const response = { writeHead: jest.fn(), setHeaders: jest.fn() };
    await expect(controller.handleChatStream(
      { sessionId: 'session-1', messages: [{ role: 'user', content: 'hi' }] },
      { user: { dbId: 'user-db' } },
      response as never,
    )).rejects.toBeInstanceOf(BadRequestException);
    expect(response.writeHead).not.toHaveBeenCalled();
    expect(chatService.runChatStream).not.toHaveBeenCalled();
  });
});

describe('auto model normalization (A2)', () => {
  it("treats a literal 'auto' modelId/model as no explicit model", () => {
    expect(normalizeAutoModelId('auto')).toBeUndefined();
    expect(normalizeAutoModelId(undefined)).toBeUndefined();
    expect(normalizeAutoModelId('deepseek-flash')).toBe('deepseek-flash');
  });
});

describe('ChatController side chat turns (docs/specs/workspace-panels.md)', () => {
  it('runs in the side chat history with the main session mode and memory off', async () => {
    const side = {
      id: 'side-1', spaceId: 'work', kind: 'side-chat',
      parentSessionId: 'main-1', permissionMode: 'bypass',
      memoryEnabled: true, executionEnvironment: 'cloud',
    };
    const parent = {
      id: 'main-1', spaceId: 'work', kind: 'main',
      permissionMode: 'manual', executionEnvironment: 'cloud',
    };
    const sessionService = {
      getSessionById: jest.fn(async (id: string) =>
        id === 'side-1' ? side : parent),
      getMessages: jest.fn().mockResolvedValue([]),
      addMessage: jest.fn().mockResolvedValue('user-1'),
      updateSession: jest.fn(),
    };
    const chatService = {
      runChatStream: jest.fn(async (...args: any[]) => {
        args[4]({ type: 'finish', finishReason: 'stop' });
        return '';
      }),
    };
    const controller = new ChatController(
      {} as never, {} as never, {} as never,
      sessionService as never, chatService as never,
    );
    const response = {
      setHeaders: jest.fn(), writeHead: jest.fn(), once: jest.fn(),
      off: jest.fn(), destroyed: false, writableFinished: false,
      write: jest.fn(() => true), end: jest.fn(),
    };
    await controller.handleChatStream(
      {
        sessionId: 'side-1', interactionMode: 'bypass',
        messages: [{ role: 'user', parts: [{ type: 'text', text: 'q' }] }],
      },
      { user: { dbId: 'user-db', workId: 'user-work' } },
      response as never,
    );
    // Parent mode wins over both the forged body mode and the side
    // chat's creation stamp; memory stays off for side chats.
    expect(chatService.runChatStream.mock.calls[0][1]).toMatchObject({
      interactionMode: 'manual', memoryEnabled: false,
    });
    expect(chatService.runChatStream.mock.calls[0][3]).toBe('side-1');
    expect(sessionService.addMessage).toHaveBeenCalledWith(
      'side-1', expect.objectContaining({ role: 'user', content: 'q' }));
  });
});
