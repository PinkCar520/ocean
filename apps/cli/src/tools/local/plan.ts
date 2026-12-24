import { LocalTool, LocalToolResponse } from '@ocean/local-tools/tools/base.js';
import { createTaskPlanTool } from '../task-plan.js';

interface PlanParams {
  action: 'start' | 'update' | 'list' | 'exit';
  subjects?: string[];
  id?: string;
  status?: 'todo' | 'doing' | 'done' | 'failed';
  sessionId?: string;
}

/**
 * Daemon RPC adapter over the one todo system (编号3): same
 * createTaskPlanTool / TodoSnapshot as the interactive CLI, volatile
 * per-session state. No second task manager.
 */
export class PlanTool extends LocalTool<PlanParams, any> {
  readonly name = 'local_plan';
  readonly description = 'Manage the session todo list. Action "start" requires "subjects". Completion derives from execution evidence; update done is gated.';
  private readonly tools = new Map<string, ReturnType<typeof createTaskPlanTool>>();

  private toolFor(sessionId: string) {
    let tool = this.tools.get(sessionId);
    if (!tool) {
      tool = createTaskPlanTool({ workspace: process.cwd(), getSessionId: () => sessionId });
      this.tools.set(sessionId, tool);
    }
    return tool;
  }

  async execute(params: PlanParams): Promise<LocalToolResponse<any>> {
    const sessionId = params.sessionId || 'daemon';
    const result = await this.toolFor(sessionId).execute({
      action: params.action,
      subjects: params.subjects,
      id: params.id,
      status: params.status,
    });
    if ('error' in result) return { success: false, error: result.error, data: result };
    return {
      success: true,
      data: {
        mode: result.mode, revision: result.revision, message: result.message,
        tasks: result.tasks.map(task => ({
          id: task.id, subject: task.subject, status: task.status,
          description: task.doneWhen, blockedBy: task.dependsOn,
        })),
      },
      uiHint: 'tree',
    };
  }
}
