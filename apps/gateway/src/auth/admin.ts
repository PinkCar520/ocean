import { ForbiddenException } from '@nestjs/common';

/**
 * Administrator gate for global (deployment-wide) configuration:
 * provider configs and connectors affect every user, so only
 * administrators may write them (settings-configuration spec §1/§2).
 *
 * Administrators are named by work id in OCEAN_ADMIN_WORK_IDS
 * (comma-separated). Safe default: when the variable is unset, the
 * sole registered user of a single-user deployment is the
 * administrator (bootstrap); as soon as a second user exists,
 * nobody can write global configuration until the variable is set.
 * Device and API-key credentials never administer.
 */
export interface AdminPrincipal {
  workId?: string;
  dbId?: string;
  role?: string;
  authType?: string;
}

export function adminWorkIds(
  raw: string | undefined = process.env.OCEAN_ADMIN_WORK_IDS,
): string[] {
  return (raw ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

export async function isAdministrator(
  user: AdminPrincipal | undefined | null,
  prisma?: { user?: { count: () => Promise<number> } } | null,
  raw: string | undefined = process.env.OCEAN_ADMIN_WORK_IDS,
): Promise<boolean> {
  if (!user?.workId || !user.dbId) return false;
  if (user.role === 'device' || user.authType === 'olo-device') return false;
  if (user.authType === 'api-key') return false;
  const admins = adminWorkIds(raw);
  if (admins.length > 0) return admins.includes(user.workId);
  if (!prisma?.user?.count) return false;
  try {
    return (await prisma.user.count()) === 1;
  } catch {
    return false;
  }
}

export async function requireAdministrator(
  user: AdminPrincipal | undefined | null,
  prisma?: { user?: { count: () => Promise<number> } } | null,
): Promise<void> {
  if (!(await isAdministrator(user, prisma))) {
    throw new ForbiddenException(
      'Administrator access is required to change global configuration. ' +
        'Ask the deployment operator to add your work id to OCEAN_ADMIN_WORK_IDS.',
    );
  }
}
