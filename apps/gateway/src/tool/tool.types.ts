/**
 * ToolRegistry —— 工具注册表（Phase 4 第 4 项：幂等工具调用基础设施）。
 *
 * 对应 docs/architecture/v2/worker-design-reference.md 5.2 StepExecutor.ToolCall：
 * - 工具按 name 注册，execute 由 ToolExecutor 以幂等方式调用；
 * - 有外部副作用的工具（写外部系统）通过 ToolExecutor 的 idempotencyKey
 *   检查保证「相同幂等键只执行一次外部写」；
 * - 未来 PlanLoop / MCP 适配器可动态注册更多工具，界面不变。
 */
import type { z } from 'zod';
import type { MCPServerConfig } from '../mcp/mcp.types';
import type { InlineMcpSession } from '../mcp/mcp-client.pool';

export interface ToolContext {
  runId: string;
  userId: string;
  spaceId?: string;
  toolCallId?: string;
  /** Trusted Worker-stamped memory domain for this run (docs/specs/memory.md): chat sees both visibility domains, olo life only, work
   * work only. Never a tool input. */
  memoryDomain?: 'chat' | 'olo' | 'work';
  /** Trusted Worker-stamped memory synthesis for this run: global
   * && session && !incognito && !side-chat. False closes every
   * memory read/write path, retrieval included. Never a tool input. */
  memoryEnabled?: boolean;
  /** The owner's turn text, for server-side explicit-request
   * detection. Never a tool input. */
  userRequest?: string;
  sessionId?: string;
  /** Trusted Worker-only connection descriptor, not a tool input. */
  inlineMcpServer?: MCPServerConfig;
  inlineMcpSession?: InlineMcpSession;
  signal?: AbortSignal;
}

export interface Tool {
  name: string;
  description: string;
  /**
   * 工具入参 schema（zod）。供 Agent Loop 把工具定义暴露给模型
   * （ModelGateway.tools），模型按 schema 生成 tool_use。
   * 缺省时不暴露给模型（工具仍可被显式 ToolCall 调用）。
   */
  inputSchema?: z.ZodTypeAny;
  /**
   * 是否需要人工审批（Phase 4 第 5 项）。为 true 时 ToolExecutor 执行前
   * 先创建 pending 审批并将 Run 置 waiting_for_approval；审批通过后才执行。
   */
  requiresApproval?: boolean;
  /**
   * Life-scene forced-confirmation category (docs/specs/olo-device.md).
   * Payment and message tools must declare it at registration; in a
   * device turn every call then requires a per-call human approval
   * that no rule, classifier verdict, session grant or hook replaces.
   */
  lifeConfirmation?: 'payment' | 'message';
  permissionServer?: (input: Record<string, unknown>) => string | undefined;
  permissionName?: (input: Record<string, unknown>) => string;
  /** Trusted execution metadata; unknown writes default to non-idempotent. */
  effect?: 'read' | 'idempotent-write' | 'non-idempotent-write';
  /** 执行工具。ctx 提供 Run 上下文（Phase 4 第 8 项起，工具可据此写产物等）。 */
  execute(input: Record<string, unknown>, ctx?: ToolContext): Promise<unknown>;
}

/**
 * TerminalToolError —— 不可重试的业务错误（Phase 4 第 4 项失败分类）。
 * 工具不存在、参数校验失败、权限/egress 拒绝等。抛出后 Run 直接进入
 * failed 终态，消息被确认（不重试），避免对注定失败的工具调用做无意义退避。
 */
export class TerminalToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TerminalToolError';
  }
}

export const TOOL_REGISTRY = Symbol('TOOL_REGISTRY');
