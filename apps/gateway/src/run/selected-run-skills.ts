import { BadRequestException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { countTextTokens } from '@ocean/core';

const MAX_SKILLS = 8;
const MAX_GUIDANCE_TOKENS = 2048;

function toolList(value: Prisma.JsonValue, field: string): string[] | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.hasOwn(value, field)) return;
  const raw = value[field];
  const names = typeof raw === 'string' ? raw.trim().split(/\s+/).filter(Boolean) : raw;
  if (!Array.isArray(names) || names.length > 128 ||
      !names.every((name): name is string => typeof name === 'string' && /^[a-zA-Z0-9_.:-]{1,128}$/.test(name))) {
    throw new BadRequestException('Invalid selected skill tool policy.');
  }
  return names;
}

/** Resolve explicit, registry-backed selections once with the Run owner.
 * Only the server may set protected guidance and additional approval rules. */
export async function selectedRunSkillMetadata(
  tx: Prisma.TransactionClient,
  userId: string,
  metadata: Record<string, unknown> | undefined,
): Promise<Prisma.InputJsonValue | undefined> {
  if (!metadata) return;
  const { selectedSkillRefs: raw, selectedSkillGuidance: _guidance,
    selectedSkillApprovalTools: _approval, ...result } = metadata;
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

  let allowed = Array.isArray(result.toolNames)
    ? result.toolNames.filter((name): name is string => typeof name === 'string')
    : undefined;
  const approval = new Set<string>();
  const guidance: Array<{ skill: string; content: string }> = [];
  for (const skill of selected) {
    const tools = toolList(skill.manifest, 'allowed-tools');
    if (tools !== undefined) allowed = allowed ? allowed.filter(name => tools.includes(name)) : tools;
    for (const name of toolList(skill.manifest, 'requires-approval') ?? []) approval.add(name);
    const content = skill.content;
    if (!content?.trim()) throw new BadRequestException('A selected skill is unavailable.');
    if (content.length > 16000) throw new BadRequestException('Selected skill guidance exceeds the Run budget.');
    guidance.push({ skill: skill.slug, content });
  }
  const selectedSkillGuidance = JSON.stringify(guidance);
  if (countTextTokens(selectedSkillGuidance) > MAX_GUIDANCE_TOKENS) {
    throw new BadRequestException('Selected skill guidance exceeds the Run budget.');
  }
  return {
    ...result as Prisma.InputJsonObject,
    ...(allowed !== undefined && { toolNames: allowed }),
    selectedSkillGuidance,
    selectedSkillApprovalTools: [...approval],
  };
}
