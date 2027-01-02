import {
  BadRequestException,
  Body,
  Controller,
  Inject,
  NotFoundException,
  Post,
  Req,
  UnauthorizedException,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import * as fs from 'fs';
import { extname, join } from 'path';
import { diskStorage } from 'multer';
import { AttachmentService } from '../attachment/attachment.service';
import {
  MAX_ATTACHMENT_FILE_BYTES,
  attachmentContentUrl,
  defaultUploadsDir,
  discardStoredAttachment,
  judgeSniff,
  openStoredAttachment,
} from '../attachment/attachment-policy';
import { RAGService } from '../rag/rag.service';
import { SpaceService } from '../space/space.service';
import { TracingService } from '../tracing/tracing.service';

interface UploadRequest {
  user?: { dbId?: string; workId?: string };
}

/**
 * Upload binds the file to its owner immediately (issue 2): the
 * attachment record carries owner + space (+ origin session), the
 * stored type comes from magic-byte sniffing, and the returned URL
 * is the authenticated content endpoint — never a static capability
 * URL. Files land extensionless under a server-generated key.
 */
@Controller('api/upload')
export class UploadController {
  constructor(
    private readonly ragService: RAGService,
    private readonly tracingService: TracingService,
    private readonly attachments: AttachmentService,
    private readonly spaceService: SpaceService,
    @Inject('PRISMA_CLIENT') private readonly prisma: PrismaClient,
  ) {}

  @Post()
  @UseInterceptors(
    FileInterceptor('file', {
      storage: diskStorage({
        destination: (_req, _file, callback) => {
          const dir = defaultUploadsDir();
          fs.mkdirSync(dir, { recursive: true });
          callback(null, dir);
        },
        filename: (_req, _file, callback) => {
          callback(null, randomUUID());
        },
      }),
      limits: {
        fileSize: MAX_ATTACHMENT_FILE_BYTES,
        files: 1,
      },
    }),
  )
  async uploadFile(
    @UploadedFile() file: Express.Multer.File,
    @Body('spaceId') spaceId: string | undefined,
    @Body('sessionId') sessionId: string | undefined,
    @Req() req: UploadRequest,
  ) {
    if (!file) {
      throw new BadRequestException('No file uploaded');
    }
    // Discard by the server-generated storage key only; the multer
    // path is never trusted as a filesystem path.
    const discard = () => discardStoredAttachment(file.filename);
    try {
      const ownerUserId = req.user?.dbId;
      if (!ownerUserId) throw new UnauthorizedException();

      // Origin session, when supplied, must be the caller's and pins
      // the space; otherwise the requested space (default work) must
      // be one the caller belongs to.
      let resolvedSpaceId = spaceId?.trim() || SpaceService.DEFAULT_WORK_SPACE_ID;
      let resolvedSessionId: string | null = null;
      let workspaceId: string | null = null;
      if (sessionId?.trim()) {
        const session = await this.prisma.session.findFirst({
          where: { id: sessionId.trim(), userId: ownerUserId },
          select: { id: true, spaceId: true, workspaceId: true },
        });
        if (!session) throw new NotFoundException('Session not found');
        resolvedSpaceId = session.spaceId;
        resolvedSessionId = session.id;
        workspaceId = session.workspaceId;
      }
      await this.spaceService.requireAccessibleSpace(ownerUserId, resolvedSpaceId);

      // Sniff through one O_NOFOLLOW descriptor; the declared type
      // never upgrades the stored type.
      const opened = openStoredAttachment(file.filename);
      let verdict;
      try {
        if (opened.size === 0) throw new BadRequestException('Uploaded file is empty');
        if (opened.size !== file.size) throw new BadRequestException('Uploaded file is incomplete');
        verdict = judgeSniff(file.mimetype, opened.prefix);
      } finally {
        opened.close();
      }
      if (!verdict.ok) {
        throw new BadRequestException(`Attachment type mismatch: ${verdict.reason}`);
      }

      const id = randomUUID();
      const record = await this.attachments.registerUpload({
        id,
        ownerUserId,
        spaceId: resolvedSpaceId,
        sessionId: resolvedSessionId,
        workspaceId,
        originalName: file.originalname.slice(0, 255),
        contentType: verdict.storedMediaType,
        declaredContentType: file.mimetype || 'application/octet-stream',
        sizeBytes: file.size,
        storageKey: file.filename,
      });
      return {
        success: true,
        id: record.id,
        url: attachmentContentUrl(record.id),
        filename: record.storageKey,
        originalName: record.originalName,
        mimetype: record.contentType,
        size: record.sizeBytes,
      };
    } catch (error) {
      await discard();
      throw error;
    }
  }

  @Post('rag')
  @UseInterceptors(
    FileInterceptor('file', {
      storage: diskStorage({
        destination: (_req, _file, callback) => {
          const dir = join(defaultUploadsDir(), 'rag');
          fs.mkdirSync(dir, { recursive: true });
          callback(null, dir);
        },
        filename: (_req, file, callback) => {
          const uniqueSuffix = `${Date.now()}-${Math.round(Math.random() * 1e9)}`;
          const ext = extname(file.originalname);
          callback(null, `${uniqueSuffix}${ext}`);
        },
      }),
      limits: { fileSize: 50 * 1024 * 1024 }, // 50MB for RAG
    }),
  )
  async uploadForRag(
    @UploadedFile() file: Express.Multer.File,
    @Body('projectId') projectId: string,
    @Req() req: any,
  ) {
    if (!file) throw new BadRequestException('No file provided');

    // Basic extension check before starting background task
    const allowedExtensions = [
      '.txt',
      '.md',
      '.json',
      '.csv',
      '.js',
      '.ts',
      '.jsx',
      '.tsx',
      '.py',
      '.yml',
      '.yaml',
      '.xml',
      '.html',
      '.htm',
      '.log',
      '.sql',
      '.sh',
    ];
    const ext = extname(file.originalname).toLowerCase();
    if (!allowedExtensions.includes(ext)) {
      // If we used diskStorage, we might want to delete the file here if it's invalid
      if (fs.existsSync(file.path)) fs.unlinkSync(file.path);
      throw new BadRequestException(
        `Unsupported file type "${ext || 'unknown'}". Allowed: ${allowedExtensions.join(', ')}`,
      );
    }

    const userId = req.user?.workId || 'system';
    if (projectId) {
      const project = await this.prisma.knowledgeProject.findFirst({
        where: {
          id: projectId,
          ...(req.user?.dbId
            ? { OR: [{ userId: req.user.dbId }, { userId: null }] }
            : {}),
        },
        select: { id: true },
      });
      if (!project) {
        // Discard by server-generated basename inside the rag dir.
        const stored = join(
          defaultUploadsDir(), 'rag',
          file.filename.replace(/[^A-Za-z0-9._-]/g, ''),
        );
        if (fs.existsSync(stored)) fs.unlinkSync(stored);
        throw new NotFoundException('Project not found');
      }
    }

    // 1. Create the document record immediately with 'processing' status
    const document = await this.ragService.createDocumentRecord({
      title: file.originalname,
      sourceUrl: file.path, // Store the local path for the background worker
      projectId,
      userId,
    });

    // 2. Trigger background indexing (don't await)
    // We use a safe wrapper to ensure errors don't crash the main thread
    this.ragService.startAsyncIndexing(document.id, file.path).catch((err) => {
      console.error(
        `[Background Task Error] Failed to start indexing for ${document.id}:`,
        err,
      );
    });

    // 3. Return immediately to the user
    return {
      success: true,
      documentId: document.id,
      status: 'processing',
      message: 'File received and is being processed in the background',
    };
  }
}
