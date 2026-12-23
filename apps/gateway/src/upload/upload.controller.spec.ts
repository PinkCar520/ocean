import { BadRequestException, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
jest.mock('../rag/rag.service', () => ({ RAGService: class {} }));
jest.mock('../tracing/tracing.service', () => ({ TracingService: class {} }));
jest.mock('../space/space.service', () => ({
  SpaceService: class { static DEFAULT_WORK_SPACE_ID = 'work'; },
}));

import { UploadController } from './upload.controller';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2]);
const ZIP = Buffer.from([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4, 5, 6]);

describe('UploadController owner binding (issue 2)', () => {
  let dir: string;
  let previous: string | undefined;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'ocean-upload-'));
    previous = process.env.OCEAN_UPLOADS_DIR;
    process.env.OCEAN_UPLOADS_DIR = dir;
  });
  afterEach(() => {
    if (previous === undefined) delete process.env.OCEAN_UPLOADS_DIR;
    else process.env.OCEAN_UPLOADS_DIR = previous;
    rmSync(dir, { recursive: true, force: true });
  });

  function controller(overrides: Record<string, unknown> = {}) {
    const attachments = {
      registerUpload: jest.fn(async (input: any) => ({ ...input })),
    };
    const spaceService = { requireAccessibleSpace: jest.fn().mockResolvedValue({ id: 'work' }) };
    const prisma = { session: { findFirst: jest.fn().mockResolvedValue(null) } };
    const instance = new UploadController(
      {} as never, {} as never,
      (overrides.attachments ?? attachments) as never,
      (overrides.spaceService ?? spaceService) as never,
      (overrides.prisma ?? prisma) as never,
    );
    return { instance, attachments, spaceService, prisma };
  }

  function multerFile(bytes: Buffer, mimetype: string, originalname = 'photo.png') {
    const filename = '33333333-3333-4333-8333-333333333333';
    writeFileSync(join(dir, filename), bytes);
    return {
      filename, path: join(dir, filename), size: bytes.length,
      mimetype, originalname,
    } as Express.Multer.File;
  }

  it('registers the upload under owner + space and returns the authenticated URL', async () => {
    const { instance, attachments, spaceService } = controller();
    const result = await instance.uploadFile(
      multerFile(PNG, 'image/png'), undefined, undefined, { user: { dbId: 'owner-1' } },
    );
    expect(spaceService.requireAccessibleSpace).toHaveBeenCalledWith('owner-1', 'work');
    expect(attachments.registerUpload).toHaveBeenCalledWith(expect.objectContaining({
      ownerUserId: 'owner-1', spaceId: 'work', sessionId: null,
      contentType: 'image/png', sizeBytes: PNG.length, storageKey: '33333333-3333-4333-8333-333333333333',
    }));
    expect(result.url).toMatch(/^\/api\/attachments\/[0-9a-f-]+\/content$/);
    expect(result.url).not.toContain('/public/');
  });

  it('rejects a zip declared as png and deletes the file', async () => {
    const { instance, attachments } = controller();
    const file = multerFile(ZIP, 'image/png');
    await expect(instance.uploadFile(file, undefined, undefined, { user: { dbId: 'owner-1' } }))
      .rejects.toBeInstanceOf(BadRequestException);
    expect(attachments.registerUpload).not.toHaveBeenCalled();
    expect(existsSync(file.path)).toBe(false);
  });

  it('requires an authenticated owner and an owned origin session', async () => {
    const { instance } = controller();
    await expect(instance.uploadFile(multerFile(PNG, 'image/png'), undefined, undefined, {}))
      .rejects.toBeInstanceOf(UnauthorizedException);
    const { instance: withSession } = controller();
    await expect(withSession.uploadFile(
      multerFile(PNG, 'image/png'), undefined, 'foreign-session', { user: { dbId: 'owner-1' } },
    )).rejects.toBeInstanceOf(NotFoundException);
  });
});
