import { createHash } from 'node:crypto';
import { traceSubagentExecution, skillScopesAllowTool, skillRequiresToolApproval, skillRevisionDigest, substituteArguments } from '@ocean/core';
import type { LoadedSkill } from '../types.js';
import { normalizeMcpConfig, type McpServerEntry } from '../mcp/client.js';
import { skillRevision } from '../skills/skill-revision.js';
import { pluginShellPlan, type ForkShellRequest } from '../skills/pluginPromptShell.js';
import type { SessionSkillActivation } from '../skills/core-session-skills.js';
import { pluginContributions } from '../plugins/registry.js';
import type { SessionStore, StoredSession } from '../utils/session-store.js';
import { z } from 'zod';
import * as yaml from 'js-yaml';
import { readdirSync, readFileSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import type { ModelMessage } from 'ai';
import type { runChatLoop } from '../llm/chat.js';
import { agentMemoryScopeAllowed, isAgentMemoryScope, type AgentMemoryScope, type AgentDefinitionSource } from './agentMemory.js';
export interface SubagentDefinition {
  name: string; description: string; prompt: string; tools: string[]; maxSteps: number;
  memory?: AgentMemoryScope;
  source?: AgentDefinitionSource;
  disallowedTools?: string[];
  skills?: string[];
  /** References to already authorized Host MCP connections. */
  mcpServers?: string[];
  /** Inline transport configurations, never a grant to start a server. */
  inlineMcpServers?: McpServerEntry[];
}
const READ_ONLY = new Set(['file_read', 'grep', 'glob']);
const REFERENCE_TOOL_NAMES: Readonly<Record<string, string>> = { Read: 'file_read', Grep: 'grep', Glob: 'glob' };
const agentFrontmatter = z.object({
  name: z.string().regex(/^[\w-]{1,64}$/),
  description: z.string().trim().min(1),
  tools: z.union([z.string(), z.array(z.string())]).optional(),
  disallowedTools: z.union([z.string(), z.array(z.string())]).optional(),
  maxTurns: z.union([z.number(), z.string()]).optional(),
  memory: z.unknown().optional(),
  skills: z.union([z.string(), z.array(z.string())]).optional(),
  mcpServers: z.array(z.union([z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/), z.record(z.string(), z.unknown())])).max(32).optional(),
}).passthrough();

/** Reference markdownConfigLoader tool-list semantics, adapted to the existing
 * bounded, read-only child tool pool. Omitted tools never expands Host access. */
function agentTools(value: string | string[] | undefined, fallback: string[]): string[] {
  if (value === undefined) return fallback;
  const entries = typeof value === 'string' ? value.split(/[,\s]+/) : value;
  const names = entries.map(entry => entry.trim()).filter(Boolean);
  if (names.length > 128 || names.some(name => name !== '*' && !/^[a-zA-Z0-9_-]{1,128}$/.test(name)))
    throw new Error('Unsupported agent tool list');
  return [...new Set(names.map(name => Object.hasOwn(REFERENCE_TOOL_NAMES, name) ? REFERENCE_TOOL_NAMES[name] : name))];
}

/** Reference runAgent.ts: resolve explicit frontmatter Skills before the child
 * starts. Ambiguous or missing names fail closed rather than silently dropping
 * a possible restriction. Only the already-discovered Host catalog is used. */
function agentSkillNames(value: string | string[] | undefined): string[] {
  const entries = typeof value === 'string' ? value.split(/[,\s]+/) : value ?? [];
  const names = [...new Set(entries.map(entry => entry.trim()).filter(Boolean))];
  if (names.length > 64 || names.some(name => !/^[a-zA-Z0-9_.:-]{1,128}$/.test(name)))
    throw new Error('Unsupported agent Skill list');
  return names;
}

async function preloadAgentSkills(names: readonly string[], catalog: readonly LoadedSkill[],
  inherited: readonly SessionSkillActivation[], authorize?: (name: string) => Promise<boolean>) {
  const bindings = new Map(inherited.map(binding => [binding.id, binding]));
  const messages: ModelMessage[] = [];
  const seen = new Set<string>();
  for (const name of names) {
    const exact = catalog.filter(skill => skill.manifest.name === name);
    const matches = exact.length ? exact : catalog.filter(skill =>
      skill.source === 'plugin' && skill.manifest.name.endsWith(':' + name));
    if (matches.length !== 1) throw new Error('Missing or ambiguous subagent Skill: ' + name);
    const skill = matches[0];
    const id = skill.manifest.name;
    if (seen.has(id)) continue;
    seen.add(id);
    // A delegated model cannot bypass manual-only or conditional activation.
    if (skill.manifest['disable-model-invocation'] || skill.manifest.paths?.length || skill.manifest.context === 'fork')
      throw new Error('Subagent Skill requires a separate activation channel: ' + id);
    if (!authorize || !await authorize(id)) throw new Error('Subagent Skill requires explicit Host authorization: ' + id);
    const body = skill.content;
    const revision = skillRevision(skill, body);
    const current = bindings.get(id);
    const scope = skill.manifest['allowed-tools'];
    const approval = skill.manifest['requires-approval'];
    const allowedTools = current
      ? (current.allowedTools === undefined && scope === undefined ? undefined :
        [...READ_ONLY].filter(tool => skillScopesAllowTool(tool, [current.allowedTools, scope])))
      : scope;
    const requiresApproval = current
      ? [...new Set([...(current.requiresApproval ?? []), ...(approval ?? [])])]
      : approval;
    bindings.set(id, {
      id, source: skill.source ?? 'project',
      revision: current ? skillRevisionDigest(['child-preload-v1', current.revision ?? null, revision]) : revision,
      ...(allowedTools === undefined ? {} : { allowedTools: [...allowedTools] }),
      ...(requiresApproval === undefined ? {} : { requiresApproval: [...requiresApproval] }),
    });
    messages.push({ role: 'user', content: 'Preloaded Skill: ' + id + '\n' +
      substituteArguments(body, undefined, true, skill.manifest.arguments) });
  }
  return { bindings: [...bindings.values()], messages };
}

export function loadSubagents(workspace: string, home = homedir()): SubagentDefinition[] {
  const definitions = new Map<string, SubagentDefinition>();
  const paths: Array<{ dir: string; source: AgentDefinitionSource }> = [
    ...pluginContributions('agents', home).map(dir => ({ dir, source: 'plugin' as const })),
    ...([['user', home], ['project', workspace]] as const).flatMap(([source, root]) =>
      ['.claude/agents', '.ocean/agents'].map(relative => ({ dir: join(root, relative), source }))),
  ];
  for (const { dir, source } of paths) {
    let entries;
    try { if (!lstatSync(dir).isDirectory() || lstatSync(dir).isSymbolicLink()) continue; entries = readdirSync(dir, { withFileTypes: true }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue; throw error; }
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
      const file = join(dir, entry.name);
      if (lstatSync(file).size > 64 * 1024) continue;
      const match = readFileSync(file, 'utf8').replace(/\r\n/g, '\n').match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
      if (!match) continue;
      try {
        const parsed = agentFrontmatter.safeParse(yaml.load(match[1], { schema: yaml.JSON_SCHEMA }));
        if (!parsed.success) continue;
        const fields = parsed.data;
        const maxSteps = Number(fields.maxTurns ?? 8);
        if (!Number.isSafeInteger(maxSteps) || maxSteps < 1 || maxSteps > 16) continue;
        const memory = isAgentMemoryScope(fields.memory) && agentMemoryScopeAllowed(fields.memory, source) ? fields.memory : undefined;
        const mcpServers: string[] = [];
        const inlineMcpServers: McpServerEntry[] = [];
        for (const spec of fields.mcpServers ?? []) {
          if (typeof spec === 'string') {
            if (inlineMcpServers.some(server => server.id === spec)) throw new Error('Conflicting MCP server definitions');
            if (!mcpServers.includes(spec)) mcpServers.push(spec);
            continue;
          }
          const entries = Object.entries(spec);
          if (entries.length !== 1) throw new Error('Inline MCP server must have exactly one name');
          const [id, raw] = entries[0];
          if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.hasOwn(raw, 'id')) throw new Error('Invalid inline MCP config');
          const [server] = normalizeMcpConfig({ mcpServers: { [id]: raw } }).mcpServers;
          if (mcpServers.includes(id)) throw new Error('Conflicting MCP server definitions');
          mcpServers.push(id); inlineMcpServers.push(server);
        }
        const tools = agentTools(fields.tools, mcpServers.length ? ['*'] : [...READ_ONLY]);
        const disallowedTools = agentTools(fields.disallowedTools, []);
        const skills = agentSkillNames(fields.skills);
        definitions.set(fields.name, { name: fields.name, description: fields.description.replace(/\\n/g, '\n'), prompt: match[2], tools, disallowedTools, maxSteps, source, ...(skills.length ? { skills } : {}), ...(mcpServers.length ? { mcpServers } : {}), ...(inlineMcpServers.length ? { inlineMcpServers } : {}), ...(memory ? { memory } : {}) });
      } catch { /* Malformed or unsupported definitions cannot contribute executable agents. */ }
    }
  }
  return [...definitions.values()];
}

/** Named MCP references reuse only Host-discovered adapters. The server identity
 * comes from the adapter, never from model arguments or a prefix alone. */
export function isAgentMcpTool(name: string, tool: { permissionServer?: string }, servers: readonly string[]): boolean {
  const server = tool?.permissionServer;
  return typeof server === 'string' && servers.includes(server) &&
    name.startsWith('mcp__' + server + '__') && name.length > ('mcp__' + server + '__').length;
}

export function createDelegationTool(definitions: SubagentDefinition[], parent: {
  model: any; tools: Record<string, any>; systemPrompt: string;
  signal?: AbortSignal; approvalHandler?: Parameters<typeof runChatLoop>[1]['approvalHandler'];
  // The caller supplies its authoritative query engine, like runAgent.ts.
  run: (messages: ModelMessage[], options: Parameters<typeof runChatLoop>[1] & {
    serializeSessionWrite?: <T>(write: () => Promise<T>) => Promise<T>;
    inheritedSkills?: readonly SessionSkillActivation[];
    forkShell?: ForkShellRequest;
    forkShellTools?: Record<string, any>;
  }) => Promise<{ text: string }>;
  /** Derived only from the authoritative parent's Core journal. */
  inheritSkills?: () => Promise<readonly SessionSkillActivation[]>;
  skills?: readonly LoadedSkill[];
  authorizeSkillPreload?: (name: string) => Promise<boolean>;
  openInlineMcp?: (servers: readonly McpServerEntry[], invocationId: string, signal: AbortSignal) => Promise<{ tools: Record<string, any>; close: () => Promise<void> }>;
  history?: ModelMessage[];
  persistence?: { store: SessionStore; sessionId: string; workspace: string };
  /** Future writers must supply a separate authorization boundary; currently no write tools are exposed. */
  authorizeWrite?: (tool: string, input: unknown) => Promise<boolean>;
}) {
  const pending = new Map<string, { fingerprint: string; promise: Promise<unknown> }>();
  let busy = false;
  let remaining = 4;
  return {
    description: `Delegate an independent restricted task. Available agents: ${definitions.map((agent) => `${agent.name}: ${agent.description}`).join('; ')}`,
    inputSchema: z.object({ agent: z.string().min(1), task: z.string().min(1).max(16000) }),
    async execute(input: { agent: string; task: string }, execution: { toolCallId?: string; abortSignal?: AbortSignal; forkAgent?: SubagentDefinition; forkBinding?: SessionSkillActivation; forkShell?: ForkShellRequest } = {}): Promise<any> {
      const signal = parent.signal && execution.abortSignal ? AbortSignal.any([parent.signal, execution.abortSignal]) : parent.signal ?? execution.abortSignal;
      signal?.throwIfAborted();
      if (!execution.toolCallId) throw new Error('Delegation requires a stable tool call id');
      const id = execution.toolCallId;
      const fingerprint = JSON.stringify(execution.forkBinding ? [input, execution.forkAgent, execution.forkBinding, ...(execution.forkShell ? [[execution.forkShell.revision, execution.forkShell.args ?? null, execution.forkShell.sessionId]] : [])] : input);
      const existing = pending.get(id);
      if (existing) {
        if (existing.fingerprint !== fingerprint) throw new Error('Delegation id reused with different input');
        return existing.promise;
      }
      // Completed parent tool results are the existing persisted recovery boundary.
      for (const message of parent.history ?? []) {
        if (message.role !== 'tool' || !Array.isArray(message.content)) continue;
        const result = message.content.find((part) => part.type === 'tool-result' && part.toolName === 'delegate_task' && part.toolCallId === id);
        if (result && result.type === 'tool-result') return (result.output as any)?.value ?? result.output;
      }
      const definition = execution.forkAgent ?? definitions.find((agent) => agent.name === input.agent);
      if (!definition) throw new Error('Unknown subagent');
      if (busy) throw new Error('Subagent concurrency limit reached');
      if (remaining-- <= 0) throw new Error('Delegation budget exhausted');
      busy = true;
      const promise = (async () => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(new Error('Subagent time budget exceeded')), 60_000);
        let inlineMcp: Awaited<ReturnType<NonNullable<typeof parent.openInlineMcp>>> | undefined;
        let task: NonNullable<StoredSession['subagent']> | undefined;
        let childId: string | undefined;
        let heartbeat: ReturnType<typeof setInterval> | undefined;
        const persistence = parent.persistence;
        let persistChain: Promise<void> = Promise.resolve();
        // Sidechain transcript commits and heartbeat metadata share a writer
        // queue; otherwise a heartbeat can race the transcript's revision CAS.
        const serializeSessionWrite = <T>(write: () => Promise<T>): Promise<T> => {
          const next = persistChain.then(write);
          persistChain = next.then(() => undefined, () => undefined);
          return next;
        };
        const persistTask = (): Promise<void> => {
          if (!persistence || !childId || !task) return Promise.resolve();
          const snapshot = { ...task };
          return serializeSessionWrite(() => persistence.store.saveSubagent(childId!, persistence.workspace, snapshot));
        };
        try {
          if (persistence) {
            childId = createHash('sha256').update(JSON.stringify([persistence.sessionId, id])).digest('hex');
            let child;
            try { child = await persistence.store.load(childId, persistence.workspace); }
            catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; child = await persistence.store.create(persistence.workspace, `Subagent ${definition.name}`, childId); }
            const inputDigest = createHash('sha256').update(fingerprint).digest('hex');
            if (child.subagent) {
              if (child.subagent.inputDigest !== inputDigest || child.subagent.parentSessionId !== persistence.sessionId) throw new Error('Subagent identity conflicts with persisted input');
              if (child.subagent.status === 'succeeded') return child.subagent.result;
              throw new Error('Subagent outcome unknown or terminal; automatic replay prohibited');
            }
            task = { ownerPid: process.pid, parentSessionId: persistence.sessionId, toolCallId: id, agent: definition.name, inputDigest, status: 'prepared' };
            await persistTask();
            task.status = 'running'; await persistTask();
            heartbeat = setInterval(() => {
              void persistTask().catch(() => undefined);
            }, 5_000);
          }
          const inherited = await parent.inheritSkills?.() ?? [];
          const preloaded = await preloadAgentSkills(definition.skills ?? [], parent.skills ?? [], inherited, parent.authorizeSkillPreload);
          const inheritedSkills = preloaded.bindings;
          if (execution.forkBinding) {
            const fork = execution.forkBinding;
            const existing = inheritedSkills.findIndex(binding => binding.id === fork.id);
            if (existing >= 0) {
              const previous = inheritedSkills[existing];
              const scope = previous.allowedTools === undefined && fork.allowedTools === undefined ? undefined :
                Object.keys(parent.tools).filter(name => skillScopesAllowTool(name, [previous.allowedTools, fork.allowedTools]));
              inheritedSkills[existing] = { ...fork, revision: skillRevisionDigest(['fork-child-v1', previous.revision ?? null, fork.revision ?? null]),
                ...(scope === undefined ? {} : { allowedTools: scope }),
                requiresApproval: [...new Set([...(previous.requiresApproval ?? []), ...(fork.requiresApproval ?? [])])] };
            } else inheritedSkills.push(fork);
          }
          const scopes = inheritedSkills.map(skill => skill.allowedTools);
          const servers = definition.mcpServers ?? [];
          const inline = definition.inlineMcpServers ?? [];
          const inlineIds = inline.map(server => server.id);
          if (inline.length) {
            if (!parent.openInlineMcp) throw new Error('Inline agent MCP requires an authorized Host connection factory');
            inlineMcp = await parent.openInlineMcp(inline, id, signal ? AbortSignal.any([signal, controller.signal]) : controller.signal);
          }
          // Never fall back to a similarly named parent connection.
          const candidates = { ...Object.fromEntries(Object.entries(parent.tools).filter(([name, tool]) => !isAgentMcpTool(name, tool, inlineIds))), ...inlineMcp?.tools };
          const tools = Object.fromEntries(Object.entries(candidates).filter(([name, tool]) =>
            (READ_ONLY.has(name) || isAgentMcpTool(name, tool, servers)) &&
            skillScopesAllowTool(name, scopes) &&
            (definition.tools.includes('*') || definition.tools.includes(name)) &&
            !definition.disallowedTools?.includes('*') && !definition.disallowedTools?.includes(name)));
          const forkShellTools: Record<string, any> = {};
          if (execution.forkShell) {
            const request = execution.forkShell;
            if (!execution.forkBinding || request.activationId !== id || request.revision !== execution.forkBinding.revision ||
                skillRevision(request.skill, request.body) !== request.revision || request.skill.content !== request.body)
              throw new Error('Fork Skill shell binding changed');
            const plan = pluginShellPlan(request.skill, request.body, request.args, request.sessionId, id, id);
            for (const call of plan.calls) {
              if (!parent.tools[call.name] || !skillScopesAllowTool(call.name, scopes) ||
                  definition.disallowedTools?.includes('*') || definition.disallowedTools?.includes(call.name))
                throw new Error('Fork Skill shell tool is unavailable or denied: ' + call.name);
              forkShellTools[call.name] = parent.tools[call.name];
            }
          }
          // Opt-in memory follows the discovered definition and the parent's
          // live file-read policy. A child remains read-only; memory never
          // adds a file-write, shell, or nested delegation tool.
          const memory = definition.memory && definition.source && tools.file_read?.readAgentMemory &&
            !skillRequiresToolApproval(['file_read'], inheritedSkills.map(skill => skill.requiresApproval))
            ? await tools.file_read.readAgentMemory({ name: definition.name, scope: definition.memory, source: definition.source })
            : undefined;
          const childMessages: ModelMessage[] = [
            ...(typeof memory === 'string' && memory ? [{ role: 'user' as const, content: memory }] : []),
            ...preloaded.messages,
            { role: 'user', content: input.task },
          ];
          const childSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
          const result = await traceSubagentExecution(childId, childSignal, () => parent.run(childMessages, {
            model: parent.model, tools, inheritedSkills,
            ...(execution.forkShell && { forkShell: execution.forkShell, forkShellTools }),
            systemPrompt: `${parent.systemPrompt}\nYou are ${servers.length ? 'a restricted subagent; MCP actions require separate authorization' : 'a read-only subagent'}. Complete only the delegated task.\n${definition.prompt}`,
            maxSteps: definition.maxSteps,
            ...(persistence && childId ? { journal: { store: persistence.store, sessionId: childId, workspace: persistence.workspace }, serializeSessionWrite } : {}),
            approvalHandler: parent.approvalHandler,
            signal: childSignal,
            // No delegation context: nesting is disabled.
          }));
          signal?.throwIfAborted(); controller.signal.throwIfAborted();
          const output = { taskId: childId ?? id, agent: definition.name, result: result.text.slice(0, 32000) };
          if (persistence && childId && task) { task.status = 'succeeded'; task.result = output; await persistTask(); }
          return output;
        } catch (error) {
          if (persistence && childId && task) {
            task.status = signal?.aborted || controller.signal.aborted ? 'cancelled' : 'unknown'; task.error = String(error);
            await persistTask();
          }
          throw error;
        } finally {
          try { await inlineMcp?.close(); }
          finally { clearTimeout(timer); if (heartbeat) clearInterval(heartbeat); busy = false; }
        }
      })();
      pending.set(id, { fingerprint, promise });
      return promise;
    },
  };
}
