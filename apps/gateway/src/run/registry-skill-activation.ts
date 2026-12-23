import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { countTextTokens, parseArgumentNames, parseBooleanFrontmatter, parseSkillPaths, skillRevisionDigest, substituteArguments, type PermissionDecision, type SkillBinding } from '@ocean/core';
import { readSkillManifestPolicy } from '../skill/policy-tool-list';
import { PrismaRuntimeEventStore } from './runtime-event-store';
import { assertSelectedSkillBindings, registryRevision } from './selected-run-skills';
import { agpDeclarationFromManifest, agpStepDeclarationSchema, parseAgpStepDeclaration } from '@ocean/contracts';
import { skillScopesAllowTool } from '@ocean/core';
import type { Tool } from '../tool/tool.types';

export const REGISTRY_SKILL_TOOL = 'activate_skill';
export const registrySkillInput = z.object({
  skill_name: z.string().min(1).max(128),
  revision: z.string().regex(/^[a-f0-9]{64}$/),
  args: z.string().max(16000).optional(),
}).strict();
export type ActivationInput = z.infer<typeof registrySkillInput>;
export interface RegistryForkBinding { input: ActivationInput; skillId: string; policyVersion: string }
type SkillDb = Pick<Prisma.TransactionClient, 'skill'>;
const select = { id: true, slug: true, name: true, description: true, content: true, manifest: true } as const;
type SkillRow = Prisma.SkillGetPayload<{ select: typeof select }>;
const MAX_GUIDANCE_TOKENS = 2048;
const MAX_ACTIVE = 8;
function visible(userId: string) { return { OR: [{ userId }, { isPublic: true }] }; }
function candidate(row: SkillRow) {
  if (row.manifest !== null && (typeof row.manifest !== 'object' || Array.isArray(row.manifest))) return;
  const fm = (row.manifest ?? {}) as Record<string, unknown>;
  if (fm.paths !== undefined && typeof fm.paths !== 'string' && (!Array.isArray(fm.paths) || fm.paths.some(path => typeof path !== 'string'))) return;
  if (!row.content?.trim() || row.content.length > 16000 || countTextTokens(row.content) > MAX_GUIDANCE_TOKENS ||
      !row.slug || row.slug.length > 128 || /[\u0000-\u001f\u007f]/.test(row.slug) ||
      parseBooleanFrontmatter(fm['disable-model-invocation'])) return;
  // Unsupported overrides must never silently become inline instructions.
  if ((fm.context !== undefined && fm.context !== 'inline' && fm.context !== 'fork') ||
      fm.hooks !== undefined || fm.model !== undefined || fm.effort !== undefined ||
      (fm.paths !== undefined && parseSkillPaths(fm.paths as string | string[]))) return;
  const forkAgent = fm.context === 'fork' ? (fm.agent ?? 'general-purpose') : undefined;
  if ((fm.context !== 'fork' && fm.agent !== undefined) ||
      (forkAgent !== undefined && (typeof forkAgent !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(forkAgent)))) return;
  if (fm.arguments !== undefined && typeof fm.arguments !== 'string' &&
      (!Array.isArray(fm.arguments) || fm.arguments.some(name => typeof name !== 'string'))) return;
  const argumentNames = parseArgumentNames(fm.arguments as string | string[] | undefined);
  const allowedTools = readSkillManifestPolicy(row.manifest, 'allowed-tools');
  const requiresApproval = readSkillManifestPolicy(row.manifest, 'requires-approval');
  // A9: an AGP step declaration is frozen into the activation receipt and
  // becomes the Run todo. A declared-but-invalid AGP block fails closed:
  // the skill is unavailable rather than silently losing its step list.
  if (fm.agp !== undefined && !agpStepDeclarationSchema.safeParse(fm.agp).success) return;
  const agp = agpDeclarationFromManifest(row.manifest)
    ?? parseAgpStepDeclaration(row.content) ?? undefined;
  const description = (row.description ?? row.name).slice(0, 512);
  const argumentHint = typeof fm['argument-hint'] === 'string' ? fm['argument-hint'].slice(0, 256) : undefined;
  const revision = skillRevisionDigest(['ocean-registry-dynamic-skill-v1',
    registryRevision(row.id, row.slug, row.content, allowedTools, requiresApproval), description, argumentNames, argumentHint ?? null, agp ? JSON.stringify(agp) : null, ...(forkAgent ? ['fork-v1', forkAgent] : [])]);
  return { id: row.id, slug: row.slug, description, argumentHint, revision, allowedTools, requiresApproval, argumentNames, content: row.content, forkAgent: forkAgent as string | undefined, agp };
}
export type RegistrySkillCandidate = NonNullable<ReturnType<typeof candidate>>;
export async function registrySkillCatalog(db: SkillDb, userId: string, authorize: (slug: string) => PermissionDecision) {
  const rows = await db.skill.findMany({ where: visible(userId), select, orderBy: { slug: 'asc' }, take: 64 });
  const catalog: Array<{ name: string; description: string; revision: string; argumentHint?: string }> = [];
  for (const row of rows) {
    try {
      const item = candidate(row);
      if (!item || authorize(item.slug).action === 'deny') continue;
      const entry = { name: item.slug, description: item.description, revision: item.revision, ...(item.argumentHint && { argumentHint: item.argumentHint }), ...(item.forkAgent && { context: 'fork', agent: item.forkAgent }) };
      if (countTextTokens(JSON.stringify([...catalog, entry])) > MAX_GUIDANCE_TOKENS) break;
      catalog.push(entry);
    } catch { /* Invalid manifest must not become a model-executable Skill. */ }
  }
  return catalog;
}
export async function findRegistrySkill(db: SkillDb, userId: string, input: ActivationInput): Promise<RegistrySkillCandidate | undefined> {
  const row = await db.skill.findFirst({ where: { slug: input.skill_name, ...visible(userId) }, select });
  if (!row) return;
  try {
    const item = candidate(row);
    return item?.revision === input.revision ? item : undefined;
  } catch { return undefined; }
}
export function registrySkillReceipt(item: RegistrySkillCandidate, input: ActivationInput) {
  const instructions = substituteArguments(item.content, input.args, true, item.argumentNames);
  if (countTextTokens(instructions) > MAX_GUIDANCE_TOKENS) throw new Error('Activated Skill guidance exceeds the Run budget.');
  return {
    source: 'registry' as const, id: item.id, skill: item.slug, skillRevision: item.revision, instructions,
    ...(item.forkAgent && { forkAgent: item.forkAgent }),
    ...(input.args !== undefined && { args: input.args }),
    ...(item.allowedTools !== undefined && { allowedTools: item.allowedTools }),
    ...(item.requiresApproval !== undefined && { requiresApproval: item.requiresApproval }),
    ...(item.agp !== undefined && { agp: item.agp }),
  };
}
export function createRegistrySkillTool(db: SkillDb): Tool {
  return {
    name: REGISTRY_SKILL_TOOL,
    description: 'Activate one available registry Skill using the exact name and revision from the current catalog. Optional args are literal text. Skill guidance never grants permissions.',
    inputSchema: registrySkillInput, effect: 'read',
    async execute(input, context) {
      if (!context?.userId || !context.runId || !context.toolCallId) return { error: 'Skill activation requires authenticated Run context.' };
      const parsed = registrySkillInput.parse(input);
      const item = await findRegistrySkill(db, context.userId, parsed);
      return item && !item.forkAgent ? registrySkillReceipt(item, parsed) : { error: 'Skill is unavailable, changed or requires the durable fork host.' };
    },
  };
}
export interface ActiveRegistrySkill extends SkillBinding {
  source: 'registry';
  slug: string;
  policyVersion: string;
  instructions: string;
}
/** Reuse the existing Core event store and exact prepared/settled tool
 * receipts. No mutable registry row supplies an already activated policy. */
export async function activeRegistrySkills(
  db: Pick<Prisma.TransactionClient, 'runtimeCoreEvent' | 'skill'>,
  runId: string, userId: string, authorize: (slug: string) => PermissionDecision,
): Promise<ActiveRegistrySkill[]> {
  const events = await new PrismaRuntimeEventStore(db).read(runId);
  const active = new Map<string, ActiveRegistrySkill>();
  for (const [index, event] of events.entries()) {
    if (event.type !== 'skill.activated' || event.source !== 'registry') continue;
    // The activation and immediately following settlement commit atomically.
    const settled = events[index + 1];
    if (settled?.type !== 'tool.settled' || settled.outcome !== 'succeeded' || !settled.result || typeof settled.result !== 'object' || Array.isArray(settled.result))
      throw new Error('Missing durable registry Skill receipt.');
    const result = settled.result as Record<string, unknown>;
    const prepared = events.find(item => item.type === 'tool.prepared' && item.invocation.id === settled.invocationId);
    const input = prepared?.type === 'tool.prepared' && prepared.invocation.toolName === REGISTRY_SKILL_TOOL
      ? registrySkillInput.safeParse(prepared.invocation.input) : undefined;
    if (!input?.success || result.id !== event.skillId || result.skillRevision !== event.skillRevision || result.source !== 'registry' || typeof result.skill !== 'string' ||
        result.skill !== input.data.skill_name || result.skillRevision !== input.data.revision ||
        result.args !== input.data.args || typeof result.instructions !== 'string' ||
        typeof result.activationPolicyVersion !== 'string' ||
        JSON.stringify(result.allowedTools) !== JSON.stringify(event.allowedTools) ||
        JSON.stringify(result.requiresApproval) !== JSON.stringify(event.requiresApproval) ||
        !event.skillRevision) throw new Error('Invalid durable registry Skill receipt.');
    active.set(event.skillId, { id: event.skillId, source: 'registry', slug: result.skill, revision: event.skillRevision,
      policyVersion: result.activationPolicyVersion, instructions: result.instructions,
      allowedTools: event.allowedTools, requiresApproval: event.requiresApproval });
  }
  const bindings = [...active.values()];
  for (const binding of bindings) {
    const decision = authorize(binding.slug);
    if (decision.action === 'deny' || decision.policyVersion !== binding.policyVersion)
      throw new Error('Registry Skill activation policy changed; start a new Run.');
    // A withdrawn/deleted private Skill is not authorized merely because a
    // previous Run receipt still exists. Content revision stays frozen.
    if (!await db.skill.findFirst({ where: { id: binding.id, slug: binding.slug, ...visible(userId) }, select: { id: true } }))
      throw new Error('Registry Skill visibility changed; start a new Run.');
  }
  return bindings;
}
export function validateRegistryActivation(bindings: readonly ActiveRegistrySkill[], item: RegistrySkillCandidate, input: ActivationInput) {
  const existing = bindings.find(binding => binding.id === item.id);
  if (existing && existing.revision !== item.revision) throw new Error('Skill revision cannot change within a Run.');
  const next = registrySkillReceipt(item, input);
  if (item.forkAgent) return next; // Fork guidance belongs only to the child Run.
  const instructions = [...bindings.filter(binding => binding.id !== item.id).map(binding => binding.instructions), next.instructions];
  if ((!existing && bindings.length >= MAX_ACTIVE) || countTextTokens(JSON.stringify(instructions)) > MAX_GUIDANCE_TOKENS)
    throw new Error('Activated Skill guidance exceeds the Run budget.');
  return next;
}


/** Reference runAgent.ts preloads configured Skills before the first model
 * turn. Reuse registry discovery, invocation gates and frozen Run bindings.
 * Preloading is restrictive only and cannot mint command approvals. */
export async function preloadRegistrySubagentSkills(db: SkillDb, userId: string,
  names: readonly string[], inheritedTools: readonly string[] | undefined,
  authorize: (slug: string) => PermissionDecision): Promise<Prisma.InputJsonObject> {
  if (!names.length) return {};
  if (names.length > MAX_ACTIVE) throw new Error('Too many subagent Skills');
  let tools = inheritedTools === undefined ? undefined : [...inheritedTools];
  let version: string | undefined;
  const approvals = new Set<string>();
  const guidance: Array<{ skill: string; content: string }> = [];
  const bindings: Array<{ id: string; source: 'registry'; slug: string; revision: string; allowedTools?: readonly string[]; requiresApproval?: readonly string[] }> = [];
  for (const slug of [...new Set(names)]) {
    const rows = await db.skill.findMany({ where: { slug, ...visible(userId) }, select, take: 2 });
    const item = rows.length === 1 ? candidate(rows[0]) : undefined;
    if (!item || item.forkAgent) throw new Error('Subagent Skill is unavailable or not model-invocable');
    const decision = authorize(item.slug);
    if (decision.action !== 'allow' || !decision.policyVersion || (version !== undefined && version !== decision.policyVersion))
      throw new Error('Subagent Skill requires explicit Host authorization');
    version = decision.policyVersion;
    const content = registrySkillReceipt(item, { skill_name: item.slug, revision: item.revision }).instructions;
    const allowed = item.allowedTools;
    if (allowed !== undefined) tools = tools === undefined ? [...allowed] : tools.filter(name => skillScopesAllowTool(name, [allowed]));
    for (const name of item.requiresApproval ?? []) approvals.add(name);
    guidance.push({ skill: item.slug, content });
    bindings.push({ id: item.id, source: 'registry', slug: item.slug,
      revision: registryRevision(item.id, item.slug, content, allowed, item.requiresApproval),
      ...(allowed !== undefined && { allowedTools: [...allowed] }),
      ...(item.requiresApproval !== undefined && { requiresApproval: [...item.requiresApproval] }) });
  }
  const selectedSkillGuidance = JSON.stringify(guidance);
  if (countTextTokens(selectedSkillGuidance) > MAX_GUIDANCE_TOKENS) throw new Error('Subagent Skill guidance exceeds the Run budget');
  const metadata = {
    ...(tools !== undefined && { toolNames: tools }),
    selectedSkillGuidance, selectedSkillBindings: bindings, selectedSkillApprovalTools: [...approvals],
    subagentSkillPolicyVersion: version!,
  };
  assertSelectedSkillBindings(metadata);
  return metadata as unknown as Prisma.InputJsonObject;
}

/** Check the live authorization and visibility before model or tool dispatch.
 * Frozen guidance is never replaced by mutable registry text during recovery. */
export async function assertSubagentSkillPreloads(db: SkillDb, userId: string, parentRunId: string | null | undefined,
  metadata: unknown, authorize: (slug: string) => PermissionDecision): Promise<void> {
  if (!parentRunId || !metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return;
  const saved = metadata as Record<string, unknown>;
  if (saved.registryFork !== undefined) {
    const fork = saved.registryFork as Partial<RegistryForkBinding> | null;
    const parsed = registrySkillInput.safeParse(fork?.input);
    const item = parsed.success ? await findRegistrySkill(db, userId, parsed.data) : undefined;
    const decision = item && authorize(item.slug);
    if (!item?.forkAgent || item.id !== fork?.skillId || !decision || decision.action === 'deny' ||
        decision.policyVersion !== fork?.policyVersion) throw new Error('Fork Skill revision, visibility or authorization changed; start a new Run');
  }
  if (saved.selectedSkillBindings === undefined && saved.subagentSkillPolicyVersion === undefined) return;
  assertSelectedSkillBindings(saved);
  if (!Array.isArray(saved.selectedSkillBindings) || typeof saved.subagentSkillPolicyVersion !== 'string' ||
      saved.selectedSkillCommandPolicyVersion !== undefined || saved.selectedSkillActivationPolicyVersion !== undefined)
    throw new Error('Invalid subagent Skill preload binding');
  for (const binding of saved.selectedSkillBindings) {
    const decision = authorize(binding.slug);
    if (decision.action !== 'allow' || decision.policyVersion !== saved.subagentSkillPolicyVersion ||
        !await db.skill.findFirst({ where: { id: binding.id, slug: binding.slug, ...visible(userId) }, select: { id: true } }))
      throw new Error('Subagent Skill authorization or visibility changed; start a new Run');
  }
}
