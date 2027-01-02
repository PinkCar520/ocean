import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  Param,
  Post,
  Query,
  Req,
  SetMetadata,
  UnauthorizedException,
} from '@nestjs/common';
import { RAGService } from './rag.service';
import { WorkspaceHostService } from '../workspace/workspace-host.service';
import { IS_PUBLIC_KEY } from '../auth/sso.guard';

@Controller('api/rag')
export class RAGController {
  constructor(
    private readonly ragService: RAGService,
    private readonly hosts: WorkspaceHostService,
  ) {}

  @Get('documents')
  async getDocuments(@Req() req: any, @Query('projectId') projectId?: string) {
    const userId = req.user?.workId;
    const docs = await this.ragService.getDocuments(projectId, userId);
    return { success: true, data: docs };
  }

  @Get('stats')
  async getStats() {
    const stats = await this.ragService.getStats();
    return { success: true, data: stats };
  }

  @Delete('documents/:id')
  async deleteDocument(@Param('id') id: string, @Req() req: any) {
    await this.ragService.deleteDocument(id, req.user?.workId);
    return { success: true };
  }

  /**
   * Knowledge retrieval for the rag_search tool (18A). Cloud runs call
   * RAGService in-process; a Desktop local turn calls this endpoint with
   * its workspace-host credential (host主动连出, same trust as device
   * RPC). Owner isolation is by workId,
   * matching document upload.
   */
  // Own auth below (user JWT via guard would reject host credential).
  @SetMetadata(IS_PUBLIC_KEY, true)
  @Post('search')
  async search(
    @Req() req: any,
    @Body() body: { query?: unknown; limit?: unknown; memoryDomain?: unknown; memoryEnabled?: unknown },
    @Headers('x-ocean-host-id') hostId?: string,
    @Headers('authorization') authorization?: string,
  ) {
    const query = typeof body?.query === 'string' ? body.query.trim() : '';
    if (!query || query.length > 2000) {
      throw new BadRequestException('query is required');
    }
    const limit = typeof body?.limit === 'number'
      ? Math.max(1, Math.min(20, Math.trunc(body.limit)))
      : 5;
    // Identity comes from the authenticated user or, absent that,
    // unconditionally from host-credential verification below.
    let workId: string | undefined = req.user?.workId;
    if (!workId) {
      const credential = authorization?.startsWith('Bearer ')
        ? authorization.slice('Bearer '.length)
        : '';
      const host = await this.hosts.authenticate(hostId, credential);
      if (!host) {
        throw new UnauthorizedException('knowledge search requires authentication');
      }
      workId = host.workId;
    }
    // The local turn stamps its memory domain and switch synthesis
    // (side chat / session off / incognito => memoryEnabled false);
    // absent stamps mean documents only — the memory branch never
    // defaults a domain. Global pause is re-checked server-side.
    const memoryDomain =
      body?.memoryDomain === 'chat' || body?.memoryDomain === 'olo' || body?.memoryDomain === 'work'
        ? body.memoryDomain
        : undefined;
    const results = await this.ragService.searchSimilarity(query, limit, workId, {
      memoryDomain,
      // Absent stamp = documents only: memory reads require an
      // explicit true from a turn that synthesized its switches.
      memoryEnabled: body?.memoryEnabled === true,
    });
    return {
      success: true,
      data: {
        status: 'Success',
        results: results.map((r: any) => ({
          title: r.title,
          content: r.content,
          score: r.rrf_score ?? r.distance,
          ...(r.source === 'memory'
            ? { source: 'memory', memoryId: r.memoryId, citation: r.citation }
            : {}),
        })),
      },
    };
  }
}
