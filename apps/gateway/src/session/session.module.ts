import { Module } from '@nestjs/common';
import { SessionController } from './session.controller';
import { SessionService } from './session.service';
import { WorkspaceBindingService } from './workspace-binding.service';
import { ConversationShareController } from './conversation-share.controller';
import { ConversationShareService } from './conversation-share.service';
import { PrismaModule } from '../prisma/prisma.module';

@Module({
  imports: [PrismaModule],
  controllers: [SessionController, ConversationShareController],
  providers: [SessionService, WorkspaceBindingService, ConversationShareService],
  exports: [SessionService, WorkspaceBindingService],
})
export class SessionModule {}
