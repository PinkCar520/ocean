import { BadRequestException } from '@nestjs/common';
import { runToolNamesSchema } from '@ocean/contracts';
import type { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import { countTextTokens, skillScopesAllowTool, skillRevisionDigest, skillActivationAuthorizesCommand, skillPermissionContextDigest, skillApprovalPolicyVersion, canonicalPermissionInput, type SkillBinding, type PermissionDecision } from '@ocean/core';
import { parseSkillPolicyToolList, parseSkillAllowedToolRules, readSkillManifestPolicy } from '../skill/policy-tool-list';
import { parseBooleanFrontmatter } from '@ocean/core';
import { agpDeclarationFromManifest, parseAgpStepDeclaration, type AgpStepDeclaration } from '@ocean/contracts';
import { TODO_METADATA_KEY, todoFromAgpDeclarations } from './todo';

const MAX_SKILLS = 8;
const MAX_GUIDANCE_TOKENS = 2048;

/** Resolve explicit, registry-backed selections once with the Run owner.
 * Only the server may set protected guidance and additional approval rules. */
export async function selectedRunSkillMetadata(
  tx: Prisma.TransactionClient,
  userId: string,
  metadata: Record<string, unknown> | undefined,
  authorizeActivation?: (slug: string) => PermissionDecision,
): Promise<Prisma.InputJsonValue | undefined> {
  if (!metadata) return;
  const { selectedSkillRefs: raw, selectedSkillGuidance: _guidance,
    selectedSkillApprovalTools: _approval, selectedSkillBindings: _bindings, selectedSkillCommandPolicyVersion: _command, selectedSkillActivationPolicyVersion: _activation,
    selectedSkillActivationApprovalId: _activationApproval, registryFork: _registryFork, inlineMcpOwner: _inlineMcpOwner,
    [TODO_METADATA_KEY]: _forgedTodo, ...result } = metadata;
  const scope = runToolNamesSchema.safeParse(result.toolNames);
  if (!scope.success) throw new BadRequestException('Invalid Run tool scope.');
  if (raw === undefined) return result as Prisma.InputJsonObject;
  if (!Array.isArray(raw) || raw.length > MAX_SKILLS ||
      !raw.every((ref): ref is string => typeof ref === 'string' && ref.length <= 128 && ref.trim() === ref && ref.length > 0 && !/[\u0000-\u001f\u007f]/.test(ref))) {
    throw new BadRequestException('Invalid selected skill references.');
  }
  const refs = [...new Set(raw)];
  if (!refs.length) return result as Prisma.InputJsonObject;
  // A private registry item requires ownership. A public item is already
  // available via the existing shared catalog. Never use the legacy global
  // loader or an unscoped slug lookup to retrieve Run guidance.
  const visibility = { OR: [{ userId }, { isPublic: true }] };
  const candidates = await tx.skill.findMany({
    where: { AND: [
      { OR: [{ id: { in: refs } }, { slug: { in: refs } }, { name: { in: refs } }] },
      visibility,
    ] },
    select: { id: true, slug: true, name: true },
    take: 65,
  });
  if (candidates.length > 64) throw new BadRequestException('A selected skill is unavailable or ambiguous.');
  const selectedIds = new Set<string>();
  for (const ref of refs) {
    const exact = candidates.filter(row => row.id === ref || row.slug === ref);
    // Older Web/Desktop clients send the displayed label rather than the ID.
    const matches = exact.length ? exact : candidates.filter(row => row.name === ref);
    if (matches.length !== 1) throw new BadRequestException('A selected skill is unavailable or ambiguous.');
    selectedIds.add(matches[0].id);
  }
  const selected = await tx.skill.findMany({
    where: { AND: [{ id: { in: [...selectedIds] } }, visibility] },
    select: { id: true, slug: true, content: true, manifest: true },
    orderBy: { id: 'asc' },
  });
  if (selected.length !== selectedIds.size) throw new BadRequestException('A selected skill is unavailable.');

  const activationDecisions = authorizeActivation ? selected.map(skill => authorizeActivation(skill.slug)) : [];
  if (activationDecisions.some(decision => decision.action === 'deny')) throw new BadRequestException('Skill activation denied by Host policy.');
  const commandVersion = activationDecisions.length && activationDecisions.every(decision =>
    skillActivationAuthorizesCommand(decision) && decision.policyVersion === activationDecisions[0].policyVersion)
    ? activationDecisions[0].policyVersion : undefined;
  let allowed = scope.data;
  const approval = new Set<string>();
  const guidance: Array<{ skill: string; content: string }> = [];
  const bindings: RegistrySkillBinding[] = [];
  const agpDeclarations: Array<{ declaration: AgpStepDeclaration; skillSlug: string }> = [];
  for (const skill of selected) {
    const manifest = skill.manifest;
    if (manifest && typeof manifest === 'object' && !Array.isArray(manifest) && manifest.context === 'fork')
      throw new BadRequestException('Fork Skill requires model activation in the durable Run host.');
    if (manifest && typeof manifest === 'object' && !Array.isArray(manifest) &&
        Object.hasOwn(manifest, 'user-invocable') && !parseBooleanFrontmatter(manifest['user-invocable']))
      throw new BadRequestException('A selected skill is not user-invocable.');
    const tools = readSkillManifestPolicy(skill.manifest, 'allowed-tools');
    // Legacy restrictions are applied below only when there is no command or preflight authorization.
    const requirements = readSkillManifestPolicy(skill.manifest, 'requires-approval');
    for (const name of requirements ?? []) approval.add(name);
    const content = skill.content;
    if (!content?.trim()) throw new BadRequestException('A selected skill is unavailable.');
    if (content.length > 16000) throw new BadRequestException('Selected skill guidance exceeds the Run budget.');
    // A9 AGP producer: a declared step list (manifest.agp, preserved at
    // import/sync; or AGP frontmatter still present in stored content)
    // becomes the Run's persisted todo declaration.
    const declaration = agpDeclarationFromManifest(skill.manifest)
      ?? parseAgpStepDeclaration(content);
    if (declaration) agpDeclarations.push({ declaration, skillSlug: skill.slug });
    guidance.push({ skill: skill.slug, content });
    bindings.push({ id: skill.id, source: 'registry', slug: skill.slug,
      revision: registryRevision(skill.id, skill.slug, content, tools, requirements),
      ...(tools === undefined ? {} : { allowedTools: tools }),
      ...(requirements === undefined ? {} : { requiresApproval: requirements }),
    });
  }
  const needsActivationApproval = activationDecisions.length > 0 && !commandVersion &&
    (activationDecisions.some(decision => decision.action === 'ask') ||
      (bindings.some(binding => !!binding.allowedTools?.length) &&
        !activationDecisions.every(decision => decision.action === 'allow' && decision.source === 'rule')));
  if (needsActivationApproval && activationDecisions.some(decision => decision.policyVersion !== activationDecisions[0].policyVersion))
    throw new BadRequestException('Skill policy changed during selection.');
  const activationVersion = needsActivationApproval ? activationDecisions[0].policyVersion : undefined;
  if (!commandVersion && !activationVersion) {
    for (const binding of bindings) if (binding.allowedTools !== undefined)
      allowed = allowed ? allowed.filter(name => skillScopesAllowTool(name, [binding.allowedTools])) : [...binding.allowedTools];
  }
  const selectedSkillGuidance = JSON.stringify(guidance);
  if (countTextTokens(selectedSkillGuidance) > MAX_GUIDANCE_TOKENS) {
    throw new BadRequestException('Selected skill guidance exceeds the Run budget.');
  }
  const todo = todoFromAgpDeclarations(agpDeclarations, Date.now());
  return {
    ...result as Prisma.InputJsonObject,
    ...(todo && { [TODO_METADATA_KEY]: todo as unknown as Prisma.InputJsonValue }),
    ...(allowed !== undefined && { toolNames: allowed }),
    selectedSkillGuidance,
    ...(commandVersion && { selectedSkillCommandPolicyVersion: commandVersion }),
    ...(activationVersion && { selectedSkillActivationPolicyVersion: activationVersion }),
    selectedSkillApprovalTools: [...approval],
    selectedSkillBindings: bindings.map(binding => ({ ...binding })) as unknown as Prisma.InputJsonArray,
  };
}

interface RegistrySkillBinding extends SkillBinding {
  source: 'registry';
  slug: string;
}
export function registryRevision(id: string, slug: string, content: string, allowed?: readonly string[], approval?: readonly string[]): string {
  return skillRevisionDigest(['ocean-registry-skill-v1', id, slug, content, allowed ?? null, approval ?? null]);
}

/** Validate protected persisted selection before use; never reread a mutable
 * registry entry on recovery. Historical Runs keep their frozen metadata. */
export function assertSelectedSkillBindings(metadata: unknown): void {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return;
  if (!Object.hasOwn(metadata, 'selectedSkillBindings')) {
    if (['selectedSkillCommandPolicyVersion', 'selectedSkillActivationPolicyVersion', 'selectedSkillActivationApprovalId'].some(key => Object.hasOwn(metadata, key))) throw new Error('Invalid persisted Skill binding');
    return;
  }
  const record = metadata as Record<string, unknown>;
  const fail = (): never => { throw new Error('Invalid persisted Skill binding'); };
  const raw = record.selectedSkillBindings;
  if (!Array.isArray(raw) || !raw.length || raw.length > MAX_SKILLS ||
      typeof record.selectedSkillGuidance !== 'string') fail();
  const bindings = raw as unknown[];
  let parsed: unknown;
  try { parsed = JSON.parse(record.selectedSkillGuidance as string); } catch { fail(); }
  if (!Array.isArray(parsed) || parsed.length !== bindings.length) fail();
  const guidance = parsed as unknown[];
  const seen = new Set<string>();
  const scopes: (readonly string[] | undefined)[] = [];
  const approvals = new Set<string>();
  const names = (value: unknown, commandRules = false): string[] | undefined => {
    if (value === undefined) return undefined;
    if (!Array.isArray(value)) fail();
    try { return commandRules ? parseSkillAllowedToolRules(value) : parseSkillPolicyToolList(value); } catch { return fail(); }
  };
  for (let i = 0; i < bindings.length; i++) {
    const item = bindings[i];
    const text = guidance[i];
    if (!item || typeof item !== 'object' || Array.isArray(item) ||
        !text || typeof text !== 'object' || Array.isArray(text)) fail();
    const b = item as Record<string, unknown>;
    const g = text as Record<string, unknown>;
    if (typeof b.id !== 'string' || !b.id || seen.has(b.id) || b.source !== 'registry' ||
        typeof b.slug !== 'string' || !b.slug || b.slug !== g.skill || typeof g.content !== 'string') fail();
    const allowed = names(b.allowedTools, true);
    const approval = names(b.requiresApproval);
    if (b.revision !== registryRevision(b.id as string, b.slug as string, g.content as string, allowed, approval)) fail();
    seen.add(b.id as string);
    scopes.push(allowed);
    for (const name of approval ?? []) approvals.add(name);
  }
  const commandVersion = record.selectedSkillCommandPolicyVersion;
  if (commandVersion !== undefined && (typeof commandVersion !== 'string' || !commandVersion)) fail();
  const activationVersion = record.selectedSkillActivationPolicyVersion;
  const activationId = record.selectedSkillActivationApprovalId;
  if (activationVersion !== undefined && (typeof activationVersion !== 'string' || !activationVersion || commandVersion !== undefined)) fail();
  if (activationId !== undefined && (typeof activationId !== 'string' || !activationId || activationVersion === undefined)) fail();
  const effective = record.toolNames;
  if (effective !== undefined && (!Array.isArray(effective) || effective.some(name =>
    typeof name !== 'string' || (!commandVersion && !activationVersion && !skillScopesAllowTool(name, scopes))))) fail();
  if (!commandVersion && !activationVersion && effective === undefined && scopes.some(scope => scope !== undefined)) fail();
  const required = names(record.selectedSkillApprovalTools);
  if (!required || new Set(required).size !== approvals.size || required.some(name => !approvals.has(name))) fail();
}

/** Revoke rather than silently re-authorize on policy drift, including recovery.
 * Old selections have no command authority. Call after binding validation. */
export function selectedSkillCommandScopes(
  metadata: unknown,
  authorizeActivation: (slug: string) => PermissionDecision,
  activationVerified = false,
): readonly (readonly string[] | undefined)[] {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return [];
  const record = metadata as Record<string, unknown>;
  if (record.selectedSkillActivationPolicyVersion !== undefined) {
    if (!activationVerified) throw new Error('Selected Skill activation is not approved.');
    return validateSkillActivationPolicy(metadata, authorizeActivation);
  }
  if (record.selectedSkillCommandPolicyVersion === undefined) return [];
  assertSelectedSkillBindings(metadata);
  const bindings = record.selectedSkillBindings as RegistrySkillBinding[];
  for (const binding of bindings) {
    const decision = authorizeActivation(binding.slug);
    if (!skillActivationAuthorizesCommand(decision) || decision.policyVersion !== record.selectedSkillCommandPolicyVersion)
      throw new Error('Skill command authorization changed; start a new Run.');
  }
  return bindings.map(binding => binding.allowedTools);
}

/** Internal pre-model approval; never registered as a model-executable tool. */
export const SKILL_ACTIVATION_APPROVAL = 'skill.activate_selection';
export function selectedSkillActivationRequest(metadata: unknown, runId: string) {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return undefined;
  const record = metadata as Record<string, unknown>;
  if (record.selectedSkillActivationPolicyVersion === undefined) return undefined;
  assertSelectedSkillBindings(metadata);
  if (typeof record.selectedSkillActivationApprovalId !== 'string') throw new Error('Missing Skill activation approval identity.');
  const skills = (record.selectedSkillBindings as RegistrySkillBinding[]).map(binding => ({
    id: binding.id, skill: binding.slug, revision: binding.revision,
    allowedTools: binding.allowedTools ?? [], requiresApproval: binding.requiresApproval ?? [],
  }));
  const input = { skills, scope: 'run' };
  const version = skillApprovalPolicyVersion(record.selectedSkillActivationPolicyVersion as string,
    skillPermissionContextDigest(runId, [skills, record.toolNames ?? null]), 'worker');
  return {
    approvalId: record.selectedSkillActivationApprovalId,
    toolCall: { id: 'skill-activation:' + record.selectedSkillActivationApprovalId, name: SKILL_ACTIVATION_APPROVAL, input },
    version, argsHash: createHash('sha256').update(canonicalPermissionInput(input)).digest('hex'),
  };
}
export function validateSkillActivationPolicy(metadata: unknown, authorizeActivation: (slug: string) => PermissionDecision): readonly (readonly string[] | undefined)[] {
  assertSelectedSkillBindings(metadata);
  const record = metadata as Record<string, unknown>;
  const bindings = record.selectedSkillBindings as RegistrySkillBinding[];
  const decisions = bindings.map(binding => authorizeActivation(binding.slug));
  if (decisions.some(decision => decision.action === 'deny' || decision.policyVersion !== record.selectedSkillActivationPolicyVersion))
    throw new Error('Skill activation policy changed; start a new Run.');
  // Managed policy and the planning restriction cannot be expanded even after approval.
  if (decisions.some(decision => decision.managedRulesOnly || decision.ruleId === 'planning')) return [];
  return bindings.map(binding => binding.allowedTools);
}
export async function assertSelectedSkillActivationApproved(
  db: Pick<Prisma.TransactionClient, 'runApproval'>, metadata: unknown, runId: string, userId: string,
): Promise<boolean> {
  const request = selectedSkillActivationRequest(metadata, runId);
  if (!request) return false;
  const approval = await db.runApproval.findFirst({ where: {
    id: request.approvalId, runId, userId, source: 'run', toolCallId: request.toolCall.id,
    toolName: request.toolCall.name, status: 'approved', scope: 'once', decidedBy: userId,
    policyVersion: request.version, argsHash: request.argsHash, expiresAt: { gt: new Date() },
  }, select: { args: true } });
  if (!approval || canonicalPermissionInput(approval.args) !== canonicalPermissionInput(request.toolCall.input))
    throw new Error('Selected Skill activation is not approved; start a new Run.');
  return true;
}
