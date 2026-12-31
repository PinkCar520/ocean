import { z } from 'zod';
import type { ToolContext, ToolResult } from '../host.js';
import {
  DevServerManager, type DevServerInfo,
} from './dev-server.js';

/**
 * Model-facing preview tool (docs/specs/preview-tool-and-prompts.md): one name, one parameter
 * shape and one result shape on every host, backed by the same dev
 * server manager as the Browser tab server menu. Status is read-only;
 * start/stop/restart change local process state and go through the
 * ordinary approval chain (requiresApproval + host policy).
 */

const sharedManager = new DevServerManager();

export function previewManager(): DevServerManager {
  return sharedManager;
}

export interface PreviewResult {
  action: 'status' | 'start' | 'stop' | 'restart';
  workspace: string;
  script: string | null;
  command: string | null;
  configError: string | null;
  /** Preview address when a server is running and its URL is known. */
  url: string | null;
  running: DevServerInfo['running'];
  servers: NonNullable<DevServerInfo['servers']>;
  detected: DevServerInfo['detected'];
  candidates: DevServerInfo['candidates'];
}

function toResult(
  action: PreviewResult['action'], info: DevServerInfo, name?: string,
): PreviewResult {
  const named = name
    ? info.servers?.find(server => server.name === name) : undefined;
  const running = named ? named.running : info.running;
  return {
    action,
    workspace: info.workspace,
    script: info.script,
    command: info.command,
    configError: info.configError,
    url: running?.url ?? null,
    running,
    servers: info.servers ?? [],
    detected: info.detected,
    candidates: info.candidates,
  };
}

export function createPreviewTool(manager: DevServerManager = sharedManager) {
  return {
    name: 'preview',
    description:
      'Inspect and control this workspace\'s development server for preview. '
      + 'Use action "status" to detect configured/running servers, "start" to '
      + 'start one (optionally by launch-configuration name), "stop" and '
      + '"restart" to control it. This is the only way to start a preview: '
      + 'do not probe ports or launch background processes through the shell, '
      + 'and do not ask the user to start it from a menu. Returns the preview '
      + 'URL when known, plus detected servers and failure output.',
    requiresApproval: true,
    inputSchema: z.object({
      action: z.enum(['status', 'start', 'stop', 'restart'])
        .describe('status is read-only; start/stop/restart change local process state'),
      name: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/).optional()
        .describe('Named launch configuration from .ocean/launch.json; omit for the default detected server'),
    }),
    async execute(
      input: { action: 'status' | 'start' | 'stop' | 'restart'; name?: string },
      ctx: ToolContext,
    ): Promise<ToolResult> {
      try {
        // Approval already happened in the host chain before execute;
        // the manager confirmation flag mirrors that decision so manual
        // mode does not ask twice.
        const options = {
          workspace: ctx.cwd,
          name: input.name,
          permissionMode: 'auto' as const,
          confirmed: true,
        };
        let info = input.action === 'status'
          ? await manager.info(ctx.cwd)
          : input.action === 'start'
            ? await manager.start(options)
            : input.action === 'stop'
              ? await manager.stop(ctx.cwd, input.name)
              : await manager.restart(options);
        if (input.action === 'start' || input.action === 'restart') {
          // Wait (bounded) for the preview URL or a settled failure so
          // the model gets an address or a reason, not a race.
          for (let attempt = 0; attempt < 40; attempt += 1) {
            const current = toResult(input.action, info, input.name);
            const failure = input.name
              ? current.servers.find(server => server.name === input.name)?.failure
              : undefined;
            if (current.url || failure || !current.running) break;
            await new Promise(resolve => setTimeout(resolve, 250));
            info = await manager.info(ctx.cwd);
          }
        }
        const result = toResult(input.action, info, input.name);
        if (input.action === 'start' || input.action === 'restart') {
          const failure = input.name
            ? result.servers.find(server => server.name === input.name)?.failure
            : undefined;
          if (!result.running && failure) {
            return {
              data: result,
              error: `Preview server failed to start (exit ${failure.exitCode ?? '?'}). `
                + `Output tail:\n${failure.outputTail}`,
            };
          }
          if (!result.running) {
            return {
              data: result,
              error: 'Preview server did not stay running. '
                + 'Check detected servers and launch configuration with action "status".',
            };
          }
        }
        return { data: result };
      } catch (error) {
        return {
          data: null,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    },
  };
}
