import {
  Controller,
  Get,
  NotFoundException,
  Param,
  Req,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import type { Response } from 'express';
import { createReadStream } from 'node:fs';
import { AttachmentService } from './attachment.service';
import {
  MODEL_FILE_MEDIA_TYPES,
  openStoredAttachment,
  sniffMediaType,
} from './attachment-policy';

/**
 * Authenticated attachment preview/download. The global auth guard
 * runs first; the record check (owner + space membership) runs here,
 * and misses are 404. Bytes are streamed from the same O_NOFOLLOW
 * descriptor that was fstat'd and sniffed — no stat-then-read window
 * and no static directory serving uploads any more.
 */
@Controller('api/attachments')
export class AttachmentController {
  constructor(private readonly attachments: AttachmentService) {}

  @Get(':id/content')
  async content(
    @Param('id') id: string,
    @Req() req: { user?: { dbId?: string } },
    @Res() response: Response,
  ): Promise<void> {
    const userId = req.user?.dbId;
    if (!userId) throw new UnauthorizedException();
    const record = await this.attachments.getOwnedForDownload(id, userId);

    let opened;
    try {
      opened = openStoredAttachment(record.storageKey);
    } catch {
      throw new NotFoundException('Attachment not found');
    }
    // The volume is not trusted: size or sniffed type drifting from
    // the record means the bytes are not what was registered.
    const detected = sniffMediaType(opened.prefix);
    const typeMatches = detected === record.contentType
      || (detected === 'text/plain' && record.contentType.startsWith('text/'))
      || (detected === 'application/zip' && record.contentType.startsWith('application/vnd.'))
      || (detected === null && record.contentType === 'application/octet-stream');
    if (opened.size !== record.sizeBytes || !typeMatches) {
      opened.close();
      throw new NotFoundException('Attachment not found');
    }

    const inline = MODEL_FILE_MEDIA_TYPES.has(record.contentType);
    const fileName = record.originalName.replace(/[\r\n"\\]/g, '_').slice(0, 200) || 'attachment';
    response.status(200);
    response.setHeader('Content-Type', inline ? record.contentType : 'application/octet-stream');
    response.setHeader(
      'Content-Disposition',
      `${inline ? 'inline' : 'attachment'}; filename="${fileName}"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
    );
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Content-Security-Policy', "sandbox; default-src 'none'");
    response.setHeader('Cache-Control', 'private, no-store');
    response.setHeader('Content-Length', String(opened.size));

    const stream = createReadStream('', { fd: opened.fd, autoClose: true });
    stream.on('error', () => response.destroy());
    stream.pipe(response);
  }
}
