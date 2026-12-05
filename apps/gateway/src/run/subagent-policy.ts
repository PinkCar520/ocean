import { z } from 'zod';
import { wildcardToRegex, skillScopesAllowTool, type RuntimeSnapshot } from '@ocean/core';
export interface SubagentPolicy {
  toolScopes: string[][];
  /** Exact inherited Skill restrictions; never interpret these as wildcards or grants. */
  skillToolScopes?: string[][];
  skillApprovalTools?: string[];
  maxTurns: number;
  instructions?: string;
  modelId?: string;
}
const readonlyTools = ['echo', 'local_file_read', 'local_notebook_read', 'grep', 'glob', 'ls', 'cat'];
export function policyForRun(parentRunId: string | null | undefined, metadata: unknown): SubagentPolicy | undefined {
  if (!parentRunId) return undefined;
  const value = (metadata as any)?.subagentPolicy ?? { toolScopes: [readonlyTools], maxTurns: 8 };
  if (!Array.isArray(value.toolScopes) || value.toolScopes.length < 1 || value.toolScopes.length > 4
    || value.toolScopes.some((scope: unknown) => !Array.isArray(scope) || scope.length > 128 || scope.some(pattern => typeof pattern !== 'string' || pattern.length < 1 || pattern.length > 512))
    || (value.skillToolScopes !== undefined && (!Array.isArray(value.skillToolScopes) || value.skillToolScopes.length > 32 || value.skillToolScopes.some((scope: unknown) => !validSkillNames(scope))))
    || (value.skillApprovalTools !== undefined && !validSkillNames(value.skillApprovalTools, 1024))
    || !Number.isSafeInteger(value.maxTurns) || value.maxTurns < 1 || value.maxTurns > 20
    || (value.instructions !== undefined && (typeof value.instructions !== 'string' || value.instructions.length > 16000))
    || (value.modelId !== undefined && (typeof value.modelId !== 'string' || value.modelId.length > 200))) throw new Error('Invalid persisted subagent policy');
  return value;
}
function validSkillNames(value: unknown, limit = 128): value is string[] {
  return Array.isArray(value) && value.length <= limit && value.every(name => typeof name === 'string' && name.length > 0 && name.length <= 512);
}
export function permitsSubagentTool(policy: SubagentPolicy | undefined, tool: string): boolean {
  return !policy || (policy.toolScopes.every(scope => scope.some(pattern => wildcardToRegex(pattern).test(tool))) &&
    skillScopesAllowTool(tool, policy.skillToolScopes ?? []));
}
/** Server operator configuration, not an agent/model-supplied list. */
export function configuredSubagentSkills(agent: string): string[] {
  const config = JSON.parse(process.env.OCEAN_SUBAGENT_POLICIES ?? '{}');
  const selected = Object.hasOwn(config, agent) ? config[agent] : {};
  const skills = selected?.skills;
  if (skills === undefined) return [];
  if (!Array.isArray(skills) || skills.length > 8 || skills.some(name =>
    typeof name !== 'string' || !name.length || name.length > 128 || name.trim() !== name))
    throw new Error('Invalid configured subagent Skills');
  return [...new Set<string>(skills)];
}

export function childPolicy(agent: string, parentRunId: string | null, parentMetadata: unknown, runtime?: RuntimeSnapshot): SubagentPolicy {
  const config = JSON.parse(process.env.OCEAN_SUBAGENT_POLICIES ?? '{}');
  const selected = Object.hasOwn(config, agent) ? config[agent] : {};
  if (!selected || typeof selected !== 'object' || Array.isArray(selected)
    || (selected.maxTurns !== undefined && (!Number.isSafeInteger(selected.maxTurns) || selected.maxTurns < 1 || selected.maxTurns > 20))) throw new Error('Invalid configured subagent policy');
  const parent = policyForRun(parentRunId, parentMetadata);
  const metadata = parentMetadata && typeof parentMetadata === 'object' && !Array.isArray(parentMetadata) ? parentMetadata as Record<string, unknown> : {};
  const staticApprovals = metadata.selectedSkillApprovalTools;
  if (staticApprovals !== undefined && !validSkillNames(staticApprovals, 1024)) throw new Error('Invalid parent Skill approvals');
  const restrictions = [...(parent?.skillToolScopes ?? []), ...Object.entries(runtime?.skillToolConstraints ?? {})
    .filter(([id, scope]) => scope !== null && runtime?.skillCommandPolicyVersions?.[id] === undefined)
    .map(([, scope]) => [...scope!])];
  const approvals = [...new Set([...(parent?.skillApprovalTools ?? []), ...(staticApprovals as string[] | undefined ?? []),
    ...Object.values(runtime?.skillApprovalTools ?? {}).flat()])];
  const value: SubagentPolicy = { toolScopes: [selected.allowedTools ?? readonlyTools, ...(parent?.toolScopes ?? [])],
    ...(restrictions.length ? { skillToolScopes: restrictions } : {}),
    ...(approvals.length ? { skillApprovalTools: approvals } : {}),
    maxTurns: Math.min(selected.maxTurns ?? 8, parent?.maxTurns ?? 20),
    ...(selected.instructions !== undefined ? { instructions: selected.instructions } : {}),
    ...(selected.modelId !== undefined ? { modelId: selected.modelId } : {}),
  };
  return policyForRun('child', { subagentPolicy: value })!;
}

export const DELEGATE_TASK_TOOL = 'delegate_task';
export const delegateTaskSchema = z.object({
  agent: z.string().min(1).max(128),
  task: z.string().trim().min(1).max(16_000),
}).strict();
