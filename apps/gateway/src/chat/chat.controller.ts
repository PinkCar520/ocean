import {
  Controller,
  Get,
  Post,
  Param,
  Query,
  UnauthorizedException,
  Body,
  Req,
  Res,
  SetMetadata,
  UseInterceptors,
  UploadedFile,
  BadRequestException,
  BadGatewayException,
  ServiceUnavailableException,
  HttpException,
  HttpStatus,
  Inject,
  Optional,
} from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import { memoryGloballyEnabled } from '../life/memory-store';
import type { Response } from 'express';
import { Readable } from 'node:stream';
import { speechProvider } from '../ai/speech.provider';
import { REALTIME_PCM_MIN_BYTES, REALTIME_PCM_MAX_BYTES, createRealtimeSpeechToken, RealtimeSpeechTokenBudget } from '../ai/elevenlabsRealtimeSpeech';
import { pipeline } from 'node:stream/promises';
import { MAX_SPEECH_AUDIO_BYTES, MAX_SPEECH_TEXT_LENGTH, SpeechProviderUnavailableError } from '../ai/elevenlabsSpeech';
import {
  createUIMessageStream,
  pipeUIMessageStreamToResponse,
  type UIMessageChunk,
} from 'ai';
import { FileInterceptor } from '@nestjs/platform-express';
import { ChatService } from './chat.service';
import { SkillOrchestrator } from '../skill/skill.orchestrator';
import { SkillLoader } from '../skill/skill.loader';
import { RpcGateway } from './rpc.gateway';
import { SessionService } from '../session/session.service';
import { planningIntent, type SkillContext } from '@ocean/core';
import {
  autocompleteRequestSchema,
  chatRequestSchema,
  todoMeasurementRecordSchema,
  generateTitleRequestSchema,
  type ChatMessage,
} from '@ocean/contracts';
import { IS_PUBLIC_KEY } from '../auth/sso.guard';
import { AttachmentService, type NormalizedAttachmentRef } from '../attachment/attachment.service';
import { gatewayProductToolNames } from '../config/gateway-product-profile';
import {
  resolveContextToolNames,
  type ToolBindingContext,
} from '../tool/tool-groups';

const Public = () => SetMetadata(IS_PUBLIC_KEY, true);

/**
 * A2 defense: clients send no modelId for the auto selection, but a
 * literal 'auto' must mean the same thing (Gateway-resolved model,
 * peak/off-peak routing) instead of an unknown configured model.
 */
export function normalizeAutoModelId(modelId: string | undefined): string | undefined {
  return modelId === 'auto' ? undefined : modelId;
}

interface StoredChatMessage {
  id: string;
  role: ChatMessage['role'];
  content: string;
  parentId?: string | null;
  parts?: unknown;
  /** Raw DB JSON (attachment refs); the Worker resolver validates each ref. */
  experimental_attachments?: unknown;
}

interface ChatRequestContext {
  user?: {
    dbId?: string;
    workId?: string;
  };
}

function messageText(message: ChatMessage | undefined): string {
  if (typeof message?.content === 'string' && message.content)
    return message.content;
  return (message?.parts ?? [])
    .filter((part) => part.type === 'text' && typeof part.text === 'string')
    .map((part) => part.text ?? '')
    .join('');
}

function messagePath(
  messages: StoredChatMessage[],
  leafId: string | null | undefined,
  requireComplete = false,
): StoredChatMessage[] {
  if (leafId == null) return [];
  const byId = new Map<string, StoredChatMessage>(
    messages.map((message) => [message.id, message]),
  );
  const path: StoredChatMessage[] = [];
  const seen = new Set<string>();
  let id: string | null | undefined = leafId;
  while (id != null) {
    const current: StoredChatMessage | undefined = byId.get(id);
    if (!current || seen.has(id)) {
      if (requireComplete) throw new BadRequestException('Parent message or its branch is not valid in this session.');
      break;
    }
    seen.add(id);
    path.unshift(current);
    id = current.parentId;
  }
  return path.filter(
    (message) => message.role === 'user' || message.role === 'assistant',
  );
}

@Controller('api/chat')
export class ChatController {
  private readonly speechTokenBudget = new RealtimeSpeechTokenBudget();
  private readonly runSpeechBudget = new RealtimeSpeechTokenBudget();

  constructor(
    private readonly skillOrchestrator: SkillOrchestrator,
    private readonly skillLoader: SkillLoader,
    private readonly rpcGateway: RpcGateway,
    private readonly sessionService: SessionService,
    private readonly chatService: ChatService,
    @Optional() @Inject('PRISMA_CLIENT') private readonly prisma?: PrismaClient,
    @Optional() private readonly attachmentService?: AttachmentService,
  ) {}

  @Get('sessions/:sessionId/pending-interaction')
  async getPendingChatInteraction(
    @Param('sessionId') sessionId: string,
    @Query('leafId') leafId: string | undefined,
    @Req() req: ChatRequestContext,
  ) {
    const userId = req.user?.dbId;
    if (!userId) throw new UnauthorizedException();
    const history = await this.sessionService.getMessages(sessionId, userId);
    const branch = messagePath(history, leafId || history.at(-1)?.id);
    return { interaction: await this.chatService.getPendingChatInteraction(sessionId, userId,
      branch.filter(message => message.role === 'user').slice(-32).map(message => message.id)) };
  }

  /** A9: server-derived todo projection for the session's latest Run. */
  @Get('sessions/:sessionId/todo')
  async getSessionTodo(@Param('sessionId') sessionId: string, @Req() req: ChatRequestContext) {
    const userId = req.user?.dbId;
    if (!userId) throw new UnauthorizedException();
    return { todo: await this.chatService.getSessionTodo(sessionId, userId) };
  }

  @Post('sessions/:sessionId/todo/confirm')
  async confirmSessionTodoStep(
    @Param('sessionId') sessionId: string, @Body() body: unknown, @Req() req: ChatRequestContext,
  ) {
    const userId = req.user?.dbId;
    if (!userId) throw new UnauthorizedException();
    const stepId = (body as { stepId?: unknown } | null)?.stepId;
    if (typeof stepId !== 'string' || !stepId || stepId.length > 80) {
      throw new BadRequestException('stepId is required');
    }
    return { todo: await this.chatService.confirmSessionTodoStep(sessionId, userId, stepId) };
  }

  /** A9 measurement reporting (replaces the localStorage-only log). */
  @Post('sessions/:sessionId/todo/measurement')
  async recordTodoMeasurement(
    @Param('sessionId') sessionId: string, @Body() body: unknown, @Req() req: ChatRequestContext,
  ) {
    const userId = req.user?.dbId;
    if (!userId) throw new UnauthorizedException();
    const raw = (body as { measurement?: unknown } | null)?.measurement;
    const parsed = raw === undefined ? undefined : todoMeasurementRecordSchema.safeParse(raw);
    if (parsed && !parsed.success) throw new BadRequestException('Invalid todo measurement record');
    return this.chatService.recordTodoMeasurement(sessionId, userId, parsed?.data);
  }

  @Get('sessions/:sessionId/usage')
  async getSessionTokenUsage(
    @Param('sessionId') sessionId: string,
    @Query('modelId') modelId: string | undefined,
    @Query('leafId') leafId: string | undefined,
    @Req() req: ChatRequestContext,
  ) {
    const userId = req.user?.dbId;
    if (!userId) throw new UnauthorizedException();
    const history = await this.sessionService.getMessages(sessionId, userId);
    const branch = messagePath(history, leafId || history.at(-1)?.id);
    return this.chatService.getSessionTokenUsage(sessionId, userId, normalizeAutoModelId(modelId),
      branch.filter(message => message.role === 'user').map(message => message.id));
  }

  /**
   * GET /api/chat/skills
   * 返回当前 Gateway 发现的所有技能列表（SKILL.md frontmatter）
   */
  @Public()
  @Get('skills')
  async getSkills() {
    const skills = await this.skillLoader.discover();
    return {
      success: true,
      skills: skills.map((s) => ({
        id: s.name,
        name: s.name,
        description: s.description,
        version: s.metadata?.version || '1.0.0',
        compatibility: s.compatibility,
        author: s.metadata?.author,
      })),
    };
  }

  /**
   * GET /api/chat/models
   * 返回当前 Gateway 可用的模型列表，并附带当前影子用户的持久化 ID
   */
  @Public()
  @Get('models')
  async getModels(@Req() req: any) {
    const models = this.skillOrchestrator.getAvailableModels();
    return {
      models,
      debug: {
        dbId: req.user?.dbId, // 验证影子用户 UUID
        workId: req.user?.workId,
        synced: !!req.user?.dbId,
      },
    };
  }

  /**
   * GET /api/chat/me
   * 返回当前登录用户的影子用户详情（由 SsoAuthGuard 注入）
   */
  @Get('me')
  async getMe(@Req() req: any) {
    // req.user 是由 SsoAuthGuard 在鉴权通过后注入的
    return {
      success: true,
      user: req.user,
      platform: 'Ocean Workbuddy',
      timestamp: new Date().toISOString(),
    };
  }

  /**
   * POST /api/chat
   * Web 端主聊天接口（SSE 直接流式）
   */
  @Post()
  async handleChatStream(
    @Body() rawBody: unknown,
    @Req() req: ChatRequestContext,
    @Res() res: Response,
  ) {
    const parsedBody = chatRequestSchema.safeParse(rawBody);
    if (!parsedBody.success) {
      throw new BadRequestException({
        message: 'Invalid chat request',
        issues: parsedBody.error.issues,
      });
    }
    const body = parsedBody.data;

    const requestId = Math.random().toString(36).substring(7);
    const messages = (
      body.messages ||
      (body.text ? [{ role: 'user' as const, content: body.text }] : [])
    ).map((message) => ({
      ...message,
      content: messageText(message),
    }));
    const sessionId: string | undefined = body.sessionId ?? undefined;

    // 提取最后一条用户消息文本，用于意图识别
    const userMessage: string =
      body.text ||
      (Array.isArray(messages) && messages.length > 0
        ? messageText(messages.at(-1))
        : '');
    const modelId: string | undefined = normalizeAutoModelId(body.modelId || body.model);

    console.log(
      `[Gateway] [${requestId}] Run mode. Employee: ${req.user?.workId} (${req.user?.dbId}), session: ${sessionId || 'none'}, msg: "${userMessage.slice(0, 60)}..."`,
    );

    const lastUserMessage = [...messages].reverse().find((message) => message.role === 'user');
    // History can contain skill parts, but a previous request is not an
    // authorization to select those skills again in the current Run.
    const selectionMessages = lastUserMessage ? [lastUserMessage] : [];
    const skillIdsFromParts = selectionMessages.flatMap((msg) =>
      msg.role === 'user' && Array.isArray(msg.parts)
        ? msg.parts.flatMap((part) => part.type === 'skill' && part.name ? [part.name] : [])
        : [],
    );

    const mergedSkillIds = [
      ...(body.skillIds || []),
      ...(body.activeSkills || []),
      ...(body.skills || []),
      ...(body.skillId ? [body.skillId] : []),
      ...skillIdsFromParts,
    ].filter(ref => ref !== 'clear' && ref !== 'prompt');

    // Session Binding Logic
    let finalSkillIds =
      mergedSkillIds.length > 0
        ? Array.from(new Set(mergedSkillIds))
        : undefined;

    // Phase 6 6b：Run 归属 Space——会话归属优先（防越权），body 兜底，默认 work。
    // 新会话（无 sessionId）按客户端当前 Space 创建；已有会话固定归属其创建时的 Space。
    let resolvedSpaceId: string = typeof body.spaceId === 'string' && body.spaceId ? body.spaceId : 'work';
    const dbUserId = req.user?.dbId;
    let selectedSessionSkill: string | undefined;
    // 工具按上下文加载：绑定读 Session 当前值（每条消息发送时判定，
    // 非会话打开时快照）；无会话按未绑定处理。
    let sessionBinding: ToolBindingContext = null;
    let sessionPermissionMode: 'manual' | 'auto' | 'bypass' | undefined;
    let sessionWorkspaceId: string | undefined;
    let sessionMemoryEnabled: boolean | null | undefined;
    if (sessionId) {
      if (!dbUserId) throw new UnauthorizedException();
      const session = await this.sessionService.getSessionById(sessionId, dbUserId);
      // 2.7: a synced CLI session is a read-only mirror of the local
      // transcript; continuing it here would be overwritten by the next
      // sync. Fork it to continue in the unified entry instead.
      if (session.cliSessionId && session.cliSyncEnabled) {
        throw new BadRequestException(
          'Synced CLI sessions are read-only; fork the session to continue it here',
        );
      }
      // #3: a Desktop-local session runs on the user's machine only;
      // the Gateway must never execute it (Web shows a read-only note).
      if (session.executionEnvironment === 'local') {
        throw new BadRequestException(
          'Local sessions run on Desktop and cannot be continued here',
        );
      }
      resolvedSpaceId = session.spaceId;
      sessionWorkspaceId = session.workspaceId ?? undefined;
      sessionBinding = session.binding ?? null;
      sessionMemoryEnabled = session.memoryEnabled;
      // A3: session mode comes from the Session row, never the request body.
      if (session.permissionMode === 'manual' || session.permissionMode === 'auto'
        || session.permissionMode === 'bypass') {
        sessionPermissionMode = session.permissionMode;
      }
      // Side chat (docs/specs/workspace-panels.md): an independent persisted session
      // owned by its main session. The turn runs in the side chat's
      // own history, but permission mode and workspace binding follow
      // the main session's current row — the same rule the local
      // surface applies by passing the main session's current mode —
      // and memory is off in both directions.
      if (session.kind === 'side-chat') {
        sessionMemoryEnabled = false;
        if (!session.parentSessionId) {
          throw new BadRequestException(
            'Side chat session has no main session',
          );
        }
        const parent = await this.sessionService.getSessionById(
          session.parentSessionId, dbUserId);
        if (parent.kind !== 'main'
            || parent.executionEnvironment === 'local'
            || (parent.cliSessionId && parent.cliSyncEnabled)) {
          throw new BadRequestException(
            'Side chat main session cannot run cloud turns',
          );
        }
        resolvedSpaceId = parent.spaceId;
        sessionWorkspaceId = parent.workspaceId ?? undefined;
        sessionBinding = parent.binding ?? null;
        sessionPermissionMode = parent.permissionMode === 'manual'
          || parent.permissionMode === 'auto'
          || parent.permissionMode === 'bypass'
          ? parent.permissionMode : undefined;
      }
      if (finalSkillIds && finalSkillIds.length > 0) {
        selectedSessionSkill = finalSkillIds[0];
      } else if (session.activeSkillId) {
        finalSkillIds = [session.activeSkillId];
      }
    }

    // Incognito (A5): no session row exists, so a sessionId alongside
    // it is a client bug — reject instead of silently persisting.
    if (body.incognito && sessionId) {
      throw new BadRequestException(
        'Incognito chat cannot carry a sessionId',
      );
    }
    // Memory synthesis (A5): global switch && session switch &&
    // not incognito. Stamped into Run metadata; the Worker re-checks
    // the global switch at injection/tool time.
    const memoryEnabled = !body.incognito
      && sessionMemoryEnabled !== false
      && (!dbUserId || !this.prisma
        || await memoryGloballyEnabled(this.prisma, dbUserId));

    // Issue 2: attachment ids only locate records. Claim them against
    // the authenticated owner + space membership + workspace before
    // persisted or sent to the model; foreign/legacy refs are 404 and
    // the stored refs are server-normalized from the records.
    let claimedAttachments: NormalizedAttachmentRef[] | undefined;
    if (lastUserMessage?.experimental_attachments?.length) {
      if (!dbUserId) throw new UnauthorizedException();
      if (!this.attachmentService) {
        throw new ServiceUnavailableException('Attachment service unavailable');
      }
      claimedAttachments = await this.attachmentService.claimForMessage({
        ownerUserId: dbUserId,
        spaceId: resolvedSpaceId,
        sessionId: sessionId ?? null,
        workspaceId: sessionWorkspaceId ?? null,
        refs: lastUserMessage.experimental_attachments,
      });
    }

    const intent = planningIntent(userMessage, body);
    // An unattended request cannot answer a review. Keep it read-only.
    const review = intent === 'review' && !body.nonInteractive && !!sessionId && !!dbUserId && !!lastUserMessage;
    const ctx: SkillContext = {
      ...(sessionPermissionMode && { interactionMode: sessionPermissionMode }),
      // Unified entry: escalation is invisible in the UI; absent means on.
      autoEscalation: body.autoEscalation !== false,
      memoryEnabled,
      ...(body.incognito && { incognito: true }),
      ...(intent !== 'execute' && !review && { planOnly: true }),
      ...(review && { reviewBeforeExecution: true }),
      userId: req.user?.workId || 'Anonymous',
      dbId: req.user?.dbId,
      source: 'web',
      userMessage,
      skillIds: finalSkillIds,
      // A1: attachment refs ride into Run metadata; the Worker resolves
      // them to file/text parts so the model actually sees the upload.
      ...(claimedAttachments?.length ? { attachments: claimedAttachments } : {}),
      // @ts-ignore
      search: body.search,
      // @ts-ignore
      knowledge: body.knowledge,
      // @ts-ignore
      spaceId: resolvedSpaceId,
    };

    // Validate before sending stream headers: a stale branch is an ordinary
    // client error, not a successful stream with silently truncated history.
    let branch: { parentId: string | null | undefined; messages: StoredChatMessage[] } | undefined;
    if (sessionId && dbUserId && lastUserMessage) {
      const history = await this.sessionService.getMessages(sessionId, dbUserId);
      const parentId = body.parentId === undefined ? (history.at(-1)?.id ?? null) : body.parentId;
      branch = { parentId, messages: messagePath(history, parentId, true) };
    }

    const stream = createUIMessageStream({
      execute: async ({ writer }) => {
        let runMessages = messages;
        let historyForRun: StoredChatMessage[] | undefined;
        let userMessageId: string | undefined;
        if (sessionId && branch && lastUserMessage) {
          const { parentId, messages: priorMessages } = branch;
          const userContent = messageText(lastUserMessage);

          userMessageId = await this.sessionService.addMessage(sessionId, {
            role: 'user',
            content: userContent,
            parentId,
            parts: lastUserMessage.parts,
            attachments: claimedAttachments,
          });
          historyForRun = priorMessages;
          runMessages = [
            { role: 'user', content: userContent },
          ];
        }

        const abort = body.nonInteractive ? new AbortController() : undefined;
        const onClose = () => {
          if (!res.writableEnded) abort?.abort(new Error('Non-interactive client disconnected.'));
        };
        if (abort) {
          res.once('close', onClose);
          if (res.destroyed) onClose();
        }
        try {
          await this.chatService.runChatStream(
            runMessages,
            ctx,
            modelId,
            sessionId,
            (chunk: UIMessageChunk) => writer.write(chunk),
            body.reasoningEffort,
            historyForRun && userMessageId ? {
              userMessageId,
              messages: historyForRun.map(({ id, parentId, role, content, parts, experimental_attachments }) => ({
                id, parentId,
                role, text: content.slice(0, 8_000),
                runId: Array.isArray(parts) ? parts.find(part => part?.type === 'text')?.completedRunId : undefined,
                // Historical attachments replay by reference too (A1);
                // cap the raw DB value, the resolver validates each ref.
                ...(Array.isArray(experimental_attachments) && experimental_attachments.length
                  ? { attachments: experimental_attachments.slice(0, 10) }
                  : {}),
              })),
            } : undefined,
            body.nonInteractive,
            abort?.signal,
            body.maxTurns,
            body.systemPrompt,
            body.appendSystemPrompt,
            // 唯一判定点：优先级 总开关 > 分组天花板 > 显式 toolNames。
            // 总开关关 ⇒ []（绑定不豁免，显式也不能放大）；
            // ceiling = 分组 ∩ 产品天花板一处求交，显式只能收窄。
            // run 创建后 toolNames 定格进 metadata，中途换仓不影响在跑 run。
            resolveContextToolNames({
              binding: sessionBinding,
              autoEscalation: body.autoEscalation !== false,
              explicitToolNames: body.toolNames,
              productCeiling: gatewayProductToolNames(),
              memoryEnabled,
              // Issue 11: composer 联网开关与本地同一口径，显式关
              // 时 web 工具不进本回合工具面。
              search: body.search,
              knowledge: body.knowledge,
            }),
            body.nonInteractive === true && body.sdkApproval === true,
          );
          if (sessionId && dbUserId && selectedSessionSkill) {
            // Do not save an invalid selection when Run creation rejects it.
            try {
              await this.sessionService.updateSession(sessionId, dbUserId, { activeSkillId: selectedSessionSkill });
            } catch (error) {
              console.warn('[Gateway] Could not save the selected session skill', error);
            }
          }
        } finally {
          if (abort) res.removeListener('close', onClose);
        }

      },
      onError: (error) => {
        console.error(`[Gateway] [${requestId}] Stream error:`, error);
        return 'Chat request failed.';
      },
    });

    await pipeUIMessageStreamToResponse({
      response: res,
      status: 200,
      stream,
    });
  }

  /**
   * POST /api/chat/generate-title
   * 为对话生成摘要标题
   */
  @Public()
  @Post('generate-title')
  async generateTitle(@Body() rawBody: unknown) {
    const parsedBody = generateTitleRequestSchema.safeParse(rawBody);
    if (!parsedBody.success) {
      throw new BadRequestException({
        message: 'Invalid title request',
        issues: parsedBody.error.issues,
      });
    }
    const { message, modelId } = parsedBody.data;

    const title = await this.skillOrchestrator.generateTitle(message, normalizeAutoModelId(modelId));
    return { success: true, title };
  }

  /**
   * POST /api/chat/autocomplete
   * AI 智能补全 (Ghost Text)
   */
  @Public()
  @Post('autocomplete')
  async autocomplete(@Body() rawBody: unknown) {
    const parsedBody = autocompleteRequestSchema.safeParse(rawBody);
    if (!parsedBody.success) {
      throw new BadRequestException({
        message: 'Invalid autocomplete request',
        issues: parsedBody.error.issues,
      });
    }
    const { prefix } = parsedBody.data;
    if (!prefix || prefix.length < 3) return { completion: '' };

    const completion = await this.skillOrchestrator.autocomplete(prefix);
    return { completion };
  }

  /** Authenticated cloud transcription shared by CLI and browser hosts. */
  @Post('audio/transcribe')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_SPEECH_AUDIO_BYTES } }))
  async transcribeAudio(
    @UploadedFile() file: Express.Multer.File,
    @Res({ passthrough: true }) response?: Response,
  ) {
    if (!file?.buffer?.length || file.buffer.length > MAX_SPEECH_AUDIO_BYTES) {
      throw new BadRequestException('Audio must be non-empty and at most 24 MiB.');
    }
    const controller = new AbortController();
    const disconnect = () => { if (!response?.writableFinished) controller.abort(); };
    response?.once('close', disconnect);
    if (response?.destroyed) controller.abort();
    try {
      const text = await speechProvider.transcribe({
        bytes: new Uint8Array(file.buffer), filename: file.originalname, mediaType: file.mimetype,
      }, controller.signal);
      return { success: true, text };
    } catch (error) {
      if (error instanceof SpeechProviderUnavailableError) throw new ServiceUnavailableException(error.message);
      throw new BadGatewayException('Speech provider failed.');
    } finally {
      response?.off('close', disconnect);
    }
  }
  /** Explicitly enabled browser direct STT: purpose-bound single-use token only. */
  @Post('audio/realtime-session')
  async createRealtimeAudioSession(@Req() req: ChatRequestContext, @Res({ passthrough: true }) response: Response) {
    return this.issueRealtimeSpeechSession(req, response, process.env.ELEVENLABS_REALTIME_BROWSER_ENABLED === 'true');
  }

  /** Same authenticated token budget, separately opt-in CLI direct STT. */
  @Post('audio/realtime-cli-session')
  async createRealtimeCliAudioSession(@Req() req: ChatRequestContext, @Res({ passthrough: true }) response: Response) {
    return this.issueRealtimeSpeechSession(req, response, process.env.ELEVENLABS_REALTIME_CLI_ENABLED === 'true');
  }

  private async issueRealtimeSpeechSession(req: ChatRequestContext, response: Response, enabled: boolean) {
    if (!req.user?.dbId) throw new UnauthorizedException();
    response.setHeader('Cache-Control', 'no-store');
    if (!enabled) return { mode: 'recorded' };
    const base = (process.env.ELEVENLABS_BASE_URL || 'https://api.elevenlabs.io/v1').replace(/\/+$/, '');
    if (base !== 'https://api.elevenlabs.io/v1') throw new ServiceUnavailableException('Realtime direct speech is not configured.');
    if (!this.speechTokenBudget.take(req.user.dbId)) {
      throw new HttpException('Realtime speech session limit reached.', HttpStatus.TOO_MANY_REQUESTS);
    }
    const owner = new AbortController();
    const disconnect = () => { if (!response.writableFinished) owner.abort(); };
    response.once('close', disconnect);
    if (response.destroyed) owner.abort();
    try {
      const { token } = await createRealtimeSpeechToken(owner.signal);
      return { mode: 'realtime', token };
    } catch (error) {
      if (error instanceof SpeechProviderUnavailableError) throw new ServiceUnavailableException(error.message);
      throw new BadGatewayException('Realtime speech authorization failed.');
    } finally {
      owner.abort();
      response.off('close', disconnect);
    }
  }

  /** Bounded PCM replay through the realtime STT protocol (not live microphone capture). */
  @Post('audio/transcribe-live')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: REALTIME_PCM_MAX_BYTES } }))
  async transcribeLiveAudio(@UploadedFile() file: Express.Multer.File, @Res({ passthrough: true }) response?: Response) {
    const length = file?.buffer?.length ?? 0;
    if (!file || !/\.pcm$/i.test(file.originalname) || length < REALTIME_PCM_MIN_BYTES ||
        length > REALTIME_PCM_MAX_BYTES || length % 2) {
      throw new BadRequestException('Expected 0.1–30 seconds of raw 16 kHz mono PCM16 LE audio (.pcm).');
    }
    const owner = new AbortController();
    const signal = AbortSignal.any([owner.signal, AbortSignal.timeout(50_000)]);
    const disconnect = () => { if (!response?.writableFinished) owner.abort(); };
    response?.once('close', disconnect);
    if (response?.destroyed) owner.abort();
    try {
      const text = await speechProvider.transcribePcm(new Uint8Array(file.buffer), signal);
      return { success: true, text };
    } catch (error) {
      if (error instanceof SpeechProviderUnavailableError) throw new ServiceUnavailableException(error.message);
      throw new BadGatewayException('Realtime speech provider failed.');
    } finally {
      owner.abort();
      response?.off('close', disconnect);
    }
  }

  /** Authenticated settled-text speech stream; voice and model are server-owned. */
  @Post('audio/synthesize')
  async synthesizeAudio(@Body() body: unknown, @Res() response: Response) {
    const text = body && typeof body === 'object' && 'text' in body ? body.text : undefined;
    if (typeof text !== 'string' || !text.trim() || text.length > MAX_SPEECH_TEXT_LENGTH) {
      throw new BadRequestException('Speech text must be non-empty and at most 2000 characters.');
    }
    const mode = body && typeof body === 'object' && 'mode' in body ? body.mode : 'narration';
    if (mode !== 'narration' && mode !== 'realtime') throw new BadRequestException('Unsupported speech mode.');
    await this.streamSpeechAudio(response, signal => mode === 'realtime' ? speechProvider.synthesizeRealtime(text, signal) : speechProvider.synthesize(text, signal));
  }

  /** Explicit read-out of an owned Run; no new Run or automatic narration. */
  @Post('audio/read-run')
  async readRunAudio(@Body() body: unknown, @Req() req: ChatRequestContext, @Res() response: Response) {
    if (!req.user?.dbId) throw new UnauthorizedException();
    const runId = body && typeof body === 'object' && 'runId' in body ? body.runId : undefined;
    if (typeof runId !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(runId)) throw new BadRequestException('Invalid Run id.');
    if (process.env.ELEVENLABS_REALTIME_RUN_ENABLED !== 'true') throw new ServiceUnavailableException('Run speech is disabled.');
    const source = await this.chatService.openRunSpeechText(runId, req.user.dbId);
    if (!this.runSpeechBudget.take(req.user.dbId)) throw new HttpException('Run speech session limit reached.', HttpStatus.TOO_MANY_REQUESTS);
    await this.streamSpeechAudio(response, signal => speechProvider.synthesizeRealtime(source, signal));
  }

  private async streamSpeechAudio(response: Response, createAudio: (signal: AbortSignal) => ReadableStream<Uint8Array> | Promise<ReadableStream<Uint8Array>>) {
    const owner = new AbortController();
    const signal = AbortSignal.any([owner.signal, AbortSignal.timeout(120_000)]);
    const disconnect = () => { if (!response.writableFinished) owner.abort(); };
    response.once('close', disconnect);
    if (response.destroyed) owner.abort();
    try {
      const audio = await createAudio(signal);
      const reader = audio.getReader();
      let first: ReadableStreamReadResult<Uint8Array>;
      try {
        // Detect provider failure before writing binary response headers.
        first = await reader.read();
        signal.throwIfAborted();
        if (first.done || !first.value.byteLength || first.value.byteLength > MAX_SPEECH_AUDIO_BYTES) throw new Error('Invalid speech stream.');
      } catch (error) {
        await reader.cancel().catch(() => undefined);
        reader.releaseLock();
        throw error;
      }
      async function* chunks() {
        let total = first.value!.byteLength;
        try {
          signal.throwIfAborted();
          yield first.value!;
          while (true) {
            signal.throwIfAborted();
            const next = await reader.read();
            signal.throwIfAborted();
            if (next.done) {
              if (!total) throw new Error('Empty speech stream.');
              return;
            }
            total += next.value.byteLength;
            if (total > MAX_SPEECH_AUDIO_BYTES) throw new Error('Speech output too large.');
            yield next.value;
          }
        } finally {
          await reader.cancel().catch(() => undefined);
          reader.releaseLock();
        }
      }
      response.status(200);
      response.setHeader('Content-Type', 'audio/mpeg');
      response.setHeader('Cache-Control', 'no-store');
      await pipeline(Readable.from(chunks()), response, { signal });
    } catch (error) {
      owner.abort();
      if (response.destroyed) return;
      if (response.headersSent) { response.destroy(); return; }
      if (error instanceof SpeechProviderUnavailableError) throw new ServiceUnavailableException(error.message);
      throw new BadGatewayException('Speech provider failed.');
    } finally {
      owner.abort();
      response.off('close', disconnect);
    }
  }

}
