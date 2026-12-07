import { BadRequestException, ForbiddenException, UnauthorizedException } from '@nestjs/common';

jest.mock('@ocean/mcp-im', () => ({ UpChatHandler: class {} }));
jest.mock('../skill/skill.orchestrator', () => ({
  SkillOrchestrator: class {},
}));
jest.mock('../skill/skill.loader', () => ({ SkillLoader: class {} }));
jest.mock('./rpc.gateway', () => ({ RpcGateway: class {} }));
jest.mock('../session/session.service', () => ({ SessionService: class {} }));
jest.mock('../auth/user.service', () => ({ UserService: class {} }));
jest.mock('../space/space.service', () => ({ SpaceService: class {} }));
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

import { ChatController } from './chat.controller';
import type { ChatService } from './chat.service';

describe('ChatController contract boundaries', () => {
  const controller = new ChatController(
    {} as never,
    {} as never,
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
      sessionService as never, chatService as never, {} as never, {} as never);
    const response = { writeHead: jest.fn(), setHeaders: jest.fn() };
    const body = { sessionId: 'session-1', messages: [{ role: 'user', content: 'continue' }] };
    await expect(controller.handleChatStream(body, {}, response as never)).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(controller.handleChatStream(body, { user: { dbId: 'user-db' } }, response as never))
      .rejects.toBeInstanceOf(ForbiddenException);
    expect(response.writeHead).not.toHaveBeenCalled();
    expect(chatService.runChatStream).not.toHaveBeenCalled();
  });

  it('persists Run replies and sends the selected session branch as context', async () => {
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
      getSessionById: jest.fn().mockResolvedValue({ spaceId: 'work' }),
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
      {} as never,
      {} as never,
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
        sessionId: 'session-1',
        parentId: 'assistant-1',
        messages: [
          {
            role: 'user',
            parts: [{ type: 'text', text: 'follow-up' }],
          },
        ],
      },
      { user: { dbId: 'user-db', workId: 'user-work' } },
      response as never,
    );

    expect(chatService.runChatStream.mock.calls[0][0]).toEqual([
      { role: 'user', content: 'follow-up' },
    ]);
    expect(chatService.runChatStream.mock.calls[0][6]?.messages).toEqual(
      history.map(({ id, parentId, role, content }) => ({ id, parentId, role, text: content })),
    );
    expect(sessionService.addMessage).toHaveBeenNthCalledWith(1, 'session-1', {
      role: 'user',
      content: 'follow-up',
      parentId: 'assistant-1',
      parts: [{ type: 'text', text: 'follow-up' }],
      attachments: undefined,
    });
    expect(sessionService.addMessage).toHaveBeenCalledTimes(1);
    const responseBody = Buffer.concat(responseChunks).toString('utf8');
    expect(responseBody).toContain('"type":"text-delta"');
    expect(responseBody).toContain('"delta":"follow-up answer"');
    expect(responseBody).not.toContain('0:');
    expect(response.setHeaders.mock.calls[0][0].get('x-vercel-ai-ui-message-stream')).toBe('v1');
  });
});


describe('Speech provider boundary', () => {
  const controller = new ChatController({} as never, {} as never, {} as never, {} as never,
    {} as never, {} as never, {} as never);
  const audio = { buffer: Buffer.from('fixture audio'), originalname: 'recording.wav', mimetype: 'audio/wav' } as Express.Multer.File;
  const originalEnv = process.env;
  beforeEach(() => {
    process.env = { ...originalEnv };
    for (const key of ['SPEECH_API_KEY','SPEECH_BASE_URL','SPEECH_MODEL','OPENAI_API_KEY','OPENAI_BASE_URL','DEEPSEEK_API_KEY']) delete process.env[key];
  });
  afterEach(() => { process.env = originalEnv; jest.restoreAllMocks(); });

  it('never falls back to a DeepSeek credential for OpenAI speech', async () => {
    process.env.DEEPSEEK_API_KEY = 'chat-only';
    const fetchMock = jest.spyOn(globalThis, 'fetch');
    await expect(controller.transcribeAudio(audio)).rejects.toThrow('Speech provider is not configured');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not borrow OpenAI credentials for a dedicated speech endpoint', async () => {
    process.env.OPENAI_API_KEY = 'openai-only';
    process.env.SPEECH_BASE_URL = 'https://speech.example/v1';
    const fetchMock = jest.spyOn(globalThis, 'fetch');
    await expect(controller.transcribeAudio(audio)).rejects.toThrow('Speech provider is not configured');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('uses the dedicated endpoint, credential and model together', async () => {
    Object.assign(process.env, { SPEECH_API_KEY: 'speech-key', SPEECH_BASE_URL: 'https://speech.example/v1/', SPEECH_MODEL: 'speech-model' });
    const fetchMock = jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ text: ' hello ' })));
    await expect(controller.transcribeAudio(audio)).resolves.toEqual({ success: true, text: 'hello' });
    expect(fetchMock).toHaveBeenCalledWith('https://speech.example/v1/audio/transcriptions', expect.objectContaining({
      headers: { Authorization: 'Bearer speech-key' }, signal: expect.any(AbortSignal),
    }));
    const form = fetchMock.mock.calls[0]?.[1]?.body as FormData;
    expect(form.get('model')).toBe('speech-model');
    expect(form.get('temperature')).toBe('0');
  });

  it('rejects malformed output and hides upstream error details', async () => {
    process.env.OPENAI_API_KEY = 'fixture';
    const fetchMock = jest.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({ text: 42 })))
      .mockResolvedValueOnce(new Response('private provider details', { status: 502 }));
    await expect(controller.transcribeAudio(audio)).rejects.toThrow('Speech provider failed');
    await expect(controller.transcribeAudio(audio)).rejects.toThrow('Speech provider failed');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
