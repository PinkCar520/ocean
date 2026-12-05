import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { readSkillManifestPolicy } from '../skill/policy-tool-list';

interface SkillSnapshotSource {
  description?: string | null;
  compatibility?: string | null;
  manifest?: unknown;
}

/** Snapshot the executable metadata together with the existing name/body/version.
 * Ownership, sharing and installation state are not restored by version rollback. */
export function skillVersionSnapshot(skill: SkillSnapshotSource): Prisma.InputJsonObject {
  const manifest = skill.manifest ?? null;
  if (manifest !== null && (typeof manifest !== 'object' || Array.isArray(manifest)))
    throw new BadRequestException('Invalid Skill manifest.');
  readSkillManifestPolicy(manifest, 'allowed-tools');
  readSkillManifestPolicy(manifest, 'requires-approval');
  return {
    format: 1,
    description: skill.description ?? null,
    compatibility: skill.compatibility ?? null,
    manifest: manifest as Prisma.InputJsonValue | null,
  };
}

/** Old body-only versions cannot prove their historical tool policy. */
export function restoreSkillVersionSnapshot(snapshot: Prisma.JsonValue | null) {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot) ||
      snapshot.format !== 1 || !Object.hasOwn(snapshot, 'manifest') ||
      !(snapshot.description === null || typeof snapshot.description === 'string') ||
      !(snapshot.compatibility === null || typeof snapshot.compatibility === 'string'))
    throw new BadRequestException('Skill version has no complete policy snapshot.');
  const checked = skillVersionSnapshot({ description: snapshot.description, compatibility: snapshot.compatibility, manifest: snapshot.manifest });
  return {
    description: checked.description as string | null,
    compatibility: checked.compatibility as string | null,
    manifest: checked.manifest === null ? Prisma.DbNull : checked.manifest as Prisma.InputJsonValue,
  };
}
