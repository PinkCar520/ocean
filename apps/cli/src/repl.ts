import { interactionModes, policyLabel, selectedPolicy } from '@ocean/contracts';
import { exportConversation } from './commands/export.js';
import { sessionDiagnosticKey } from './observability/sessionScope.js';
import { buildDebugPrompt } from './skills/bundled/debug.js';
import { diagnosticCommand } from './observability/debugLog.js';
import { builtinCommandName, isCommandInvocation } from './ui/commands/slashCommands.js';
import { resolveResumeSession, resumableSessions, safeSessionText } from './utils/resumeSessions.js';
import { StdioSdkMcpHost } from './mcp/stdio-sdk-transport.js';
import { StdioApproval } from './approval/stdio-approval.js';
import type { PermissionMode } from '@ocean/core/permission-policy';
import { LifecycleHooks, createSessionLifecycle } from './utils/lifecycle-hooks.js';
/**
 * Ocean REPL - Entry point for interactive mode
 * Uses Ink UI for rich terminal experience
 */
import type { ModelMessage } from 'ai';
import type { CliConfig, LoadedSkill, ToolContext } from './types.js';
import { createModelRouter } from './llm/model-router.js';
import { cliConfigFromEnv } from './llm/cli-config.js';
import { preferencePath } from './llm/modelSelection.js';
import { INTERACTIVE_MODEL_TURN_LIMIT, runOceanCoreLocal, runOceanCoreEphemeral } from './llm/core-local-runtime.js';
import { createCliToolAuthorization } from './tools/core-tool-authorization.js';
import { createCliClassifier } from './llm/auto-classifier.js';
import { formatToolList } from '@ocean/local-tools/tools/tool-list.js';
import { compactContext, type Compaction } from './llm/compaction.js';
import { manualCompactSession } from './llm/manualCompact.js';
import { maybeExtractSessionMemory, sessionMemoryEnabled } from './llm/sessionMemoryExtraction.js';
import {
  buildSystemPrompt,
  TurnInterruptedError,
  runChatLoop,
  normalizeApprovalHandler,
  runChatLoopViaGateway,
  type OceanPromptEvent,
} from './llm/chat.js';
import { resolveApiKey } from './utils/auth.js';
import { gatewayPrintSession } from './llm/gateway-session.js';
import { maybeSyncCliSession, runCliSyncCommand } from './llm/cli-session-sync.js';
import { beginCliTurnCapture, createCheckpointBannerSink, createCliRewind, runCliRewindCommand } from './cli-rewind.js';
import { toAgentToolSet, createAgentMcpHost } from './tools/index.js';
import { createGatewayApprovalHandler } from './approval/gateway-approval.js';
import { discoverSkills } from './skills/loader.js';
import { SkillAvailability } from './skills/availability.js';
import { McpClientManager } from './mcp/client.js';
import { SessionStore, type StoredSession } from './utils/session-store.js';
import { formatTodoState } from './tools/task-plan.js';
import { PermissionPolicy, defaultSessionPermissionGrants } from '@ocean/local-tools/utils/permission-policy.js';
import { runInkApp } from './ui/App.js';
import * as path from 'node:path';
import * as fs from 'node:fs';
import chalk from 'chalk';
import readline from 'node:readline';
import { z } from 'zod';
import ora from 'ora';

interface ReplOptions {
  userId: string;
  workspace: string;
  singleQuery?: string;
  print?: 'text' | 'json' | 'stream-json';
  resume?: string;
  resumePicker?: boolean;
  newSessionId?: string;
  forkSession?: boolean;
  forkAt?: string;
  continueSession?: boolean;
  persistSession?: boolean;
  permissionMode?: PermissionMode;
  stdioPermission?: boolean;
  approvalHost?: StdioApproval;
  mcpManager?: McpClientManager;
  commandPermissionSettings?: ToolContext['commandPermissionSettings'];
  permissionSources?: ToolContext['permissionSources'];
  commandAdditionalDirectories?: readonly string[];
  toolNames?: ReadonlySet<string>;
  modelId?: string;
  maxTurns?: number;
  systemPrompt?: string;
  appendSystemPrompt?: string;
  /** 通过 Gateway Run API 执行（第 3 条：CLI 接入统一 Run API） */
  gateway?: boolean;
  remoteWorkspaceId?: string;
  sessionLifecycle?: ReturnType<typeof createSessionLifecycle>;
}

/**
 * Run the interactive REPL
 * - Single query mode: shared durable Agent Core (legacy opt-out supported)
 * - Interactive mode: Ink UI if TTY, otherwise readline fallback
 */
export async function runRepl(options: ReplOptions) {
  // Single query mode - use simple text approach
  if (options.singleQuery !== undefined) {
    if (!options.print) {
      await runSingleQuery(options, (text) => process.stdout.write(text));
      process.exit(0);
    }
    await printSingleQuery(options, options.print);
    return;
  }

  // 交互模式暂不支持 --gateway（Ink UI 绑定本地 runChatLoop），明确提示回退本地
  if (options.gateway) {
    console.log(
      chalk.yellow('[Ocean] 交互模式暂不支持 --gateway，继续使用本地模型直连。'),
    );
    console.log(
      chalk.gray('（单轮查询 ocean "问题" --gateway 走统一 Run API）'),
    );
  }

  // Check if stdin is a TTY (interactive terminal)
  // Ink requires raw mode which only works with TTY
  if (process.stdin.isTTY) {
    // Use Ink UI for interactive terminal
    await runInkApp({
      userId: options.userId,
      modelId: options.modelId,
      workspace: options.workspace,
      continueSession: options.continueSession,
      resume: options.resume,
      resumePicker: options.resumePicker,
      newSessionId: options.newSessionId,
      forkSession: options.forkSession,
      commandAdditionalDirectories: options.commandAdditionalDirectories,
    });
  } else {
    // Fallback to readline for piped/non-TTY input
    await runReadlineRepl(options);
  }
}

async function printSingleQuery(
  options: ReplOptions,
  format: NonNullable<ReplOptions['print']>,
  requestId?: string,
  turn?: { controller: AbortController; onSession: (id: string) => void },
) {
  const writeEvent = (event: object) => process.stdout.write(`${JSON.stringify({ ...event, ...(requestId && { requestId }) })}\n`);
  let answer = '';
  let activeSessionId: string | undefined;
  const controller = turn?.controller ?? new AbortController();
  const abort = () => controller.abort(new Error('Execution interrupted.'));
  process.once('SIGINT', abort);
  try {
    const sessionId = await runSingleQuery(options, (text) => {
      if (format === 'text') process.stdout.write(text);
      else if (format === 'stream-json') writeEvent({ type: 'text_delta', delta: text });
      else answer += text;
    }, controller.signal, (event) => {
      if (event.type === 'session') {
        activeSessionId = event.sessionId;
        turn?.onSession(event.sessionId);
      }
      if (format === 'stream-json') writeEvent(event);
    }, reason => controller.abort(reason));
    controller.signal.throwIfAborted();
    if (format === 'text') process.stdout.write('\n');
    else {
      const result = { type: 'result', status: 'succeeded', sessionId };
      writeEvent(format === 'json' ? { ...result, text: answer } : result);
    }
    return sessionId;
  } catch (error) {
    if (format !== 'text') {
      const interrupted = controller.signal.aborted || error instanceof TurnInterruptedError;
      writeEvent({ type: 'result', status: interrupted && turn ? 'interrupted' : 'failed', sessionId: activeSessionId, error: error instanceof Error ? error.message : String(error) });
    }
    throw error;
  } finally {
    process.removeListener('SIGINT', abort);
  }
}

const printInputSchema = z.object({
  type: z.literal('user'),
  text: z.string().trim().min(1).max(512 * 1024),
  id: z.string().min(1).max(200).optional(),
}).strict();

const printControlEnvelope = z.object({
  type: z.literal('control_request'),
  request_id: z.string().min(1).max(200),
  request: z.unknown(),
});
const printControlRequest = z.discriminatedUnion('subtype', [
  z.object({
    subtype: z.literal('initialize'),
    systemPrompt: z.string().max(256 * 1024).optional(),
    appendSystemPrompt: z.string().max(256 * 1024).optional(),
    sdkMcpServers: z.array(z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/)).max(32).optional(),
  }).strict(),
  z.object({ subtype: z.literal('interrupt') }).strict(),
  z.object({ subtype: z.literal('mcp_status') }).strict(),
  z.object({
    subtype: z.literal('mcp_set_servers'),
    servers: z.record(z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/), z.object({ type: z.string() }))
      .refine(servers => Object.keys(servers).length <= 32),
  }).strict(),
  z.object({ subtype: z.literal('mcp_message'), server_name: z.string(), message: z.unknown() }).strict(),
  z.object({ subtype: z.literal('mcp_reconnect'), serverName: z.string().min(1).max(200) }).strict(),
  z.object({ subtype: z.literal('mcp_toggle'), serverName: z.string().min(1).max(200), enabled: z.boolean() }).strict(),
  z.object({ subtype: z.literal('set_model'), model: z.string().min(1).max(200).optional() }).strict(),
  z.object({
    subtype: z.literal('set_permission_mode'),
    mode: z.enum(['manual', 'auto', 'bypass']),
  }).strict(),
]);

export async function runPrintStream(options: ReplOptions, replay: boolean) {
  if (options.persistSession === false) {
    throw new Error('Structured multi-turn input requires session persistence.');
  }
  const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  const write = (event: object) => { process.stdout.write(`${JSON.stringify(event)}\n`); };
  const approvalHost = options.stdioPermission ? new StdioApproval(write) : undefined;
  const mcpManager = options.gateway ? undefined : new McpClientManager({ workspacePath: options.workspace });
  const sdkMcpHost = mcpManager ? new StdioSdkMcpHost(write) : undefined;
  let sdkMcpServers: string[] = [];
  let mcpReady: Promise<void> | undefined;
  const initializeMcp = () => mcpReady ??= mcpManager!.loadConfig().then(async () => {
    if (sdkMcpHost) mcpManager!.addSdkServers(sdkMcpServers, name => sdkMcpHost.transport(name));
    await mcpManager!.connectAll();
  });
  const controlResponse = (id: string, response?: object, error?: string) => write({
    type: 'control_response',
    response: error !== undefined
      ? { subtype: 'error', request_id: id, error }
      : { subtype: 'success', request_id: id, response },
  });
  const sessionLifecycle = createSessionLifecycle();
  let sessionId = options.resume;
  let newSessionId = options.newSessionId;
  let continueSession = options.continueSession;
  let forkSession = options.forkSession;
  let initialized = false;
  let activeTurn: AbortController | undefined;
  let pending = 0;
  let queue = Promise.resolve();
  let failed = false;
  let failure: unknown;

  const submit = (text: string, id?: string) => {
    if (pending >= 128) throw new Error('Too many pending structured input messages.');
    pending++;
    initialized = true;
    const turnOptions = options;
    queue = queue.then(async () => {
      if (failed) return;
      const controller = new AbortController();
      activeTurn = controller;
      if (replay) write({ type: 'user', text, requestId: id });
      try {
        if (mcpManager) await initializeMcp().catch(error => console.warn('[MCP] MCP setup failed:', error.message));
        await printSingleQuery({
          ...turnOptions,
          sessionLifecycle,
          approvalHost,
          mcpManager,
          singleQuery: text,
          print: 'stream-json',
          resume: sessionId,
          newSessionId,
          continueSession,
          forkSession,
          forkAt: forkSession ? turnOptions.forkAt : undefined,
        }, 'stream-json', id, {
          controller,
          onSession: (id) => {
            sessionId = id;
            newSessionId = undefined;
            continueSession = false;
            forkSession = false;
          },
        });
      } catch (error) {
        if (!controller.signal.aborted && !(error instanceof TurnInterruptedError)) throw error;
      } finally {
        activeTurn = undefined;
      }
    }).catch(error => {
      failed = true;
      failure = error;
      input.close();
    }).finally(() => {
      pending--;
    });
  };

  try {
    if (options.singleQuery?.trim()) submit(options.singleQuery);
    for await (const line of input) {
      if (failed) break;
      if (!line.trim()) continue;
      if (Buffer.byteLength(line) > 1024 * 1024) throw new Error('Structured input message is too large.');
      const decoded: unknown = JSON.parse(line);
      if (decoded && typeof decoded === 'object' && 'type' in decoded && decoded.type === 'control_response') {
        approvalHost?.receive(decoded);
        sdkMcpHost?.receive(decoded);
        continue;
      }
      if (!decoded || typeof decoded !== 'object' || !('type' in decoded) || decoded.type !== 'control_request') {
        const message = printInputSchema.parse(decoded);
        submit(message.text, message.id);
        continue;
      }
      const envelope = printControlEnvelope.parse(decoded);
      const parsed = printControlRequest.safeParse(envelope.request);
      let error: string | undefined;
      let response: object | undefined;
      if (!parsed.success) {
        error = 'Unsupported or invalid control request.';
      } else {
        const request = parsed.data;
        switch (request.subtype) {
          case 'initialize':
            if (initialized) {
              error = 'Already initialized.';
            } else if (request.sdkMcpServers?.length && (!sdkMcpHost || mcpReady)) {
              error = 'SDK MCP servers must be declared before starting local MCP.';
            } else {
              initialized = true;
              sdkMcpServers = [...new Set(request.sdkMcpServers ?? [])];
              options = {
                ...options,
                systemPrompt: request.systemPrompt ?? options.systemPrompt,
                appendSystemPrompt: request.appendSystemPrompt ?? options.appendSystemPrompt,
              };
              response = { pid: process.pid };
            }
            break;
          case 'mcp_set_servers': {
            if (!mcpManager || !sdkMcpHost) {
              error = 'SDK MCP servers are currently available for local execution.';
              break;
            }
            if (pending >= 128) {
              error = 'Too many queued operations.';
              break;
            }
            pending++;
            const id = envelope.request_id;
            queue = queue.then(async () => {
              if (failed) return;
              const names: string[] = [];
              const unsupported: Record<string, string> = Object.create(null);
              for (const [name, config] of Object.entries(request.servers)) {
                if (config.type === 'sdk') names.push(name);
                else unsupported[name] = 'Only SDK-hosted servers can be added through this control channel.';
              }
              let change;
              try {
                await initializeMcp();
                change = await mcpManager.replaceSdkServers(names, name => sdkMcpHost.transport(name));
              } catch (cause) {
                controlResponse(id, undefined, cause instanceof Error ? cause.message : String(cause));
                return;
              }
              controlResponse(id, { ...change, errors: { ...unsupported, ...change.errors } });
              for (const name of change.added) await mcpManager.configureServer(name);
            }).catch(cause => {
              failed = true;
              failure = cause;
              input.close();
            }).finally(() => { pending--; });
            continue;
          }
          case 'mcp_message':
            if (!sdkMcpHost?.notify(request.server_name, request.message)) error = 'Invalid SDK MCP notification or unknown server.';
            break;
          case 'mcp_status':
          case 'mcp_toggle':
          case 'mcp_reconnect': {
            if (!mcpManager) {
              error = 'MCP controls are currently available for local execution.';
              break;
            }
            const id = envelope.request_id;
            if (request.subtype === 'mcp_status') {
              if (mcpReady) {
                controlResponse(id, { mcpServers: mcpManager.getServerStatuses() });
              } else {
                const ready = initializeMcp();
                queue = queue.then(() => ready).then(
                  () => controlResponse(id, { mcpServers: mcpManager.getServerStatuses() }),
                  () => controlResponse(id, undefined, 'Unable to initialize MCP configuration.'),
                );
              }
            } else if (pending >= 128) {
              error = 'Too many queued operations.';
              break;
            } else {
              pending++;
              queue = queue.then(async () => {
                if (failed) return;
                try {
                  await initializeMcp();
                  await mcpManager.configureServer(request.serverName, request.subtype === 'mcp_toggle' ? request.enabled : undefined);
                  const status = mcpManager.getServerStatuses().find(server => server.name === request.serverName);
                  if (status?.status === 'failed' || status?.status === 'needs-auth') {
                    controlResponse(id, undefined, `MCP server ${request.serverName}: ${status.status}.`);
                  } else {
                    controlResponse(id, { mcpServers: mcpManager.getServerStatuses() });
                  }
                } catch (cause) {
                  controlResponse(id, undefined, cause instanceof Error ? cause.message : String(cause));
                }
              }).finally(() => { pending--; });
            }
            continue;
          }
          case 'interrupt':
            activeTurn?.abort(new Error('Execution interrupted.'));
            break;
          case 'set_model':
            options = { ...options, modelId: request.model === 'default' ? undefined : request.model };
            break;
          case 'set_permission_mode':
            if (options.gateway) error = 'Changing permission mode is only available for local execution.';
            else options = { ...options, permissionMode: request.mode };
            break;
        }
      }
      controlResponse(envelope.request_id, response, error);
    }
    approvalHost?.close();
    await sdkMcpHost?.close();
    await queue;
    if (failed) throw failure;
  } catch (error) {
    failed = true;
    activeTurn?.abort(error);
    approvalHost?.close();
    await sdkMcpHost?.close();
    await queue;
    throw error;
  } finally {
    input.close();
    try { await sessionLifecycle.close(); }
    finally { await mcpManager?.disconnectAll(); }
  }
}

/**
 * Run a single query without Ink UI (for scripting/CI)
 */
async function runSingleQuery(
  options: ReplOptions,
  onText: (text: string) => void,
  signal?: AbortSignal,
  onEvent?: (event: OceanPromptEvent) => void,
  interruptTurn?: (reason: Error) => void,
) {
  signal?.throwIfAborted();
  const query = options.singleQuery;
  if (query === undefined) return;

  // 第 3 条：--gateway 时走统一 Run API（Gateway worker 执行，工具/审批/审计入 Run）
  if (options.gateway) {
    const gatewayUrl =
      process.env.OCEAN_GATEWAY_URL || 'http://localhost:3000';
    const apiKey = await resolveApiKey();
    if (!apiKey) {
      if (options.print) throw new Error('--gateway requires authentication. Run ocean login first.');
      console.log(chalk.yellow('[Ocean] --gateway 需要 API Key，请先运行 ocean login'));
      return;
    }
    if (!options.print) {
      console.log(chalk.cyan(`[Ocean] Query: ${query}`));
      console.log(chalk.cyan(`[Ocean] User: ${options.userId}`));
      console.log(chalk.cyan(`[Ocean] Gateway: ${gatewayUrl} (Run API)\n`));
    }
    try {
      const sessionId = (options.print || options.resume || options.continueSession) && options.persistSession !== false
        ? await gatewayPrintSession({
          gatewayUrl, apiKey, continueSession: options.continueSession, resume: options.resume, forkSession: options.forkSession, forkAt: options.forkAt, workspaceId: options.remoteWorkspaceId, signal,
        })
        : undefined;
      if (sessionId) onEvent?.({ type: 'session', sessionId });
      await runChatLoopViaGateway({
        gatewayUrl,
        apiKey,
        input: query,
        sessionId,
        modelId: options.modelId,
        maxTurns: options.maxTurns,
        toolNames: options.toolNames && [...options.toolNames],
        approvalHost: options.approvalHost?.request.bind(options.approvalHost),
        systemPrompt: options.systemPrompt,
        appendSystemPrompt: options.appendSystemPrompt,
        nonInteractive: Boolean(options.print),
        onText,
        onEvent,
        signal,
      });
      if (!options.print) process.stdout.write('\n');
      return sessionId;
    } catch (err: any) {
      if (options.print) throw err;
      console.log(chalk.red(`[Ocean] Gateway error: ${err.message}`));
    }
    return;
  }

  if (!options.print) {
    console.log(chalk.cyan(`[Ocean] Query: ${query}`));
    console.log(chalk.cyan(`[Ocean] User: ${options.userId}`));
    console.log(chalk.cyan(`[Ocean] Workspace: ${options.workspace}\n`));
  }

  // Load config
  const cliConfig: CliConfig = {
    ...cliConfigFromEnv(),
    userId: options.userId,
    workspacePath: options.workspace,
  };

  const modelRouter = createModelRouter(cliConfig);

  // Load skills
  const skills: LoadedSkill[] = new SkillAvailability(discoverSkills(options.workspace, undefined, options.commandAdditionalDirectories), options.workspace).enabled;

  // Persistence selects a storage port, not a different Agent Loop.
  const sessionStore = options.persistSession !== false ? new SessionStore() : undefined;
  let session = sessionStore && (
    options.continueSession
      ? options.forkSession
        ? resumableSessions(await sessionStore.list(options.workspace))[0]
        : await sessionStore.latestOrCreate(options.workspace)
      : options.resume
        ? await resolveResumeSession(sessionStore, options.workspace, options.resume)
        : await sessionStore.create(options.workspace, 'New session', options.newSessionId)
  );
  if (options.forkSession && sessionStore) {
    if (!session) throw new Error('No saved session is available to fork.');
    session = await sessionStore.fork(session.id, options.workspace, options.newSessionId);
  }
  const sessionId = session?.id;
  if (sessionId) onEvent?.({ type: 'session', sessionId });

  // MCP tools
  const mcpManager = options.mcpManager ?? new McpClientManager(cliConfig);
  if (!options.mcpManager) {
    try {
      await mcpManager.loadConfig();
      await mcpManager.connectAll();
    } catch (error) {
      console.warn(`[MCP] MCP setup failed: ${(error as Error).message}`);
    }
  }

  // Build tools
  const toolContext: ToolContext = {
    cwd: options.workspace,
    userId: options.userId,
    sessionId: sessionId ?? Math.random().toString(36).substring(2, 15),
    permissionMode: options.permissionMode,
    commandPermissionSettings: options.commandPermissionSettings,
    permissionSources: options.permissionSources,
    commandAdditionalDirectories: options.commandAdditionalDirectories,
  };
  const availableTools = await toAgentToolSet(toolContext, mcpManager, skills, sessionStore);
  const tools = options.toolNames
    ? Object.fromEntries(Object.entries(availableTools).filter(([name]) => options.toolNames!.has(name)))
    : availableTools;

  // 审批门：CLI 负责执行，审批弹在对话窗口（Web 审批面板）——有 API Key 时启用
  const apiKey = options.print ? null : await resolveApiKey();
  const gatewayApproval = apiKey
    ? createGatewayApprovalHandler({
        gatewayUrl: process.env.OCEAN_GATEWAY_URL || 'http://localhost:3000',
        apiKey,
        sessionId: toolContext.sessionId,
        workspacePath: toolContext.cwd,
      })
    : undefined;

  const spinner = options.print ? undefined : ora(chalk.cyan('Thinking...')).start();

  // Policy instance used for drift detection during approval.
  const approvalPolicy = new PermissionPolicy(options.workspace, undefined, {
    mode: options.permissionMode,
    settings: options.commandPermissionSettings,
    sources: options.permissionSources,
    additionalDirectories: options.commandAdditionalDirectories,
    sessionId: toolContext.sessionId,
  });

  const sessionLifecycle = options.sessionLifecycle ?? createSessionLifecycle();
  try {
    const model = modelRouter.getModel(options.modelId);
    const loadHooks = () => LifecycleHooks.load(options.workspace, undefined, undefined, () => model);
    await sessionLifecycle.open(toolContext.sessionId,
      options.resume || options.forkSession || (options.continueSession && session?.messages.length) ? 'resume' : 'startup', loadHooks);
    signal?.throwIfAborted();
    const hooks = loadHooks();
    const submitted = await hooks.run('UserPromptSubmit', { prompt: query }, signal);
    signal?.throwIfAborted();
    if (submitted.blocked) throw new Error(submitted.reason || 'UserPromptSubmit hook blocked submission.');
    const basePrompt = options.systemPrompt ?? buildSystemPrompt(options.userId, skills, options.workspace, undefined, approvalPolicy);
    const systemPrompt = options.appendSystemPrompt ? `${basePrompt}\n\n${options.appendSystemPrompt}` : basePrompt;
    const approvalHandler: Parameters<typeof runChatLoop>[1]['approvalHandler'] = options.print
      ? async (toolName, input, context) => {
        try {
          const hookInput = { tool_name: toolName, tool_input: input, tool_use_id: context?.toolCallId };
          const host = options.approvalHost;
          const controller = new AbortController();
          const signal = context?.signal ? AbortSignal.any([context.signal, controller.signal]) : controller.signal;
          const hook = hooks.run('PermissionRequest', hookInput, signal)
            .catch((error): import('@ocean/core/permission-policy').PermissionHookOutcome => ({ blocked: true, reason: error instanceof Error ? error.message : String(error), permission: 'deny' as const }));
          let result;
          try {
            if (!host) {
              result = await hook;
            } else {
              const hostDecision = host.request(toolName, input, context?.toolCallId, signal, context?.classifierNotice, context?.permissionNotice);
              const hookDecision = hook.then(verdict => verdict.permission || verdict.blocked ? verdict : hostDecision);
              result = await Promise.race([hookDecision, hostDecision]);
            }
          } finally {
            controller.abort();
          }
          context?.signal?.throwIfAborted();
          const updates = result.updatedPermissions;
          if (!updates?.length) return result;
          return {
            ...result,
            persistUpdates: () => new PermissionPolicy(options.workspace, undefined, {
              settings: options.commandPermissionSettings,
              sources: options.permissionSources,
            }).applyHookUpdates(updates, context?.signal),
          };
        } catch (error) {
          context?.signal?.throwIfAborted();
          return { blocked: true, permission: 'deny', reason: error instanceof Error ? error.message : String(error) };
        }
      }
      : gatewayApproval;
    let streamedText = '';

    // Both durable and ephemeral execution use the portable Core.
    {
      const executionId = toolContext.sessionId;
      let ephemeralCompaction: Compaction | undefined;
      const handler = approvalHandler ? normalizeApprovalHandler(approvalHandler) : undefined;
      const authorization = createCliToolAuthorization(approvalPolicy,
        handler ? async context => {
          const decision = await handler({
            toolName: context.toolName,
            toolCallId: context.invocationId,
            args: context.input as Record<string, unknown>,
            sessionId: executionId,
            workspace: options.workspace,
            policyVersion: approvalPolicy.getPolicyVersion(),
            skillApprovalContext: context.skillApprovalContext,
            skillActivationApproval: context.skillActivationApproval,
            permissionSuggestions: context.permissionSuggestions,
            classifierNotice: context.classifierNotice,
            permissionNotice: context.permissionNotice,
            signal,
          });
          if (decision.kind === 'rejected' && decision.interrupt) {
            const error = new TurnInterruptedError(decision.reason || 'Permission request interrupted the turn.');
            interruptTurn?.(error);
            throw error;
          }
          if (decision.kind === 'rejected' && decision.explicitDenial) {
            return { kind: 'explicit_denial' as const, feedback: decision.reason };
          }
          if (decision.persistUpdates) await decision.persistUpdates();
          // Updated inputs require validation and a new approval; never reuse
          // a verdict for mutated parameters or an interrupted turn.
          if (decision.kind === 'approved' && !decision.interrupt && !decision.updatedInput && decision.scope === 'skill') return { kind: 'skill_activation_allow' as const };
          return decision.kind === 'approved' && !decision.interrupt && !decision.updatedInput;
        } : undefined,
        tools,
        undefined,
        { classify: createCliClassifier(modelRouter, () => approvalPolicy.getClassifierModel()), userRequest: () => query },
      );
      let stopFeedback: string | undefined;
      const execute = sessionStore && sessionId
        ? (request: Parameters<typeof runOceanCoreEphemeral>[0]) => runOceanCoreLocal({ ...request, sessionStore })
        : runOceanCoreEphemeral;
      // Issue 4: checkpoint capture so /rewind works on resumed sessions.
      // Line-oriented host: one banner per turn with its final status.
      const checkpointBanner = createCheckpointBannerSink(
        message => console.error(chalk.yellow(message)));
      const capture = sessionStore && sessionId
        ? await beginCliTurnCapture({
          store: createCliRewind({ userId: options.userId, workspace: options.workspace, additionalDirectories: options.commandAdditionalDirectories }),
          sessionId,
          workspace: options.workspace,
          turnIndex: (session?.messages ?? [])
            .filter(message => message.role === 'user').length,
          prompt: query,
          onWarning: checkpointBanner.onWarning,
        })
        : undefined;
      try {
      await execute({
        sessionId: executionId, prompt: query, workspace: options.workspace,
        model, tools, skills, systemPrompt, authorization, streaming: true, signal,
        agentMcpHost: createAgentMcpHost(toolContext, sessionStore, options.toolNames),
        ...(!options.toolNames || options.toolNames.has('delegate_task') ? { delegation: { approvalHandler } } : {}),
        maxSteps: options.maxTurns,
        completion: {
          verify: async (_, text) => {
            if (!text.trim()) return [];
            const stop = await hooks.run('Stop', { last_assistant_message: text }, signal);
            if (stop.blocked) {
              stopFeedback = stop.reason || 'Continue working before stopping.';
              return [];
            }
            return ['Stop hook accepted'];
          },
          onIncomplete: async () => stopFeedback
            ? { role: 'user', content: `Stop hook feedback: ${stopFeedback}` }
            : undefined,
        },
        prepareContext: async (request, _signal, reservation) => {
          await modelRouter.refreshModelCapabilities(options.modelId);
          _signal?.throwIfAborted();
          return compactContext([...request], {
          hooks, sessionId, reactive: reservation?.reactive,
          boundary: request.at(-1)?.role === 'tool' ? 'any' : 'user',
          model, ...modelRouter.getCompactionOptions(options.modelId), systemPrompt: reservation?.systemPrompt ?? systemPrompt, signal,
          reservedMessages: reservation?.historicalData, projectToolBatches: reservation?.projectToolBatches, scope: executionId,
          previous: session?.compaction ?? ephemeralCompaction,
          usage: session?.usage,
          providerContextEstimate: reservation?.providerContextEstimate,
          onCommittedCompaction: reservation?.onCommittedCompaction,
          sessionMemory: sessionMemoryEnabled() ? session?.sessionMemory : undefined,
          persist: async snapshot => {
            if (sessionStore && sessionId) session = await sessionStore.saveCompaction(sessionId, options.workspace, snapshot);
            else ephemeralCompaction = snapshot;
          },
          });
        },
        beforeToolUse: async (name, input, callId) => {
          const result = await hooks.run('PreToolUse', {
            tool_name: name, tool_input: input, tool_use_id: callId,
          }, signal);
          return result.blocked ? result.reason || 'PreToolUse hook blocked execution.' : undefined;
        },
        afterToolUse: async (name, input, callId, output) => {
          const result = await hooks.run('PostToolUse', {
            tool_name: name, tool_input: input, tool_use_id: callId, tool_response: output,
          }, signal);
          return result.blocked ? { result: output, hookFeedback: result.reason } : output;
        },
        onToolFailure: async (name, input, callId, error) => {
          await hooks.run('ToolUseFailure', {
            tool_name: name, tool_input: input, tool_use_id: callId, error: String(error),
          }, signal);
        },
        onToolCall: (name, input, callId) => {
          capture?.onToolCall(name, input, callId);
          onEvent?.({ type: 'tool_call', name, input });
        },
        onToolResult: (name, result, callId) => {
          capture?.onToolResult(name, result, callId);
          onEvent?.({ type: 'tool_result', name, result });
        },
        onText: text => {
          if (!streamedText) spinner?.stop();
          onText(text);
          streamedText += text;
        },
      });
      } finally {
        await capture?.finish();
        checkpointBanner.flush();
      }
      if (sessionMemoryEnabled() && sessionStore && sessionId) {
        const persisted = await sessionStore.loadPersisted(sessionId, options.workspace);
        await maybeExtractSessionMemory({ store: sessionStore, session: persisted, model,
          ...modelRouter.getCompactionOptions(options.modelId), systemPrompt, signal });
      }
      // 2.7: upload only when this session explicitly opted into sync.
      if (sessionStore && sessionId) {
        const warning = await maybeSyncCliSession(sessionStore, options.workspace, sessionId);
        if (warning) console.error(chalk.yellow(warning));
      }
      if (!options.print && streamedText) process.stdout.write('\\n');
      return sessionId;
    }

  } catch (err: any) {
    if (options.print) throw err;
    console.error(chalk.red(`\n✗ Error: ${err.message}`));
    if (process.env.DEBUG) console.error(err.stack);
  } finally {
    spinner?.stop();
    try { if (!options.sessionLifecycle) await sessionLifecycle.close(); }
    finally { if (!options.mcpManager) await mcpManager.disconnectAll(); }
  }
}

/**
 * Readline-based REPL (fallback for non-TTY environments)
 */
async function runReadlineRepl(options: ReplOptions) {
  // Load config
  const cliConfig: CliConfig = {
    ...cliConfigFromEnv(),
    userId: options.userId,
    workspacePath: options.workspace,
  };

  console.log(chalk.gray(`[Config] Default Provider: ${cliConfig.defaultAiProvider || '(none)'}`));

  const modelRouter = createModelRouter(cliConfig, { preferenceFile: preferencePath(options.userId), initialModel: options.modelId });
  const models = modelRouter.listModels();
  console.log(chalk.gray(`[LLM] Available models: ${models.map((m: any) => m.id).join(', ')}`));

  // Load skills
  const skillAvailability = new SkillAvailability(discoverSkills(options.workspace, undefined, options.commandAdditionalDirectories), options.workspace);
  const skills = skillAvailability.enabled;

  // MCP
  const mcpManager = new McpClientManager(cliConfig);
  let mcpTools: Array<{ name: string; description: string }> = [];
  try {
    await mcpManager.loadConfig();
    await mcpManager.connectAll();
    mcpTools = await mcpManager.getAllTools();
  } catch { /* skip */ }

  const sessionStore = new SessionStore();
  // Match the Ink entrypoint: explicit resume/continue takes precedence over
  // a fresh draft, including when stdin is not a TTY.
  const activeSession: { session: StoredSession } = {
    session: await sessionStore.openInteractive(options.workspace, options),
  };
  console.log(chalk.gray(`[Session] ${activeSession.session.id} · ${activeSession.session.title}`));

  // Build tools
  const toolContext: ToolContext = {
    cwd: options.workspace,
    userId: options.userId,
    sessionId: activeSession.session.id,
    getSessionId: () => activeSession.session.id,
    commandAdditionalDirectories: options.commandAdditionalDirectories,
  };
  const tools: Record<string, any> = await toAgentToolSet(toolContext, mcpManager, skills, sessionStore);

  const messages: ModelMessage[] = [...activeSession.session.messages];

  // 审批门：CLI 负责执行，审批弹在对话窗口（Web 审批面板）——有 API Key 时启用
  const apiKey = await resolveApiKey();
  const approvalHandler = apiKey
    ? createGatewayApprovalHandler({
        gatewayUrl: process.env.OCEAN_GATEWAY_URL || 'http://localhost:3000',
        apiKey,
        sessionId: () => activeSession.session.id,
        workspacePath: options.workspace,
      })
    : undefined;
  const approvalPolicy = new PermissionPolicy(options.workspace, undefined, {
    additionalDirectories: options.commandAdditionalDirectories,
    sessionId: () => activeSession.session.id,
  });

  const lifecycle = createSessionLifecycle();
  const loadHooks = () => LifecycleHooks.load(options.workspace, undefined, undefined, () => modelRouter.getModel());
  await lifecycle.open(activeSession.session.id,
    options.resume || options.forkSession || (options.continueSession && activeSession.session.messages.length > 0) ? 'resume' : 'startup', loadHooks);
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });

  console.log(chalk.gray('\nType your query or use /help for commands\n'));

  let isClosing = false;

  let activeInput: Promise<void> | undefined;
  const closed = new Promise<void>(resolve => rl.once('close', () => {
    isClosing = true;
    resolve();
  }));

  function prompt() {
    if (isClosing) return;
    rl.question(chalk.bold.green('\nocean> '), (input) => {
      if (isClosing) return;
      activeInput = (async () => {
      let trimmed = input.trim();
      if (!trimmed) { prompt(); return; }
      try {
        skillAvailability.refresh(options.workspace, [...approvalPolicy.getAdditionalWorkingDirectories().keys()]);
      } catch (error) {
        console.error(chalk.red(String(error)));
        prompt(); return;
      }

      if (/^\/debug\s+diagnose(?:\s|$)/i.test(trimmed)) {
        trimmed = buildDebugPrompt(sessionDiagnosticKey(options.workspace, activeSession.session.id), trimmed.replace(/^\/debug\s+diagnose\s*/i, ''));
      }
      if (isCommandInvocation(trimmed) && !skills.some((skill) => skill.manifest.name === trimmed.slice(1).split(/\s+/)[0])) {
        await handleCommand(trimmed, rl, modelRouter, mcpTools, skills, messages, {
          store: sessionStore,
          activeSession,
          lifecycle,
          loadHooks,
          workspace: options.workspace,
          userId: options.userId,
          commandAdditionalDirectories: options.commandAdditionalDirectories,
          tools,
        });
        prompt();
        return;
      }

      const spinner = ora(chalk.cyan('Thinking...')).start();

      try {
        const refreshed = await toAgentToolSet(toolContext, mcpManager, skills, sessionStore);
        for (const name of Object.keys(tools)) delete tools[name];
        Object.assign(tools, refreshed);
        const model = modelRouter.getModel();
        let streamedText = '';
        const hooks = LifecycleHooks.load(options.workspace, undefined, undefined, () => model);
        const submitted = await hooks.run('UserPromptSubmit', { prompt: trimmed });
        if (submitted.blocked) throw new Error(submitted.reason || 'UserPromptSubmit hook blocked submission.');
        const systemPrompt = buildSystemPrompt(options.userId, skills, options.workspace, undefined, approvalPolicy);
        const handler = approvalHandler ? normalizeApprovalHandler(approvalHandler) : undefined;
        const authorization = createCliToolAuthorization(
          approvalPolicy,
          handler ? async context => {
            const decision = await handler({
              toolName: context.toolName,
              toolCallId: context.invocationId,
              args: context.input as Record<string, unknown>,
              sessionId: activeSession.session.id,
              workspace: options.workspace,
              policyVersion: approvalPolicy.getPolicyVersion(),
              skillApprovalContext: context.skillApprovalContext,
              skillActivationApproval: context.skillActivationApproval,
          permissionSuggestions: context.permissionSuggestions,
              classifierNotice: context.classifierNotice,
              permissionNotice: context.permissionNotice,
            });
            if (decision.kind === 'rejected' && decision.explicitDenial) {
              return { kind: 'explicit_denial' as const, feedback: decision.reason };
            }
            if (decision.persistUpdates) await decision.persistUpdates();
            if (decision.kind === 'approved' && !decision.interrupt && !decision.updatedInput && decision.scope === 'skill') return { kind: 'skill_activation_allow' as const };
            return decision.kind === 'approved' && !decision.interrupt && !decision.updatedInput;
          } : undefined,
          tools,
          undefined,
          { classify: createCliClassifier(modelRouter, () => approvalPolicy.getClassifierModel()), userRequest: () => trimmed },
        );
        let stopFeedback: string | undefined;
        // Readline host: one banner per turn with its final status.
        const checkpointBanner = createCheckpointBannerSink(
          message => console.error(chalk.yellow(message)));
        const capture = await beginCliTurnCapture({
          store: createCliRewind({ userId: options.userId, workspace: options.workspace, additionalDirectories: options.commandAdditionalDirectories }),
          sessionId: activeSession.session.id,
          workspace: options.workspace,
          turnIndex: activeSession.session.messages
            .filter(message => message.role === 'user').length,
          prompt: trimmed,
          onWarning: checkpointBanner.onWarning,
        });
        try {
        await runOceanCoreLocal({
          maxSteps: INTERACTIVE_MODEL_TURN_LIMIT,
          sessionStore,
          sessionId: activeSession.session.id,
          prompt: trimmed,
          workspace: options.workspace,
          model, tools, skills, systemPrompt, authorization, streaming: true,
          delegation: { approvalHandler }, agentMcpHost: createAgentMcpHost(toolContext, sessionStore),
          completion: {
            verify: async (_, text) => {
              if (!text.trim()) return [];
              const stop = await hooks.run('Stop', { last_assistant_message: text });
              if (stop.blocked) {
                stopFeedback = stop.reason || 'Continue working before stopping.';
                return [];
              }
              return ['Stop hook accepted'];
            },
            onIncomplete: async () => stopFeedback
              ? { role: 'user', content: `Stop hook feedback: ${stopFeedback}` }
              : undefined,
          },
          prepareContext: async (request, _signal, reservation) => {
            await modelRouter.refreshModelCapabilities();
            _signal?.throwIfAborted();
            return compactContext([...request], {
            hooks, sessionId: activeSession.session.id, reactive: reservation?.reactive,
            microcompact: { mainThread: true },
            boundary: request.at(-1)?.role === 'tool' ? 'any' : 'user',
            model, ...modelRouter.getCompactionOptions(), systemPrompt: reservation?.systemPrompt ?? systemPrompt, scope: activeSession.session.id,
            reservedMessages: reservation?.historicalData, projectToolBatches: reservation?.projectToolBatches,
            previous: activeSession.session.compaction,
            usage: activeSession.session.usage,
            providerContextEstimate: reservation?.providerContextEstimate,
            onCommittedCompaction: reservation?.onCommittedCompaction,
            sessionMemory: sessionMemoryEnabled() ? activeSession.session.sessionMemory : undefined,
            persist: async snapshot => {
              activeSession.session = await sessionStore.saveCompaction(activeSession.session.id, options.workspace, snapshot);
            },
            });
          },
          beforeToolUse: async (name, input, callId) => {
            const verdict = await hooks.run('PreToolUse', {
              tool_name: name, tool_input: input, tool_use_id: callId,
            });
            return verdict.blocked ? verdict.reason || 'PreToolUse hook blocked execution.' : undefined;
          },
          afterToolUse: async (name, input, callId, output) => {
            const verdict = await hooks.run('PostToolUse', {
              tool_name: name, tool_input: input, tool_use_id: callId, tool_response: output,
            });
            return verdict.blocked ? { result: output, hookFeedback: verdict.reason } : output;
          },
          onToolFailure: async (name, input, callId, error) => {
            await hooks.run('ToolUseFailure', {
              tool_name: name, tool_input: input, tool_use_id: callId, error: String(error),
            });
          },
          onToolCall: (name, input, callId) => capture.onToolCall(name, input, callId),
          onToolResult: (name, result, callId) => capture.onToolResult(name, result, callId),
          onText: text => {
            if (!streamedText) spinner.stop();
            process.stdout.write(text);
            streamedText += text;
          },
        });
        } finally {
          await capture.finish();
          checkpointBanner.flush();
        }
        activeSession.session = await sessionStore.load(activeSession.session.id, options.workspace) ?? activeSession.session;
        messages.splice(0, messages.length, ...activeSession.session.messages);
        if (sessionMemoryEnabled()) activeSession.session = await maybeExtractSessionMemory({ store: sessionStore,
          session: activeSession.session, model, ...modelRouter.getCompactionOptions(), systemPrompt });
        const syncWarning = await maybeSyncCliSession(sessionStore, options.workspace, activeSession.session.id);
        if (syncWarning) console.error(chalk.yellow(syncWarning));
        else activeSession.session = await sessionStore.load(activeSession.session.id, options.workspace) ?? activeSession.session;
        if (streamedText) process.stdout.write('\\n');
      } catch (err: any) {
        spinner.stop();
        console.error(chalk.red(`\n✗ Error: ${err.message}`));
      }

      prompt();
      })().catch(error => { console.error(chalk.red(String(error))); prompt(); });
    });
  }

  try {
    prompt();
    await closed;
    await activeInput;
  } finally {
    try { await lifecycle.close(); }
    finally { await mcpManager.disconnectAll(); }
  }
}

async function handleCommand(
  cmd: string,
  rl: readline.Interface,
  modelRouter: ReturnType<typeof createModelRouter>,
  mcpTools: Array<{ name: string; description: string }>,
  skills: LoadedSkill[],
  messages: ModelMessage[],
  sessions: {
    store: SessionStore;
    activeSession: { session: StoredSession };
    lifecycle: ReturnType<typeof createSessionLifecycle>;
    loadHooks: () => LifecycleHooks;
    workspace: string;
    userId: string;
    commandAdditionalDirectories?: readonly string[];
    /** Live tool registry handed to the model; mutated in place across turns. */
    tools: Record<string, any>;
  },
): Promise<void> {
  const parts = cmd.slice(1).split(' ');
  const command = (builtinCommandName('/' + parts[0]) ?? '/' + parts[0].toLowerCase()).slice(1);
  const args = parts.slice(1).join(' ');

  switch (command) {
    case 'help':
      console.log(chalk.bold('\n▤ Available Commands:'));
      console.log(chalk.cyan('  /help              ') + chalk.white('- Show this help'));
      console.log(chalk.cyan('  /debug             ') + chalk.white('- Enable local diagnostic logging'));
      console.log(chalk.cyan('  /export [filename] ') + chalk.white('- Export current conversation text'));
      console.log(chalk.cyan('  /clear             ') + chalk.white('- Clear conversation history'));
      console.log(chalk.cyan('  /new               ') + chalk.white('- Start a new persistent session'));
      console.log(chalk.cyan('  /compact [focus]   ') + chalk.white('- Compact conversation context'));
      console.log(chalk.cyan('  /resume [id|title] ') + chalk.white('- List or resume a saved session (/continue)'));
      console.log(chalk.cyan('  /tasks             ') + chalk.white('- Show the current plan and task status'));
      console.log(chalk.cyan('  /permissions [mode|allow <tool> [json]|reset]') + chalk.white('- Show/set mode or manage session grants'));
      console.log(chalk.cyan('  /add-dir <path> /remove-dir <path>') + chalk.white(' - Manage additional session working directories'));
      console.log(chalk.cyan('  /model [name]      ') + chalk.white('- Switch model'));
      console.log(chalk.cyan('  /skills            ') + chalk.white('- List available skills'));
      console.log(chalk.cyan('  /tools             ') + chalk.white('- List available tools'));
      console.log(chalk.cyan('  /mcp               ') + chalk.white('- List MCP tools'));
      console.log(chalk.cyan('  /rewind [turn]     ') + chalk.white('- Rewind code/conversation to before a turn (/undo; file-tool edits only)'));
      console.log(chalk.cyan('  /sync [on|off]     ') + chalk.white('- Sync this session to the Gateway list (default off; on uploads message text + tool activity)'));
      console.log(chalk.cyan('  /exit, /quit       ') + chalk.white('- Exit REPL'));
      break;
    case 'debug':
      console.log(diagnosticCommand(args, sessionDiagnosticKey(sessions.workspace, sessions.activeSession.session.id)));
      break;
    case 'export':
      console.log(exportConversation(sessions.activeSession.session.messages, args));
      break;
    case 'clear':
      await sessions.lifecycle.close('clear');
      sessions.activeSession.session = await sessions.store.save(
        sessions.activeSession.session.id,
        sessions.workspace,
        [],
      );
      messages.length = 0;
      await sessions.lifecycle.open(sessions.activeSession.session.id, 'clear', sessions.loadHooks);
      const clearSyncWarning = await maybeSyncCliSession(sessions.store, sessions.workspace, sessions.activeSession.session.id);
      console.log(chalk.gray(clearSyncWarning ?? 'Conversation cleared'));
      break;
    case 'new':
      sessions.activeSession.session = sessions.store.createDraft(sessions.workspace);
      await sessions.lifecycle.open(sessions.activeSession.session.id, 'startup', sessions.loadHooks);
      messages.length = 0;
      console.log(chalk.gray(`[Session] Started ${sessions.activeSession.session.id}`));
      break;
    case 'compact': {
      try {
        const policy = new PermissionPolicy(sessions.workspace, undefined, { sessionId: sessions.activeSession.session.id,
          additionalDirectories: sessions.commandAdditionalDirectories });
        await modelRouter.refreshModelCapabilities();
        const result = await manualCompactSession({ store: sessions.store, workspace: sessions.workspace,
          id: sessions.activeSession.session.id, model: modelRouter.getModel(), ...modelRouter.getCompactionOptions(),
          systemPrompt: buildSystemPrompt(sessions.userId, skills, sessions.workspace, undefined, policy), hooks: sessions.loadHooks(), instructions: args });
        sessions.activeSession.session = result.session;
        console.log(chalk.gray('Compacted conversation (' + result.before + ' → ' + result.after + ' tokens estimated). Original history retained.'));
      } catch (error) { console.log(chalk.red(error instanceof Error ? error.message : String(error))); }
      break;
    }
    case 'resume': {
      if (!args) {
        const saved = resumableSessions(await sessions.store.list(sessions.workspace), sessions.activeSession.session.id);
        if (!saved.length) console.log(chalk.gray('No conversations found to resume'));
        else {
          console.log(chalk.bold('Saved conversations:'));
          for (const session of saved) console.log('  ' + session.id + '  ' + safeSessionText(session.title));
          console.log('Use /resume <id or title> to resume.');
        }
        break;
      }
      const next = await resolveResumeSession(sessions.store, sessions.workspace, args);
      await sessions.lifecycle.open(next.id, 'resume', sessions.loadHooks);
      sessions.activeSession.session = next;
      messages.splice(0, messages.length, ...next.messages);
      console.log(chalk.gray('[Session] Resumed ' + next.id + ' · ' + safeSessionText(next.title)));
      break;
    }
    case 'model': {
      const models = modelRouter.listModels();
      if (args) {
        try {
          modelRouter.selectModel(args === 'default' ? null : args);
          console.log(chalk.gray('Selected model: ' + modelRouter.resolveModel(modelRouter.getSelection().model ?? undefined).id));
        } catch (error) { console.log(chalk.red(error instanceof Error ? error.message : String(error))); }
      }
      else {
        console.log(chalk.bold('\n▸ Available Models:'));
        for (const m of models) console.log(`  ${m.id} (${m.provider})`);
      }
      break;
    }
    case 'tasks': {
      const session = await sessions.store.load(sessions.activeSession.session.id, sessions.workspace);
      console.log(chalk.bold('\n▤ Current plan:'));
      console.log(formatTodoState(session.plan));
      break;
    }
    case 'add-dir':
    case 'remove-dir': {
      const policy = new PermissionPolicy(sessions.workspace, undefined, {
        sessionId: sessions.activeSession.session.id,
        additionalDirectories: sessions.commandAdditionalDirectories,
      });
      try {
        if (!args.trim()) throw new Error('Provide a directory path.');
        const directory = path.resolve(sessions.workspace, args.trim());
        policy.applySessionUpdates([{ type: command === 'add-dir' ? 'addDirectories' : 'removeDirectories', destination: 'session', directories: [directory] }]);
        console.log(chalk.green('Session working directories: ' + ([...policy.getAdditionalWorkingDirectories().keys()].join(', ') || '(none)')));
      } catch (error) {
        console.log(chalk.red((error as Error).message));
      }
      break;
    }
    case 'permissions':
    case 'mode': {
      const policy = new PermissionPolicy(sessions.workspace, undefined, {
        grants: defaultSessionPermissionGrants,
        sessionId: sessions.activeSession.session.id,
        additionalDirectories: sessions.commandAdditionalDirectories,
      });
      const modes = interactionModes;
      const choice = selectedPolicy(args ?? '');
      const allow = args.match(/^allow\s+(\S+)(?:\s+([\s\S]+))?$/);
      if (allow) {
        try {
          const parsed = allow[2] ? JSON.parse(allow[2]) : {};
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Arguments must be a JSON object');
          policy.grantSession(allow[1], parsed);
          console.log(chalk.green(`Session grant added for ${allow[1]} with the exact arguments.`));
        } catch (error) {
          console.log(chalk.red(`Could not add session grant: ${(error as Error).message}`));
        }
      } else if (args === 'reset' || args === 'clear') {
        policy.clearSessionUpdates();
        console.log(chalk.green(`Cleared ${policy.clearSessionGrants()} session grant(s) and permission updates.`));
      } else if (!args && command === 'permissions') {
        const snapshot = policy.getPermissionPanelSnapshot();
        console.log(chalk.bold('\nPermissions:'));
        for (const action of ['allow', 'ask', 'deny']) {
          console.log(chalk.bold(action[0].toUpperCase() + action.slice(1)));
          const rules = snapshot.rules.filter(rule => rule.action === action);
          for (const rule of rules) console.log('  ' + JSON.stringify(rule.pattern) + '  ' + JSON.stringify(rule.source));
          if (!rules.length) console.log(chalk.gray('  No configured rules'));
        }
        console.log(chalk.bold('Workspace'));
        console.log('  ' + JSON.stringify(sessions.workspace) + ' (Original working directory)');
        for (const directory of snapshot.directories) console.log('  ' + JSON.stringify(directory.path));
        console.log(chalk.gray('Permission mode: ' + policyLabel(snapshot.mode)));
        console.log(chalk.gray('Open the interactive terminal UI to edit permission rules.'));
      } else if (!args) {
        console.log(chalk.bold('\n▤ Permission mode: ') + chalk.cyan(policyLabel(policy.getSelectedMode())));
        console.log(chalk.gray(`Available: ${modes.join(', ')}`));
      } else if (!choice) {
        console.log(chalk.yellow(`Unknown mode: ${args}. Available: ${modes.join(', ')}`));
      } else {
        try {
          // Bypass (and leaving it) goes through the session layer; a
          // workspace-local write would be stripped as escalation.
          if (choice === 'bypass' || policy.getSelectedMode() === 'bypass') {
            policy.applySessionUpdates([{ type: 'setMode', mode: choice, destination: 'session' }]);
          } else await policy.setWorkspaceMode(choice);
          console.log(chalk.green(`Permission mode set to ${policyLabel(policy.getSelectedMode())}`));
        } catch (error) {
          console.log(chalk.red(`Could not change permission mode: ${(error as Error).message}`));
        }
      }
      break;
    }
    case 'skills':
      if (skills.length === 0) console.log(chalk.yellow('No skills loaded'));
      else {
        console.log(chalk.bold('\n◎ Available Skills:'));
        for (const s of skills) console.log(`  ${chalk.green(s.manifest.name)} - ${s.manifest.description}`);
      }
      break;
    case 'tools':
      console.log(chalk.bold('\n' + formatToolList(sessions.tools)));
      break;
    case 'mcp':
      if (mcpTools.length === 0) console.log(chalk.yellow('No MCP tools available'));
      else {
        console.log(chalk.bold('\n▨ MCP Tools:'));
        for (const t of mcpTools) console.log(`  ${chalk.green(t.name)} - ${t.description}`);
      }
      break;
    case 'rewind': {
      try {
        const result = await runCliRewindCommand({
          store: createCliRewind({ userId: sessions.userId, workspace: sessions.workspace, additionalDirectories: sessions.commandAdditionalDirectories }),
          sessionStore: sessions.store,
          workspace: sessions.workspace,
          sessionId: sessions.activeSession.session.id,
          args,
        });
        console.log(result.message);
        if (result.session) {
          sessions.activeSession.session = result.session;
          messages.splice(0, messages.length, ...result.session.messages);
          const syncWarning = await maybeSyncCliSession(
            sessions.store, sessions.workspace, result.session.id);
          if (syncWarning) console.log(chalk.yellow(syncWarning));
          else sessions.activeSession.session = await sessions.store.load(
            result.session.id, sessions.workspace) ?? result.session;
        }
      } catch (error) {
        console.log(chalk.red(error instanceof Error ? error.message : String(error)));
      }
      break;
    }
    case 'sync': {
      try {
        const result = await runCliSyncCommand(
          sessions.store, sessions.workspace, sessions.activeSession.session.id, args,
        );
        sessions.activeSession.session = result.session;
        console.log(chalk.gray(result.message));
      } catch (error) {
        console.log(chalk.red(error instanceof Error ? error.message : String(error)));
      }
      break;
    }
    case 'exit':
    case 'quit':
      console.log(chalk.gray('\nGoodbye!'));
      rl.close();
      break;
    default:
      console.log(chalk.yellow(`Unknown command: /${command}. Type /help for available commands.`));
  }
}

function findSkillsDir(startDir: string): string | null {
  const candidates = ['.agents/skills', '.ocean/skills'];
  let current = startDir;
  while (true) {
    for (const candidate of candidates) {
      const dir = path.join(current, candidate);
      if (fs.existsSync(dir)) return dir;
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return null;
}
