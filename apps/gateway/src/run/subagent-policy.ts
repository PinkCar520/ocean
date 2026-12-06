import { z } from 'zod';
import { wildcardToRegex, skillScopesAllowTool, canonicalPermissionInput, type RuntimeSnapshot } from '@ocean/core';
import { createHash } from 'node:crypto';
import type { MCPServerConfig } from '../mcp/mcp.types';
export interface SubagentPolicy {
  toolScopes: string[][];
  /** Explicit, operator-selected names in the authenticated tenant pool. */
  mcpServers?: string[];
  /** Only operator config identity is persisted, never transport secrets. */
  inlineMcpBindings?: Record<string, { agent: string; digest: string }>;
  /** Exact inherited Skill restrictions; never interpret these as wildcards or grants. */
  skillToolScopes?: string[][];
  skillApprovalTools?: string[];
  maxTurns: number;
  instructions?: string;
  modelId?: string;
}
const readonlyTools = ['echo', 'local_file_read', 'local_notebook_read', 'grep', 'glob', 'ls', 'cat'];
const mcpOperations = ['mcp_list_tools', 'mcp_call_tool', 'mcp_list_resources', 'mcp_list_resource_templates', 'mcp_read_resource', 'mcp_list_prompts', 'mcp_get_prompt'];
const isMcpOperation = (name: string) => mcpOperations.includes(name) || name.startsWith('mcp__');
function validMcpServers(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= 32 && value.every(name => typeof name === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(name)) && new Set(value).size === value.length;
}
const serverId = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/);
const inlineBinding = z.object({ agent: z.string().min(1).max(128), digest: z.string().regex(/^[a-f0-9]{64}$/) }).strict();
const inlineSpec = z.object({
  type: z.enum(['stdio', 'http', 'sse']).optional(),
  command: z.string().min(1).max(4096).optional(),
  args: z.array(z.string().max(16000)).max(128).optional(),
  url: z.string().url().max(4096).optional(),
  env: z.record(z.string(), z.string().max(8192)).optional(),
  headers: z.record(z.string(), z.string().max(8192)).optional(),
}).strict();
function configuredMcp(agent: string): { names: string[]; inline: Map<string, MCPServerConfig> } {
  const config = JSON.parse(process.env.OCEAN_SUBAGENT_POLICIES ?? '{}');
  const raw = Object.hasOwn(config, agent) ? config[agent]?.mcpServers : undefined;
  if (raw === undefined) return { names: [], inline: new Map() };
  if (!Array.isArray(raw) || raw.length > 32) throw new Error('Invalid configured subagent MCP server references');
  const names: string[] = []; const inline = new Map<string, MCPServerConfig>();
  for (const entry of raw) {
    if (typeof entry === 'string' && serverId.safeParse(entry).success) {
      if (names.includes(entry)) throw new Error('Duplicate configured MCP server');
      names.push(entry); continue;
    }
    if (!entry || typeof entry !== 'object' || Array.isArray(entry) || Object.keys(entry).length !== 1)
      throw new Error('Invalid configured subagent MCP server references');
    const [id, value] = Object.entries(entry)[0];
    const parsed = inlineSpec.safeParse(value);
    if (!serverId.safeParse(id).success || !parsed.success || names.includes(id)) throw new Error('Invalid configured subagent MCP server references');
    const { type, ...spec } = parsed.data;
    const transport = type ?? (spec.url ? 'http' : 'stdio');
    if (transport === 'stdio' ? !spec.command || !!spec.url || !!spec.headers : !spec.url || !!spec.command || !!spec.args || !!spec.env || !/^https?:$/.test(new URL(spec.url).protocol))
      throw new Error('Invalid configured subagent MCP transport');
    // Inline configurations are supplied only by the server operator, not
    // user registry Skills, project files, requests or model input.
    inline.set(id, { id, name: id, enabled: true, transport, ...spec }); names.push(id);
  }
  return { names, inline };
}
const configDigest = (config: MCPServerConfig) => createHash('sha256').update(canonicalPermissionInput(config)).digest('hex');
export function resolveInlineMcp(policy: SubagentPolicy | undefined, server: string | undefined): MCPServerConfig | undefined {
  if (!policy || !server || !Object.hasOwn(policy.inlineMcpBindings ?? {}, server)) return;
  const binding = policy.inlineMcpBindings![server];
  const config = configuredMcp(binding.agent).inline.get(server);
  if (!config || configDigest(config) !== binding.digest) throw new Error('Inline MCP configuration changed; start a new child Run');
  return config;
}
export function policyForRun(parentRunId: string | null | undefined, metadata: unknown): SubagentPolicy | undefined {
  if (!parentRunId) return undefined;
  const value = (metadata as any)?.subagentPolicy ?? { toolScopes: [readonlyTools], maxTurns: 8 };
  if (!Array.isArray(value.toolScopes) || value.toolScopes.length < 1 || value.toolScopes.length > 4
    || value.toolScopes.some((scope: unknown) => !Array.isArray(scope) || scope.length > 128 || scope.some(pattern => typeof pattern !== 'string' || pattern.length < 1 || pattern.length > 512))
    || (value.mcpServers !== undefined && !validMcpServers(value.mcpServers))
    || (value.inlineMcpBindings !== undefined && (!value.inlineMcpBindings || typeof value.inlineMcpBindings !== 'object' || Array.isArray(value.inlineMcpBindings) || Object.entries(value.inlineMcpBindings).some(([name, binding]) => !(value.mcpServers ?? []).includes(name) || !inlineBinding.safeParse(binding).success)))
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
  return !policy || ((!isMcpOperation(tool) || (policy.mcpServers?.length ?? 0) > 0) &&
    policy.toolScopes.every(scope => scope.some(pattern => wildcardToRegex(pattern).test(tool))) &&
    skillScopesAllowTool(tool, policy.skillToolScopes ?? []));
}
/** Check the resolved server as well as the generic and concrete tool names. */
export function permitsSubagentMcpServer(policy: SubagentPolicy | undefined, tool: string, server: string | undefined): boolean {
  if (!policy || !isMcpOperation(tool)) return true;
  return typeof server === 'string' && (policy.mcpServers ?? []).includes(server);
}

/** Project the exact server choices into the model-facing input schema. The
 * execution fence still independently validates the resolved server. */
export function subagentToolInputSchema(policy: SubagentPolicy | undefined, tool: string, schema: z.ZodTypeAny): z.ZodTypeAny {
  if (!policy || !mcpOperations.includes(tool)) return schema;
  const servers = policy.mcpServers ?? [];
  if (!servers.length || !(schema instanceof z.ZodObject)) throw new Error('Invalid scoped MCP tool schema');
  return schema.extend({ server: z.enum(servers as [string, ...string[]]) });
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
  const configured = configuredMcp(agent);
  const mcpServers = configured.names.filter(name => !parent || (parent.mcpServers ?? []).includes(name));
  const inlineMcpBindings: NonNullable<SubagentPolicy['inlineMcpBindings']> = Object.create(null);
  for (const name of mcpServers) {
    const inline = configured.inline.get(name);
    const inherited = parent?.inlineMcpBindings && Object.hasOwn(parent.inlineMcpBindings, name) ? parent.inlineMcpBindings[name] : undefined;
    if (parent && inline && (!inherited || inherited.digest !== configDigest(inline)))
      throw new Error('Nested agent cannot replace the parent MCP connection identity');
    if (inherited) inlineMcpBindings[name] = inherited;
    else if (inline) inlineMcpBindings[name] = { agent, digest: configDigest(inline) };
  }
  const defaultTools = [...readonlyTools, ...(mcpServers.length ? mcpOperations : []),
    ...mcpServers.map(name => 'mcp__' + name + ':*')];
  const value: SubagentPolicy = { toolScopes: [selected.allowedTools ?? defaultTools, ...(parent?.toolScopes ?? [])], mcpServers,
    ...(Object.keys(inlineMcpBindings).length ? { inlineMcpBindings } : {}),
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
