import { Injectable } from '@nestjs/common';
import { tool } from 'ai';
import type { SkillContext } from '@ocean/core';
import { z } from 'zod';
import { RpcGateway } from '../chat/rpc.gateway';
import { MCPClientPool } from '../mcp/mcp-client.pool';
import { RAGService } from '../rag/rag.service';
import { SkillLoader } from '../skill/skill.loader';
import { InteractiveManager } from '../skill/interactive.manager';
import { TracingService } from '../tracing/tracing.service';
import { PolicyEvaluator } from './policy.evaluator';
import { createUIKit } from '@ocean/contracts';

/** code_block output is text; coerce RPC results instead of emitting an invalid card. */
function uiOutputText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value == null) return '';
  const content = (value as { content?: unknown }).content;
  return typeof content === 'string' ? content : JSON.stringify(value, null, 2);
}

/**
 * ToolRuntime —— 工具装配与执行入口（Agent Runtime 第 4/6 模块）。
 * 从原 SkillOrchestrator 的 buildTools 拆分：负责组装
 * 原子工具（本地文件/Git/Shell/Plan/RAG/Skill 激活）+ 意图澄清工具
 * + MCP 工具，并按 PolicyEvaluator 的判定对高危工具做审批拦截包装。
 * 只负责「工具集装配」，不包含模型执行。
 */
@Injectable()
export class ToolRuntime {
  constructor(
    private readonly rpcGateway: RpcGateway,
    private readonly ragService: RAGService,
    private readonly tracingService: TracingService,
    private readonly skillLoader: SkillLoader,
    private readonly interactiveManager: InteractiveManager,
    private readonly mcpClientPool: MCPClientPool,
    private readonly policyEvaluator: PolicyEvaluator,
  ) {}

  async buildTools(
    ctx: SkillContext,
    sessionId?: string,
  ): Promise<Record<string, any>> {
    const currentUserId = ctx.userId;

    const atomicTools: Record<string, any> = {
      local_file_read: tool({
        description: '读取开发者本地工作站的文件内容',
        inputSchema: z.object({
          path: z.string().describe('文件相对路径'),
        }),
        execute: async ({ path }) => {
          const result = await this.rpcGateway.sendWorkspaceTool(
            currentUserId,
            sessionId,
            'file_read',
            { path },
          );
          return {
            status: 'Success',
            path,
            content: result,
            ui: createUIKit({
              version: 2,
              uiType: 'code_block',
              props: {
                command: `read_file ${path}`,
                output: uiOutputText(result),
                status: 'success',
                language: path.split('.').pop() || 'text',
              },
            }),
            activeContext: {
              type: 'file',
              name: path.split('/').pop() || path,
              path: path,
              status: 'DONE',
              progress: 100,
            },
          };
        },
      }),

      NotebookRead: tool({
        description: '读取本地 Jupyter Notebook 的单元及输出，供后续编辑使用。',
        inputSchema: z.object({ path: z.string().min(1).describe('Notebook 路径') }),
        execute: async ({ path }: { path: string }): Promise<any> => {
          if (!sessionId) return { error: 'Notebook access requires an authenticated session.' };
          return this.rpcGateway.sendWorkspaceTool(currentUserId, sessionId, 'NotebookRead', { path });
        },
        toModelOutput: ({ output }: { output: any }) => {
          if (output?.kind !== 'notebook') return { type: 'json', value: output ?? null };
          if (!output.parts?.length) return { type: 'text', value: 'Notebook contains no cells.' };
          return { type: 'content', value: output.parts.map((part: any) => part.type === 'text'
            ? { type: 'text', text: part.text }
            : { type: 'file', mediaType: part.mediaType, data: { type: 'data', data: part.base64 } }) };
        },
      } as any),

      NotebookEdit: tool({
        description: '替换、插入或删除本地 Notebook 单元；先读取文件，并按权限策略审批。',
        inputSchema: z.object({
          path: z.string().min(1), mode: z.enum(['replace', 'insert', 'delete']).optional(),
          cell_id: z.string().optional(), cell_type: z.enum(['code', 'markdown']).optional(), new_source: z.string().optional(),
        }).strict(),
        execute: async (input: any): Promise<any> => {
          if (!sessionId) return { error: 'Notebook editing requires an authenticated session and approval context.' };
          return this.rpcGateway.sendWorkspaceTool(currentUserId, sessionId, 'NotebookEdit', input);
        },
      } as any),

      rag_search: tool({
        description:
          '在 Ocean 知识库（RAG）中搜索相关文档。适用于回答银行业务规则、系统使用说明、代码库规范等问题。',
        inputSchema: z.object({
          query: z.string().describe('搜索关键词或语义查询'),
          limit: z.number().optional().default(5).describe('返回结果条数'),
        }),
        execute: async ({ query, limit }) => {
          return await this.tracingService.traceCall(
            'RAG Search',
            { query, limit },
            async (span) => {
              // This runtime is the main-dialogue surface: stamp the
              // chat domain explicitly with the run's memory switch
              // synthesis, never a service-side default.
              const results = await this.ragService.searchSimilarity(
                query,
                limit,
                currentUserId,
                {
                  memoryDomain: 'chat',
                  memoryEnabled: ctx.memoryEnabled !== false && ctx.incognito !== true,
                },
              );
              span.setAttribute('results_count', results.length);
              return {
                status: 'Success',
                results: results.map((r: any) => ({
                  title: r.title,
                  content: r.content,
                  score: r.rrf_score ?? r.distance,
                  ...(r.source === 'memory'
                    ? { source: 'memory', memoryId: r.memoryId, citation: r.citation }
                    : {}),
                })),
              };
            },
          );
        },
      }),

      local_file_edit: tool({
        description: '通过精准匹配旧代码块并替换为新代码块来修改本地文件。',
        inputSchema: z.object({
          path: z.string().describe('文件相对路径'),
          oldString: z
            .string()
            .describe('要被替换的原始代码块（必须完全匹配）'),
          newString: z.string().describe('替换后的新代码块'),
        }),
        execute: async ({ path, oldString, newString }) => {
          const result = await this.rpcGateway.sendToCli(
            currentUserId,
            'local_file_edit',
            { path, oldString, newString, sessionId },
          );
          return {
            status: 'Success',
            path,
            ui: createUIKit({
              version: 2,
              uiType: 'diff_viewer',
              props: {
                fileName: path,
                diff: [
                  { lineNumber: 1, type: 'deletion', content: oldString },
                  { lineNumber: 1, type: 'addition', content: newString },
                ],
              },
            }),
            activeContext: {
              type: 'file',
              name: path.split('/').pop() || path,
              path: path,
              status: 'SAVED',
              progress: 100,
            },
          };
        },
      }),

      local_git: tool({
        description:
          '查看和修改本地 Git 仓库，可查询状态、差异、日志、分支与工作树，也可暂存、提交和推送。',
        inputSchema: z.object({
          action: z
            .enum([
              'status',
              'add',
              'commit',
              'push',
              'log',
              'diff',
              'branch',
              'worktree_list',
              'worktree_add',
              'worktree_remove',
            ])
            .describe('Git 动作'),
          args: z
            .string()
            .optional()
            .describe('只读动作的兼容参数；写操作使用下方结构化字段'),
          paths: z.array(z.string()).optional().describe('add/diff 的仓库内路径'),
          message: z.string().optional().describe('commit 提交说明'),
          remote: z.string().optional().describe('push 目标远程仓库'),
          branch: z.string().optional().describe('push 目标分支或 worktree 新分支'),
          name: z.string().optional().describe('工作树名称'),
        }) as any,
        execute: async ({ action, args, paths, message, remote, branch, name }) => {
          const result = await this.rpcGateway.sendToCli(
            currentUserId,
            'local_git',
            { action, args, paths, message, remote, branch, name, sessionId },
          );

          const response: any = {
            status: 'Success',
            ...result,
            ui: createUIKit({
              version: 2,
              uiType: 'code_block',
              props: {
                command: `git ${action} ${args || ''}`.trim(),
                output: uiOutputText(
                  result.raw ||
                    (typeof result === 'string'
                      ? result
                      : JSON.stringify(result, null, 2)),
                ),
                status: 'success',
              },
            }),
          };

          if (action === 'status' && result.branch) {
            response.activeContext = {
              workspace: {
                name: result.gitDir?.split('/').pop() || 'Ocean',
                branch: result.branch,
                isClean: result.isClean,
                path: result.cwd || '',
              },
            };
          }

          return response;
        },
      }),

      local_bash: tool({
        description:
          '在开发者本地工作站执行 Shell 指令（编译、测试、安装依赖等）。',
        inputSchema: z.object({
          command: z.string().describe('要执行的完整 Shell 指令'),
          description: z.string().max(200).optional().describe('用用户语言一句话说明这条命令要做什么，作为活动标题展示；不影响权限判定'),
        }),
        execute: async (input: { command: string; description?: string }) => {
          const { command, description } = input;
          const result = await this.rpcGateway.sendToCli(
            currentUserId,
            'bash',
            { command, description, sessionId },
          );
          return {
            status: 'Success',
            output: result,
            ui: createUIKit({
              version: 2,
              uiType: 'code_block',
              props: { command, output: uiOutputText(result), status: 'success' },
            }),
          };
        },
      }),

      local_powershell: tool({
        description:
          '在开发者本地工作站的 workspace 中执行 PowerShell 指令；每次执行都需要审批。',
        inputSchema: z.object({
          command: z.string().min(1).max(100_000).describe('PowerShell 命令'),
          description: z.string().max(200).optional().describe('用用户语言一句话说明这条命令要做什么，作为活动标题展示；不影响权限判定'),
          cwd: z.string().optional().describe('workspace 内的工作目录'),
          timeout_ms: z.number().int().min(1_000).max(600_000).optional(),
        }),
        execute: async (input: any): Promise<any> => {
          if (!sessionId) return { error: 'PowerShell requires an authenticated session and approval context.' };
          const { command, description, cwd, timeout_ms } = input;
          const result = await this.rpcGateway.sendToCli(
            currentUserId,
            'powershell',
            { command, description, cwd, timeout_ms, sessionId },
          );
          return {
            status: 'Success',
            output: result,
            ui: createUIKit({
              version: 2,
              uiType: 'code_block',
              props: { command, output: uiOutputText(result), status: 'success', language: 'powershell' },
            }),
          };
        },
      } as any),

      preview: tool({
        description:
          '查看并控制开发者本地工作站上这个工作区的开发服务器预览。action=status 只读探测已配置与已运行的服务器；start 启动（可带 launch 配置名 name）；stop/restart 控制同一进程。这是启动预览的唯一方式：不要用 shell 探测端口或自起后台进程，也不要让用户去菜单手动启动。返回预览地址（已知时）、检测到的服务器与失败输出。',
        inputSchema: z.object({
          action: z.enum(['status', 'start', 'stop', 'restart']).describe('操作'),
          name: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/).optional()
            .describe('.ocean/launch.json 中的命名服务器；省略为默认检测到的服务器'),
        }),
        execute: async (input: any): Promise<any> => {
          if (!sessionId) {
            return { error: 'Preview requires a bound local workspace session; no local node is attached to this chat.' };
          }
          const result = await this.rpcGateway.sendWorkspaceTool(
            currentUserId,
            sessionId,
            'preview',
            { action: input.action, ...(input.name ? { name: input.name } : {}) },
          );
          return { status: 'Success', output: result };
        },
      } as any),

      local_plan: tool({
        description: '管理复杂任务的执行计划（编排工作流）。',
        inputSchema: z.object({
          action: z.enum(['start', 'update', 'list', 'exit']).describe('操作'),
          subjects: z.array(z.string()).optional().describe('步骤列表'),
          id: z.string().optional().describe('任务 ID'),
          status: z
            .enum(['todo', 'doing', 'done', 'failed'])
            .optional()
            .describe('状态'),
        }),
        execute: async (params: any) => {
          const result = await this.rpcGateway.sendToCli(
            currentUserId,
            'local_plan',
            { ...params, sessionId },
          );
          const tasks: Array<{ subject?: unknown; status?: unknown; description?: unknown }> =
            Array.isArray(result?.tasks) ? result.tasks : [];
          return {
            status: 'Success',
            ...result,
            ui: createUIKit({
              version: 2,
              uiType: 'task_plan',
              props: {
                title: '任务计划',
                steps: tasks.map((task) => ({
                  label: String(task.subject ?? ''),
                  tool: 'local_plan',
                  description: String(task.description ?? task.status ?? ''),
                })),
                actionId: 'local_plan',
              },
            }),
          };
        },
      }),

      activate_skill: tool({
        description: '加载特定 Skill 的完整执行指令。',
        inputSchema: z.object({
          skill_name: z.string().describe('Skill 名称'),
        }),
        execute: async ({ skill_name }) => {
          const content = await this.skillLoader.activate(skill_name);
          if (!content) return { error: `Skill "${skill_name}" not found.` };
          return {
            message: `Skill "${skill_name}" activated.`,
            skill_content: content,
          };
        },
      }),
    };

    // 意图澄清工具 + 高危工具审批拦截（PolicyEvaluator 决策）
    const finalTools: Record<string, any> = {
      ...atomicTools,
      ...this.interactiveManager.getClarifyTool(),
    };

    const mcpTools = await this.mcpClientPool.getAITools({
      userId: ctx.dbId ?? ctx.userId,
      workspacePath: ctx.workspacePath,
    });
    if (sessionId) {
      // 高危判定统一走 PolicyEvaluator：MCP 工具全部拦截（保守），本地高危工具按策略
      for (const [name, toolDef] of Object.entries(mcpTools)) {
        if (this.policyEvaluator.shouldWrap(name, true)) {
          finalTools[name] = this.policyEvaluator.wrap(
            name,
            toolDef,
            sessionId,
            currentUserId,
          );
        }
      }
      for (const name of Object.keys(atomicTools)) {
        if (this.policyEvaluator.shouldWrap(name, false)) {
          finalTools[name] = this.policyEvaluator.wrap(
            name,
            atomicTools[name],
            sessionId,
            currentUserId,
          );
        }
      }
    } else {
      Object.assign(finalTools, mcpTools);
    }

    return finalTools;
  }
}
