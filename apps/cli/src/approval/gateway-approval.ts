import { PermissionPolicy } from '@ocean/local-tools/utils/permission-policy.js';
import chalk from 'chalk';
import { skillApprovalPolicyVersion, skillPermissionContextDigest, type ClassifierNotice, type PermissionNotice, type SkillActivationApproval } from '@ocean/core';
import { classifierNoticeLine } from './classifier-notice.js';
import { permissionNoticeLine } from './permission-notice.js';
import type { ApprovalDecision } from './types.js';

type GatewayDecision = 'approved' | 'rejected' | 'expired' | 'cancelled';

/**
 * Gateway 外部审批 handler（对齐 Codex/Claude：CLI 负责执行，审批弹在对话窗口）。
 *
 * CLI 本地执行触发 requiresApproval 工具时：
 * 1. POST /api/approvals 在 Gateway 创建外部审批（RunApproval，runId 为空）
 * 2. 终端提示用户在对话窗口（Web 面板）批准/拒绝
 * 3. 轮询 GET /api/approvals/:id 直到 approved / rejected / expired
 *
 * 审批通道不可用（Gateway 离线/无权限）时安全优先：直接拒绝，不静默执行。
 * AbortSignal 会中断 fetch 与轮询，返回 'cancelled'。
 */
export function createGatewayApprovalHandler(options: {
  gatewayUrl: string;
  apiKey: string;
  sessionId: string | (() => string);
  /** 对话窗口提示文案（默认指 Web 审批面板） */
  hint?: string;
  workspacePath?: string;
  policyVersion?: () => string;
  /** Poll cadence override for deterministic tests; defaults to 2 seconds. */
  pollIntervalMs?: number;
}): (
  toolName: string,
  args: any,
  context?: { signal?: AbortSignal; skillApprovalContext?: string; toolCallId?: string; skillActivationApproval?: SkillActivationApproval; classifierNotice?: ClassifierNotice; permissionNotice?: PermissionNotice },
) => Promise<GatewayDecision | ApprovalDecision> {
  const base = options.gatewayUrl.replace(/\/$/, '');
  const authHeaders = {
    'content-type': 'application/json',
    'x-api-key': options.apiKey,
    Authorization: `Bearer ${options.apiKey}`,
  };
  const hintText = options.hint ?? '请在对话窗口（Web 审批面板）批准或拒绝';

  return async (toolName: string, args: any, context?: { signal?: AbortSignal; skillApprovalContext?: string; toolCallId?: string; skillActivationApproval?: SkillActivationApproval; classifierNotice?: ClassifierNotice; permissionNotice?: PermissionNotice }) => {
    const signal = context?.signal;
    const currentVersion = () => {
      const host = options.policyVersion?.() ?? new PermissionPolicy(options.workspacePath ?? process.cwd()).getPolicyVersion();
      const scoped = context?.skillActivationApproval
        ? skillPermissionContextDigest(context.toolCallId ?? 'activation', [context.skillActivationApproval, context.skillApprovalContext ?? null])
        : context?.skillApprovalContext;
      return scoped ? skillApprovalPolicyVersion(host, scoped, 'cli') : host;
    };
    const policyVersion = currentVersion();
    const sessionId = typeof options.sessionId === 'function'
      ? options.sessionId()
      : options.sessionId;
    // A prior "allow for session" decision covers this exact call without a new prompt.
    if (!context?.skillApprovalContext && !context?.skillActivationApproval) try {
      const lookup = await fetch(`${base}/api/approvals/session-grant/lookup`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ sessionId, toolName, args: args ?? {}, policyVersion }),
        signal,
      });
      if (lookup.ok && ((await lookup.json()) as { granted?: boolean }).granted === true) {
        return currentVersion() === policyVersion ? 'approved' : 'rejected';
      }
    } catch {
      // Lookup is an optimization; if unavailable, fall through to the normal approval.
      if (signal?.aborted) return 'cancelled';
    }

    let approvalId: string;
    try {
      const res = await fetch(`${base}/api/approvals`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          toolName,
          args: context?.skillActivationApproval ? { ...args, skillActivationApproval: context.skillActivationApproval } : args ?? {},
          sessionId,
          policyVersion,
        }),
        signal,
      });
      if (!res.ok) {
        console.error(
          chalk.red(`\n✗ [审批] 工具 ${toolName} 需要批准，但审批通道不可用（HTTP ${res.status}）。已拒绝执行。`),
        );
        return 'rejected';
      }
      const created = (await res.json()) as { id: string };
      approvalId = created.id;
    } catch {
      if (signal?.aborted) return 'cancelled';
      console.error(
        chalk.red(`\n✗ [审批] 工具 ${toolName} 需要批准，但无法连接 Gateway。已拒绝执行。`),
      );
      return 'rejected';
    }

    console.error(
      chalk.yellow(`\n⚠️ [审批] 工具 ${toolName} 需要批准。${hintText}。`),
    );
    // Auto fallback state line (docs/specs/permissions-and-approval.md): the external
    // approval entity does not carry it, so the terminal states why
    // this ask reached a human instead of leaving a bare prompt.
    if (context?.permissionNotice) {
      console.error(chalk.yellow(
        `  ${permissionNoticeLine(context.permissionNotice)}`));
    }
    if (context?.classifierNotice) {
      console.error(chalk.yellow(
        `  ${classifierNoticeLine(context.classifierNotice)}`));
    }
    console.error(chalk.gray('  等待中…（Ctrl+C 取消）'));

    // 轮询审批结果（最长 24h，与 Gateway 端 expiresAt 一致）
    const deadline = Date.now() + 24 * 60 * 60 * 1000;
    while (Date.now() < deadline) {
      if (signal?.aborted) return 'cancelled';
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, options.pollIntervalMs ?? 2000);
        signal?.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
      });
      if (signal?.aborted) return 'cancelled';
      try {
        const res = await fetch(`${base}/api/approvals/${approvalId}`, {
          headers: authHeaders,
          signal,
        });
        if (!res.ok) continue;
        const st = (await res.json()) as { status: string; feedback?: unknown };
        if (st.status === 'superseded' || currentVersion() !== policyVersion) return 'rejected';
        if (st.status === 'approved') {
          console.error(chalk.green(`✓ [审批] ${toolName} 已批准，继续执行。`));
          return context?.skillActivationApproval ? { kind: 'approved', scope: 'skill' } : 'approved';
        }
        if (st.status === 'rejected') {
          console.error(chalk.red(`✗ [审批] ${toolName} 已拒绝。`));
          // A8 deny feedback reaches the model as an explicit denial.
          return typeof st.feedback === 'string' && st.feedback.trim()
            ? { kind: 'rejected', explicitDenial: true, reason: st.feedback.trim().slice(0, 2000) }
            : 'rejected';
        }
        if (st.status === 'expired') {
          console.error(chalk.red(`✗ [审批] ${toolName} 审批超时。`));
          return 'expired';
        }
      } catch {
        if (signal?.aborted) return 'cancelled';
        /* Gateway 瞬时不可用，继续轮询 */
      }
    }
    console.error(chalk.red(`✗ [审批] ${toolName} 等待审批超时。`));
    return 'expired';
  };
}
