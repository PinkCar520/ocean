import { Global, Module } from '@nestjs/common';
import { AttachmentController } from './attachment.controller';
import { AttachmentService } from './attachment.service';

/**
 * AttachmentModule —— 附件归属的唯一层（问题 2）：记录即授权，
 * 上传/引用/预览/下载/进模型全部过 AttachmentService 的 owner +
 * space 校验。全局提供，Chat/Upload/Worker 共用同一服务。
 */
@Global()
@Module({
  controllers: [AttachmentController],
  providers: [AttachmentService],
  exports: [AttachmentService],
})
export class AttachmentModule {}
