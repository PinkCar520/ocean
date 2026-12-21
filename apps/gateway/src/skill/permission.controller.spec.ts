import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { PermissionController } from './permission.controller';
import { PermissionService } from './permission.service';

type Row = { userId: string; settings: Record<string, unknown>; version: number };

/** Minimal transactional fake: writes commit only when fn resolves. */
function fakeDb(initial: Row[] = []) {
  const state = {
    rows: new Map(initial.map(row => [row.userId, structuredClone(row)])),
    audits: [] as Array<Record<string, unknown>>,
    failAudit: false,
  };
  const client = (rows: Map<string, Row>, audits: Array<Record<string, unknown>>) => ({
    userPermissionSettings: {
      findUnique: async ({ where }: { where: { userId: string } }) =>
        rows.get(where.userId) ? structuredClone(rows.get(where.userId)) : null,
      updateMany: async ({ where, data }: { where: { userId: string; version: number }; data: Partial<Row> }) => {
        const row = rows.get(where.userId);
        if (!row || row.version !== where.version) return { count: 0 };
        rows.set(where.userId, { ...row, ...structuredClone(data) });
        return { count: 1 };
      },
      create: async ({ data }: { data: Row }) => {
        if (rows.has(data.userId)) {
          const error = new Error('unique') as Error & { code: string };
          error.code = 'P2002';
          throw error;
        }
        rows.set(data.userId, structuredClone(data));
        return data;
      },
    },
    auditLog: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        if (state.failAudit) throw new Error('audit unavailable');
        audits.push(structuredClone(data));
        return { id: `audit-${audits.length}` };
      },
    },
  });
  const prisma = {
    userPermissionSettings: {
      findUnique: async (arg: { where: { userId: string } }) =>
        client(state.rows, state.audits).userPermissionSettings.findUnique(arg),
    },
    $transaction: async (fn: (tx: ReturnType<typeof client>) => Promise<unknown>) => {
      const rows = new Map([...state.rows].map(([k, v]) => [k, structuredClone(v)]));
      const audits: Array<Record<string, unknown>> = [];
      const result = await fn(client(rows, audits));
      state.rows = rows;
      state.audits.push(...audits);
      return result;
    },
  };
  return { prisma: prisma as never, state };
}

function setup(initial: Row[] = []) {
  const { prisma, state } = fakeDb(initial);
  const service = new PermissionService(undefined, undefined, prisma);
  const audit = {
    record: async (data: Record<string, unknown>, tx?: { auditLog: { create: (arg: unknown) => Promise<unknown> } }) => {
      if (!tx) throw new Error('audit must run in the settings transaction');
      return tx.auditLog.create({ data });
    },
  };
  const controller = new PermissionController(service, prisma, audit as never);
  return { controller, service, state };
}

const asAlice = { user: { dbId: 'alice' } };
const asBob = { user: { dbId: 'bob' } };

async function withManaged(settings: unknown, fn: () => Promise<void>) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-managed-ctl-'));
  const file = path.join(root, 'managed.json');
  fs.writeFileSync(file, JSON.stringify(settings));
  const original = process.env.OCEAN_MANAGED_SETTINGS_PATH;
  process.env.OCEAN_MANAGED_SETTINGS_PATH = file;
  try { await fn(); } finally {
    if (original === undefined) delete process.env.OCEAN_MANAGED_SETTINGS_PATH;
    else process.env.OCEAN_MANAGED_SETTINGS_PATH = original;
    fs.rmSync(root, { recursive: true, force: true });
  }
}

describe('PermissionController (A4 per-user)', () => {
  it('requires an authenticated db user and rejects workspacePath', async () => {
    const { controller } = setup();
    await expect(controller.getSettings({ user: {} }, {})).rejects.toThrow(/Unauthorized/);
    await expect(controller.getMode(asAlice, { workspacePath: '/etc' })).rejects.toThrow(/workspacePath/);
    await expect(controller.saveSettings(asAlice, { patch: {}, expectedVersion: 0 }, { workspacePath: '/tmp' }))
      .rejects.toThrow(/workspacePath/);
    await expect(controller.evaluateTool(asAlice, { toolName: 'bash', workspacePath: '/tmp' }))
      .rejects.toThrow(/workspacePath/);
  });

  it('returns only the caller\'s raw user layer plus effective rules with source', async () => {
    await withManaged({ deny: ['Bash(rm:*)'] }, async () => {
      const { controller } = setup([
        { userId: 'alice', settings: { mode: 'manual', allow: ['Bash(git:*)'], custom: { keep: true } }, version: 2 },
        { userId: 'bob', settings: { mode: 'bypass', allow: ['*'] }, version: 5 },
      ]);
      const alice = await controller.getSettings(asAlice, {});
      expect(alice.version).toBe(2);
      expect(alice.user).toEqual({ mode: 'manual', allow: ['Bash(git:*)'], custom: { keep: true } });
      expect(alice.effective.mode).toBe('manual');
      expect(alice.effective.rules).toEqual(expect.arrayContaining([
        expect.objectContaining({ action: 'deny', pattern: 'Bash(rm:*)', source: 'managed' }),
        expect.objectContaining({ action: 'allow', pattern: 'Bash(git:*)', source: 'user' }),
      ]));
      const bob = await controller.getSettings(asBob, {});
      expect(bob.user).toEqual({ mode: 'bypass', allow: ['*'] });
      expect(await controller.getMode(asBob, {})).toEqual({ mode: 'bypass', autoPolicies: undefined });
    });
  });

  it('round-trips without flattening managed rules or clearing shorthand', async () => {
    await withManaged({ deny: ['Bash(rm:*)'], mode: 'manual' }, async () => {
      const { controller, state } = setup([
        { userId: 'alice', settings: { allow: ['Bash(git:*)'], ask: ['local_plan'], custom: 1 }, version: 1 },
      ]);
      const before = await controller.getSettings(asAlice, {});
      const saved = await controller.saveSettings(asAlice, {
        patch: { mode: 'auto', autoPolicies: { acceptEdits: true } },
        expectedVersion: before.version,
      }, {});
      expect(saved.version).toBe(2);
      // Managed ceiling still applies to the effective mode.
      expect(saved.effectiveMode).toBe('manual');
      const row = state.rows.get('alice')!;
      expect(row.settings).toEqual({
        allow: ['Bash(git:*)'], ask: ['local_plan'], custom: 1,
        mode: 'auto', autoPolicies: { acceptEdits: true },
      });
      expect(JSON.stringify(row.settings)).not.toContain('Bash(rm:*)');
      // Repeating the cycle does not accumulate rules.
      const again = await controller.getSettings(asAlice, {});
      await controller.saveSettings(asAlice, { patch: { mode: 'bypass' }, expectedVersion: again.version }, {});
      expect(state.rows.get('alice')!.settings.allow).toEqual(['Bash(git:*)']);
      expect(state.audits.map(audit => audit.action)).toEqual([
        'permission.settings_updated', 'permission.settings_updated',
      ]);
      expect(state.audits[0]).toMatchObject({
        actorUserId: 'alice', spaceId: 'work',
        inputJson: { changedKeys: ['autoPolicies', 'mode'], fromVersion: 1, toVersion: 2 },
      });
    });
  });

  it('creates the first row, conflicts on stale version, and rolls back on audit failure', async () => {
    const { controller, state } = setup();
    const saved = await controller.saveSettings(asAlice, {
      patch: { mode: 'manual' }, expectedVersion: 0,
    }, {});
    expect(saved).toMatchObject({ version: 1, effectiveMode: 'manual' });
    await expect(controller.saveSettings(asAlice, {
      patch: { mode: 'auto' }, expectedVersion: 0,
    }, {})).rejects.toThrow(/changed; refresh/);
    state.failAudit = true;
    await expect(controller.saveSettings(asAlice, {
      patch: { mode: 'bypass' }, expectedVersion: 1,
    }, {})).rejects.toThrow(/audit unavailable/);
    // Rolled back: neither the settings nor a partial audit persisted.
    expect(state.rows.get('alice')).toMatchObject({ settings: { mode: 'manual' }, version: 1 });
    expect(state.audits).toHaveLength(1);
  });

  it('rejects managed-only fields and invalid values', async () => {
    const { controller } = setup();
    await expect(controller.saveSettings(asAlice, {
      patch: { allowManagedPermissionRulesOnly: true }, expectedVersion: 0,
    }, {})).rejects.toThrow(/managed-only/);
    for (const mode of ['default', 'acceptEdits', 'plan', 'dontAsk', 'bypassPermissions', 'unknown-value']) {
      await expect(controller.saveSettings(asAlice, { patch: { mode }, expectedVersion: 0 }, {}))
        .rejects.toThrow(/Invalid permission mode/);
    }
    await expect(controller.saveSettings(asAlice, {
      patch: { autoPolicies: { acceptEdits: 'yes' } }, expectedVersion: 0,
    }, {})).rejects.toThrow(/autoPolicies/);
    await expect(controller.saveSettings(asAlice, {
      patch: { autoPolicies: { bypass: true } }, expectedVersion: 0,
    }, {})).rejects.toThrow(/autoPolicies/);
    await expect(controller.saveSettings(asAlice, {
      patch: { planning: 'yes' }, expectedVersion: 0,
    }, {})).rejects.toThrow(/planning/);
  });

  it('evaluates against the caller\'s policy only', async () => {
    const { controller } = setup([
      { userId: 'alice', settings: { deny: ['local_bash'] }, version: 1 },
      { userId: 'bob', settings: { mode: 'bypass' }, version: 1 },
    ]);
    expect(await controller.evaluateTool(asAlice, { toolName: 'local_bash' }))
      .toMatchObject({ action: 'deny', isDenied: true });
    expect(await controller.evaluateTool(asBob, { toolName: 'local_bash' }))
      .toMatchObject({ action: 'allow', isAllowed: true });
  });
});
