import { HttpException, NotFoundException } from '@nestjs/common';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import {
  MAX_MESSAGE_ATTACHMENT_BYTES,
  MAX_USER_ATTACHMENT_BYTES,
  judgeSniff,
  sniffMediaType,
} from './attachment-policy';
import { AttachmentService } from './attachment.service';
import { AttachmentController } from './attachment.controller';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2]);
const ZIP = Buffer.from([0x50, 0x4b, 0x03, 0x04, 1, 2]);

describe('magic-byte sniff', () => {
  it('detects allowlist binary types and text', () => {
    expect(sniffMediaType(PNG)).toBe('image/png');
    expect(sniffMediaType(Buffer.from('%PDF-1.7'))).toBe('application/pdf');
    expect(sniffMediaType(ZIP)).toBe('application/zip');
    expect(sniffMediaType(Buffer.from('# hello\n'))).toBe('text/plain');
    expect(sniffMediaType(Buffer.from('<!doctype html><p>x'))).toBe('text/html');
    expect(sniffMediaType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBe('image/svg+xml');
    expect(sniffMediaType(Buffer.from([0, 1, 2, 3]))).toBeNull();
  });

  it('rejects declared/actual mismatch, downgrades unknown binary', () => {
    expect(judgeSniff('image/png', ZIP).ok).toBe(false);
    expect(judgeSniff('image/png', Buffer.from('plain text')).ok).toBe(false);
    expect(judgeSniff('text/plain', PNG).ok).toBe(false);
    expect(judgeSniff('image/png', PNG)).toEqual({ ok: true, storedMediaType: 'image/png' });
    expect(judgeSniff('text/markdown', Buffer.from('# hi'))).toEqual({ ok: true, storedMediaType: 'text/markdown' });
    expect(judgeSniff('application/octet-stream', Buffer.from([0, 9, 9]))).toEqual({
      ok: true, storedMediaType: 'application/octet-stream',
    });
    expect(judgeSniff('image/png', Buffer.from([0, 9, 9])).ok).toBe(false);
    // HTML keeps its real type even when declared as text.
    expect(judgeSniff('text/plain', Buffer.from('<html><script>1</script>'))).toEqual({
      ok: true, storedMediaType: 'text/html',
    });
  });
});

function fakePrisma() {
  const records: any[] = [];
  const prisma: any = {
    attachment: {
      aggregate: jest.fn(async ({ where }: any) => ({
        _sum: {
          sizeBytes: records
            .filter((r) => r.ownerUserId === where.ownerUserId)
            .reduce((sum, r) => sum + r.sizeBytes, 0),
        },
      })),
      create: jest.fn(async ({ data }: any) => {
        const record = { ...data, createdAt: new Date() };
        records.push(record);
        return record;
      }),
      findMany: jest.fn(async ({ where }: any) =>
        records.filter((r) =>
          where.id.in.includes(r.id)
          && r.ownerUserId === where.ownerUserId
          && r.spaceId === where.spaceId)),
      findFirst: jest.fn(async ({ where }: any) =>
        records.find((r) => r.id === where.id && r.ownerUserId === where.ownerUserId) ?? null),
      updateMany: jest.fn(async ({ where, data }: any) => {
        let count = 0;
        for (const r of records) {
          if (!where.id.in.includes(r.id) || r.ownerUserId !== where.ownerUserId) continue;
          if ('sessionId' in where && r.sessionId !== where.sessionId) continue;
          if ('workspaceId' in where && r.workspaceId !== where.workspaceId) continue;
          Object.assign(r, data); count += 1;
        }
        return { count };
      }),
    },
    membership: {
      findUnique: jest.fn(async ({ where }: any) =>
        where.spaceId_userId.userId === 'owner-1' && where.spaceId_userId.spaceId === 'work'
          ? { id: 'm1', status: 'active' } : null),
    },
    $transaction: jest.fn(async (fn: any) => fn({
      ...prisma,
      $executeRaw: jest.fn(async () => 1),
    })),
  };
  return { prisma, records };
}

const ID = '11111111-1111-4111-8111-111111111111';
const ID2 = '22222222-2222-4222-8222-222222222222';

function seed(records: any[], overrides: Record<string, unknown> = {}) {
  const record = {
    id: ID, ownerUserId: 'owner-1', spaceId: 'work', sessionId: null,
    workspaceId: null, originalName: 'photo.png', contentType: 'image/png',
    declaredContentType: 'image/png', sizeBytes: PNG.length, storageKey: 'key-1',
    createdAt: new Date(), ...overrides,
  };
  records.push(record);
  return record;
}

describe('AttachmentService ownership', () => {
  it('claims only owned refs in the same space and normalizes from the record', async () => {
    const { prisma, records } = fakePrisma();
    seed(records);
    const service = new AttachmentService(prisma);
    const claimed = await service.claimForMessage({
      ownerUserId: 'owner-1', spaceId: 'work', sessionId: 's1',
      refs: [{ id: ID, name: 'spoofed.exe', contentType: 'application/x-msdownload' }],
    });
    expect(claimed).toEqual([{
      id: ID, name: 'photo.png', contentType: 'image/png',
      url: `/api/attachments/${ID}/content`,
    }]);
  });

  it.each([
    ['foreign owner', { ownerUserId: 'owner-2', spaceId: 'work' }],
    ['wrong space', { ownerUserId: 'owner-1', spaceId: 'life' }],
  ])('claim by %s is 404', async (_label, claim) => {
    const { prisma, records } = fakePrisma();
    seed(records);
    const service = new AttachmentService(prisma);
    await expect(service.claimForMessage({ ...claim, refs: [{ id: ID }] }))
      .rejects.toBeInstanceOf(NotFoundException);
  });

  it('legacy capability-url refs without a record id are 404', async () => {
    const { prisma, records } = fakePrisma();
    seed(records);
    const service = new AttachmentService(prisma);
    await expect(service.claimForMessage({
      ownerUserId: 'owner-1', spaceId: 'work',
      refs: [{ name: 'photo.png', contentType: 'image/png', url: '/public/uploads/key-1' }],
    })).rejects.toBeInstanceOf(NotFoundException);
  });

  it('enforces the per-message total byte limit', async () => {
    const { prisma, records } = fakePrisma();
    seed(records, { sizeBytes: MAX_MESSAGE_ATTACHMENT_BYTES });
    seed(records, { id: ID2, storageKey: 'key-2', sizeBytes: 1 });
    const service = new AttachmentService(prisma);
    await expect(service.claimForMessage({
      ownerUserId: 'owner-1', spaceId: 'work', refs: [{ id: ID }, { id: ID2 }],
    })).rejects.toBeInstanceOf(HttpException);
  });

  it('enforces the per-user total quota at registration', async () => {
    const { prisma, records } = fakePrisma();
    seed(records, { sizeBytes: MAX_USER_ATTACHMENT_BYTES });
    const service = new AttachmentService(prisma);
    await expect(service.registerUpload({
      id: ID2, ownerUserId: 'owner-1', spaceId: 'work', originalName: 'a.txt',
      contentType: 'text/plain', declaredContentType: 'text/plain',
      sizeBytes: 1, storageKey: 'key-2',
    })).rejects.toBeInstanceOf(HttpException);
  });

  it('claim requires live space membership (revoked member is 404)', async () => {
    const { prisma, records } = fakePrisma();
    seed(records, { spaceId: 'life' });
    const service = new AttachmentService(prisma);
    await expect(service.claimForMessage({
      ownerUserId: 'owner-1', spaceId: 'life', refs: [{ id: ID }],
    })).rejects.toBeInstanceOf(NotFoundException);
  });

  it('bound attachment claims only in its workspace; unbound stamps on first bound claim', async () => {
    const { prisma, records } = fakePrisma();
    seed(records, { workspaceId: 'ws-a' });
    const service = new AttachmentService(prisma);
    await expect(service.claimForMessage({
      ownerUserId: 'owner-1', spaceId: 'work', workspaceId: 'ws-b', refs: [{ id: ID }],
    })).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.claimForMessage({
      ownerUserId: 'owner-1', spaceId: 'work', workspaceId: null, refs: [{ id: ID }],
    })).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.claimForMessage({
      ownerUserId: 'owner-1', spaceId: 'work', workspaceId: 'ws-a', refs: [{ id: ID }],
    })).resolves.toHaveLength(1);

    const unbound = fakePrisma();
    const record = seed(unbound.records);
    const svc2 = new AttachmentService(unbound.prisma);
    // Life/unbound context keeps working and does not bind.
    await svc2.claimForMessage({ ownerUserId: 'owner-1', spaceId: 'work', refs: [{ id: ID }] });
    expect(record.workspaceId).toBeNull();
    // First bound claim stamps the workspace; cross-workspace then fails.
    await svc2.claimForMessage({
      ownerUserId: 'owner-1', spaceId: 'work', workspaceId: 'ws-a', refs: [{ id: ID }],
    });
    expect(record.workspaceId).toBe('ws-a');
    await expect(svc2.claimForMessage({
      ownerUserId: 'owner-1', spaceId: 'work', workspaceId: 'ws-b', refs: [{ id: ID }],
    })).rejects.toBeInstanceOf(NotFoundException);
  });

  it('worker load requires membership and workspace match', async () => {
    const { prisma, records } = fakePrisma();
    seed(records, { workspaceId: 'ws-a' });
    seed(records, { id: ID2, storageKey: 'key-2' });
    const service = new AttachmentService(prisma);
    const same = await service.loadOwnedRecords([ID, ID2], 'owner-1', 'work', 'ws-a');
    expect([...same.keys()].sort()).toEqual([ID, ID2].sort());
    const cross = await service.loadOwnedRecords([ID, ID2], 'owner-1', 'work', 'ws-b');
    expect([...cross.keys()]).toEqual([ID2]);
    const revoked = await service.loadOwnedRecords([ID, ID2], 'owner-1', 'life', null);
    expect(revoked.size).toBe(0);
  });

  it('download check requires owner and space membership', async () => {
    const { prisma, records } = fakePrisma();
    seed(records);
    const service = new AttachmentService(prisma);
    await expect(service.getOwnedForDownload(ID, 'owner-1')).resolves.toMatchObject({ id: ID });
    await expect(service.getOwnedForDownload(ID, 'owner-2')).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.getOwnedForDownload('not-a-uuid', 'owner-1')).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('AttachmentController download headers', () => {
  it('serves owned bytes with disposition + nosniff, foreign is 404', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ocean-attachment-'));
    const previous = process.env.OCEAN_UPLOADS_DIR;
    process.env.OCEAN_UPLOADS_DIR = dir;
    try {
      writeFileSync(join(dir, 'key-1'), PNG);
      const { prisma, records } = fakePrisma();
      seed(records);
      const controller = new AttachmentController(new AttachmentService(prisma));

      const headers: Record<string, string> = {};
      const chunks: Buffer[] = [];
      const response: any = new PassThrough();
      response.status = jest.fn();
      response.setHeader = jest.fn((name: string, value: string) => { headers[name] = value; });
      response.on('data', (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
      const finished = new Promise((resolve) => response.on('end', resolve));
      await controller.content(ID, { user: { dbId: 'owner-1' } }, response);
      await finished;
      expect(Buffer.concat(chunks)).toEqual(PNG);
      expect(headers['X-Content-Type-Options']).toBe('nosniff');
      expect(headers['Content-Disposition']).toContain('inline');
      expect(headers['Content-Disposition']).toContain('photo.png');
      expect(headers['Content-Type']).toBe('image/png');

      await expect(controller.content(ID, { user: { dbId: 'owner-2' } }, response))
        .rejects.toBeInstanceOf(NotFoundException);
    } finally {
      if (previous === undefined) delete process.env.OCEAN_UPLOADS_DIR;
      else process.env.OCEAN_UPLOADS_DIR = previous;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
