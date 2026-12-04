import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import { RunService } from './run.service';
import { SubagentRunsService } from './subagent-runs.service';
@Controller('api/runs')
export class SubagentRunsController {
  constructor(private readonly subagents: SubagentRunsService, private readonly runs: RunService) {}
  @Post(':parentId/subagents')
  async create(
    @Req() request: any,
    @Param('parentId') parentId: string,
    @Body() input: { toolCallId: string; agent: string; prompt: string },
  ) {
    if (!request.user?.dbId) throw new UnauthorizedException();
    await this.runs.assertRunScope(parentId, request.user.dbId);
    return this.subagents.create(parentId, request.user.dbId, input);
  }

  @Get(':runId/team')
  async team(@Req() request: any, @Param('runId') runId: string) {
    if (!request.user?.dbId) throw new UnauthorizedException();
    await this.runs.assertRunScope(runId, request.user.dbId);
    return this.subagents.team(runId, request.user.dbId);
  }

  @Post(':runId/team/messages')
  async message(@Req() request: any, @Param('runId') runId: string, @Body() input: { recipientId: string; message: string; messageId?: string }) {
    if (!request.user?.dbId) throw new UnauthorizedException();
    await this.runs.assertRunScope(runId, request.user.dbId);
    return this.subagents.sendTeamMessage(runId, request.user.dbId, input);
  }
}
