import { Module, Global } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { RAGService } from './rag.service';
import { RAGController } from './rag.controller';
import { PIIService } from './pii.service';
import { KnowledgeProjectController } from './knowledge-project.controller';
import { WorkspaceModule } from '../workspace/workspace.module';

@Global()
@Module({
  imports: [ConfigModule, WorkspaceModule],
  controllers: [RAGController, KnowledgeProjectController],
  providers: [RAGService, PIIService, { provide: 'RAG_SERVICE', useExisting: RAGService }],
  exports: [RAGService, PIIService, 'RAG_SERVICE'],
})
export class RAGModule {}
