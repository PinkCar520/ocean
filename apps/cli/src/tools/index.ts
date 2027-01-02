import '../observability/registerLocalToolDiagnostics.js';
import { executeTool } from '@ocean/local-tools/tools/base.js';
import { createUIKit } from '@ocean/contracts';
import { bashHostAuthorizationEvidence, bashPermissionSuggestions, intersectReferenceBashSuggestions, inspectBashCommand, isPlanReadOnlyGit, scopedBashRead } from '@ocean/local-tools/tools/bash-approval.js';
import { bashToolHasPermission, resolveHostedBashPermission, agreesWithBashStructure, analyzeSed, referenceFiniteReadOperands, type ReferenceBashPermissionContext, checkBashCompoundPathRestrictions, literalBashReadOnly, isCurrentDirectoryBareGitRepo, analyzeReferenceBash, referenceBashCreatePaths } from '@ocean/core';
import type { CliToolGate, AdditionalPermissionRestriction } from './core-tool-authorization.js';
import { classifyPathAlias, defaultPermissionPathFs } from './permission-path-evidence.js';
import type { PermissionNotice } from '@ocean/core';
import { SecurityEngine } from '@ocean/local-tools/utils/security.js';
import { parseShellCommand, skillCommandRulesMatch, checkReadPermissionForTool, checkWritePermissionForTool, isExemptLaunchTarget, isProtectedDirectoryCreation, type SkillBinding } from '@ocean/core';
import { lstat, realpath } from 'node:fs/promises';
import { executeManagedDirectorySearch, type ManagedDirectorySearch } from '@ocean/local-tools/tools/bashSearchTraversal.js';
import { GitTool, buildGitArgs, type GitParams } from '@ocean/local-tools/tools/local/git.js';
import * as path from 'node:path';
import { createCheckpointTool } from '@ocean/local-tools/tools/checkpoint.js';
import { createPreviewTool } from '@ocean/local-tools/tools/preview.js';
import { jsonSchema } from 'ai';
import { z } from 'zod';
import { McpClientManager, type McpServerEntry } from '../mcp/client.js';
import { createBashTool, createFileWriteTool, createFileEditTool, createFilePatchTool } from '@ocean/local-tools/tools/core-tools.js';
import { createFileReadTool, createNotebookReadTool } from '@ocean/local-tools/tools/FileReadTool/FileReadTool.js';
import { createGrepTool } from '@ocean/local-tools/tools/GrepTool/GrepTool.js';
import { createGlobTool } from '@ocean/local-tools/tools/GlobTool/GlobTool.js';
import type { LoadedSkill, ToolContext } from '../types.js';
import { createSkillActivationTool } from './skill-tool.js';
import { skillRevision } from '../skills/skill-revision.js';
import { bundledSkillResourceForPath } from '../skills/bundledSkills.js';
import { createGitAgentTool, gitPullCommand } from '@ocean/local-tools/tools/local/git-agent.js';
import { createWorktreeTools, worktreeCreationParams, worktreeRemovalParams } from '@ocean/local-tools/tools/local/worktree.js';

/** Apply explicit Bash restrictions to the structured Git command too.
 * A Bash Allow never authorizes a structured Git mutation. */
function structuredGitRestriction(input: GitParams | { action: 'pull' }, policy: PermissionPolicy): 'ask' | 'deny' | undefined {
  if (!input || typeof input.action !== 'string') return undefined;
  let command: string;
  try {
    if (input.action === 'pull') command = gitPullCommand;
    else {
      const args = buildGitArgs(input);
      if (!args) return undefined;
      const verb = input.action.startsWith('worktree_') ? 'worktree' : input.action;
      const quote = (arg: string) => /^[a-zA-Z0-9_./:=@+-]+$/.test(arg) ? arg : "'" + arg.replace(/'/g, "'\\''") + "'";
      const commandArgs = input.action === 'commit' ? [...args, '--only', '--', ...(input.paths ?? [])] : args;
      command = ['git', verb, ...commandArgs].map(quote).join(' ');
    }
  } catch { return undefined; } // The structured tool still validates invalid inputs.
  const decision = policy.evaluateDecision('bash', { command });
  return (decision.source === 'rule' || decision.source === 'deny-rule') && decision.action !== 'allow' ? decision.action : undefined;
}
import { createTaskPlanTool, type PlanStorage } from './task-plan.js';
import { createPowerShellTool, resolvePowerShellCommandSegments, checkPowerShellSubcommandPolicy } from '@ocean/local-tools/tools/powershell.js';
import { PermissionPolicy, defaultSessionPermissionGrants } from '@ocean/local-tools/utils/permission-policy.js';
import { shouldUseSandbox } from '@ocean/local-tools/utils/sandbox/shouldUseSandbox.js';
import { NotebookSnapshots } from '@ocean/local-tools/utils/notebook-snapshots.js';
import { createReadFileStateScope } from '@ocean/local-tools/utils/fileStateScope.js';
import { createNotebookEditTool } from '@ocean/local-tools/tools/notebook-edit.js';
import { createLspTool } from './lsp.js';
import { createMemoryTool } from './memory.js';
import { createWebTools } from './web.js';
import { ensureScratchpadDir, scratchpadResourceForPath } from '../utils/permissions/scratchpad.js';
import { loadAgentMemoryPrompt, type AgentMemoryBinding } from '../subagents/agentMemory.js';

/**
 * Get all available tools for the AI
 */
export function getTools(context: ToolContext, skills: LoadedSkill[] = [], planStorage?: PlanStorage) {
  const readPolicy = new PermissionPolicy(context.cwd, undefined, {
    mode: context.getPermissionMode ?? context.permissionMode, autoPolicies: context.getAutoPolicies ?? context.autoPolicies,
    verifyWorkspaceTrust: context.verifyWorkspaceTrust,
    settings: context.commandPermissionSettings,
    sources: context.permissionSources,
    additionalDirectories: context.commandAdditionalDirectories,
    sessionId: () => context.getSessionId?.() ?? context.sessionId,
  });
  const canRead = (file: string) => readPolicy.evaluate('file_read', { path: file }) === 'allow';
  const notebookSnapshots = new NotebookSnapshots();
  const readFileState = createReadFileStateScope();
  const taskPlan = createTaskPlanTool({
    workspace: context.cwd,
    getSessionId: context.getSessionId ?? (() => context.sessionId),
    storage: planStorage,
  });
  const tools: Record<string, any> = {
    checkpoint: createCheckpointTool(),
    preview: createPreviewTool(),
    bash: createBashTool(),
    powershell: createPowerShellTool(),
    file_read: createFileReadTool(notebookSnapshots, false, readFileState),
    NotebookRead: createNotebookReadTool(notebookSnapshots, readFileState),
    file_write: createFileWriteTool(readFileState),
    file_edit: createFileEditTool(readFileState),
    file_patch: createFilePatchTool(readFileState),
    NotebookEdit: createNotebookEditTool(notebookSnapshots),
    lsp: createLspTool(),
    project_memory: createMemoryTool({
      sensitiveTopicsEnabled: context.getMemorySensitiveTopicsEnabled
        ?? (() => readPolicy.getMemorySensitiveTopicsEnabled()),
    }),
    grep: createGrepTool(canRead),
    glob: createGlobTool(canRead),
    local_git: createGitAgentTool(context.cwd),
    task_plan: taskPlan,
  };
  if (planStorage?.saveWorktree) Object.assign(tools, createWorktreeTools(context.cwd, planStorage));
  for (const tool of createWebTools()) tools[tool.name] = tool;
  tools.activate_skill = createSkillActivationTool(skills, () => ({ workspace: context.cwd, userId: context.userId, sessionId: context.getSessionId?.() ?? context.sessionId }));
  return tools;
}

/** Host-only factory reuses ordinary MCP schemas and live permission adapters. */
export type AgentMcpHost = (servers: readonly McpServerEntry[], authorize: (server: McpServerEntry) => Promise<boolean>, signal: AbortSignal) => Promise<{ tools: Record<string, any>; close: () => Promise<void> }>;
export function createAgentMcpHost(context: ToolContext, planStorage?: PlanStorage, allowedNames?: ReadonlySet<string>): AgentMcpHost {
  return async (servers, authorize, signal) => {
    const policy = new PermissionPolicy(context.cwd, undefined, { mode: context.getPermissionMode ?? context.permissionMode, autoPolicies: context.getAutoPolicies ?? context.autoPolicies,
      verifyWorkspaceTrust: context.verifyWorkspaceTrust, settings: context.commandPermissionSettings, sources: context.permissionSources,
      additionalDirectories: context.commandAdditionalDirectories, sessionId: context.getSessionId ?? (() => context.sessionId) });
    const taskPlan = getTools(context, [], planStorage).task_plan;
    const version = policy.getPolicyVersion();
    const manager = new McpClientManager({ workspacePath: context.cwd }, context.verifyWorkspaceTrust);
    const check = async (server: McpServerEntry) => {
      context.verifyWorkspaceTrust?.(); signal.throwIfAborted();
      return !policy.isPlanning() && !(policy.getSelectedMode() === 'auto' && policy.getAutoPolicies().dontAsk) && !await taskPlan.isPlanMode() &&
        policy.getPolicyVersion() === version && policy.evaluate('mcp__' + server.id + '__connect', {}, server.id) !== 'deny' &&
        (!allowedNames || [...allowedNames].some(name => name.startsWith('mcp__' + server.id + '__')));
    };
    try {
      await manager.connectScopedServers(servers, async server => {
        if (!await check(server) || !await authorize(server)) return false;
        return check(server);
      }, signal);
      for (const server of servers) if (!await check(server)) throw new Error('MCP policy changed during child connection setup');
      const all = await toAgentToolSet(context, manager, [], planStorage);
      signal.throwIfAborted();
      const tools = Object.fromEntries(Object.entries(all).filter(([name, tool]) =>
        tool.permissionServer && servers.some(server => server.id === tool.permissionServer) &&
        name.startsWith('mcp__' + tool.permissionServer + '__') && (!allowedNames || allowedNames.has(name))));
      return { tools, close: () => manager.disconnectAll() };
    } catch (error) { await manager.disconnectAll(); throw error; }
  };
}

/** All local and remote SDK tools expose the same optional authorization gates. */
interface AgentTool extends CliToolGate {
  description: string;
  inputSchema: any;
  toModelOutput?: any;
  requiresApproval: (input: any) => boolean;
  beforeApproval: (input: any) => Promise<string | undefined>;
  execute: (input: any, options: { abortSignal?: AbortSignal; toolCallId?: string; referenceDiscovery?: boolean; skillInvocation?: 'user'; skillFork?: ToolContext['skillFork'] }) => Promise<any>;
}

/** Adapt local tools to the current AI SDK contract and pass cancellation to executors. */
export async function toAgentToolSet(
  context: ToolContext,
  mcpManager?: McpClientManager,
  skills: LoadedSkill[] = [],
  planStorage?: PlanStorage,
) {
  const localToolSet = getTools(context, skills, planStorage);
  const permissionPolicy = new PermissionPolicy(context.cwd, undefined, {
    grants: defaultSessionPermissionGrants,
    mode: context.getPermissionMode ?? context.permissionMode, autoPolicies: context.getAutoPolicies ?? context.autoPolicies,
    verifyWorkspaceTrust: context.verifyWorkspaceTrust,
    settings: context.commandPermissionSettings,
    sources: context.permissionSources,
    additionalDirectories: context.commandAdditionalDirectories,
    sessionId: () => context.getSessionId?.() ?? context.sessionId,
  });
  // Host filesystem evidence for every permission path resolution
  // below (docs/specs/permissions-and-approval.md): one view of the
  // filesystem decides alias, boundary and restriction checks.
  const pathFs = context.permissionPathEvidence ?? defaultPermissionPathFs;
  const securityFor = (cwd: string, roots: readonly string[] = []) =>
    new SecurityEngine(cwd, roots, undefined, pathFs);
  type PathRestriction = AdditionalPermissionRestriction;
  const restrictionDeny = (notice: PermissionNotice, reason: string): PathRestriction =>
    ({ action: 'deny', kind: 'restriction', notice, reason });
  const restrictionAsk = (notice: PermissionNotice, reason: string): PathRestriction =>
    ({ action: 'ask', kind: 'restriction', notice, reason });
  const unprovenAsk = (notice: PermissionNotice, reason: string): PathRestriction =>
    ({ action: 'ask', kind: 'unproven', notice, reason });
  /** Classify a thrown path-validation error: hard restrictions
   * deny, anything that merely could not be proven asks. */
  const restrictionForError = (error: unknown): PathRestriction => {
    const message = error instanceof Error ? error.message : String(error);
    if (/credential-like|protected environment file/i.test(message)) {
      return restrictionDeny('credential-denied', message);
    }
    if (/outside workspace|outside allowed/i.test(message)) {
      return restrictionDeny('outside-workspace-denied', message);
    }
    if (/protected/i.test(message)) {
      return restrictionDeny('protected-denied', message);
    }
    // Ambiguous alias spellings and dangling symlinks are a real
    // restriction, not a validation anomaly: the spelling can name a
    // different file than the one that was checked.
    if (/unsafe filesystem path|dangling symlink/i.test(message)) {
      return restrictionDeny('restriction-denied', message);
    }
    return unprovenAsk('validation-failed',
      `Path validation could not be completed: ${message}`);
  };
  const noticeForDecision = (
    decision: { action: string; source?: string; reason?: string },
  ): PermissionNotice => {
    if (decision.source === 'plan') return 'planning-denied';
    if (decision.source === 'deny-rule' || decision.source === 'rule') {
      return decision.action === 'deny' ? 'rule-denied' : 'rule-ask';
    }
    const reason = decision.reason ?? '';
    if (/matched (?:deny|ask) rule|deny rule|ask rule/i.test(reason)) {
      return decision.action === 'deny' ? 'rule-denied' : 'rule-ask';
    }
    if (/credential|\.env\b/i.test(reason)) return 'credential-denied';
    if (/protected/i.test(reason)) return 'protected-denied';
    if (/outside/i.test(reason)) return 'outside-workspace-denied';
    return decision.action === 'deny'
      ? 'restriction-denied' : 'restriction-ask';
  };
  const auditDeny = (reason: string | undefined): PathRestriction =>
    restrictionDeny(
      /protected environment file/i.test(reason ?? '')
        ? 'credential-denied'
        : /protected path/i.test(reason ?? '')
          ? 'protected-denied' : 'restriction-denied',
      reason ?? 'Command denied by the shell audit.');
  const executionContext = async () => {
    const sessionId = context.getSessionId?.() ?? context.sessionId;
    const session = planStorage ? await planStorage.load(sessionId, context.cwd) : undefined;
    if (!session?.worktree) return { ...context, sessionId };
    const target = await securityFor(context.cwd).resolveWorkspacePath(session.worktree.path);
    const managedRoot = path.join(await securityFor(context.cwd).resolveWorkspacePath('.ocean'), 'worktrees') + path.sep;
    if (!target.startsWith(managedRoot)) throw new Error('Unsafe persisted worktree binding');
    const listing = await new GitTool(context.cwd).execute({ action: 'worktree_list' });
    if (!listing.success || !listing.data.some((item: any) => item.worktree === target && item.branch === session.worktree!.branch)) throw new Error('Persisted worktree is missing or its branch changed');
    return { ...context, sessionId, cwd: target };
  };

  const readFileTools = new Set(['file_read', 'NotebookRead']);
  const fileTools = new Set([...readFileTools, 'file_write', 'file_edit', 'file_patch', 'NotebookEdit']);
  const searchTools = new Set(['grep', 'glob']);
  const pathPermissionTools = new Set([...fileTools, ...searchTools]);
  const currentSessionId = () => context.getSessionId?.() ?? context.sessionId;
  const worktreeLifecycleDenied = async (name: string, input: unknown) => {
    try {
      if (name === 'EnterWorktree') {
        const params = worktreeCreationParams(input, currentSessionId());
        // Retiring an executor must not silently remove an existing Deny.
        // The old identity is restriction-only, never an execution or Allow path.
        return permissionPolicy.evaluate('local_git', { action: 'worktree_enter', name: params.name }) === 'deny' ||
          permissionPolicy.evaluate('local_git', { ...params }) === 'deny' ||
          structuredGitRestriction(params, permissionPolicy) === 'deny';
      }
      if (name === 'ExitWorktree') {
        if (permissionPolicy.evaluate('local_git', { action: 'worktree_leave' }) === 'deny') return true;
        if ((input as { action?: string } | undefined)?.action !== 'remove') return false;
        const binding = (await planStorage?.load(currentSessionId(), context.cwd))?.worktree;
        if (!binding) return false; // Executor reports no active session.
        const params = worktreeRemovalParams(binding, await realpath(context.cwd));
        if (!params) return false; // Executor reports ownership failure.
        const branch = binding.branch.slice('refs/heads/'.length);
        return permissionPolicy.evaluate('local_git', { ...params }) === 'deny' ||
          structuredGitRestriction(params, permissionPolicy) === 'deny' ||
          permissionPolicy.evaluate('local_git', { action: 'branch' }) === 'deny' ||
          permissionPolicy.evaluateDecision('bash', { command: 'git branch -d -- ' + branch }).action === 'deny';
      }
      return false;
    } catch { return true; }
  };
  const scratchpadDir = () => ensureScratchpadDir(context.cwd, context.userId, currentSessionId());
  const scratchpadResource = (name: string, lexical: string, resolved: string) =>
    scratchpadResourceForPath(context.cwd, context.userId, currentSessionId(), lexical, resolved, !readFileTools.has(name));
  const internalResource = (name: string, lexical: string, resolved: string) =>
    scratchpadResource(name, lexical, resolved) ?? (name === 'file_read'
      ? planStorage?.toolResultResource?.(currentSessionId(), context.cwd, lexical, resolved) ??
        planStorage?.sessionMemoryResource?.(currentSessionId(), context.cwd, lexical, resolved) ??
        bundledSkillResourceForPath(skills, { workspace: context.cwd, userId: context.userId, sessionId: currentSessionId() },
          lexical, resolved, skillName => permissionPolicy.evaluate('activate_skill', { skill_name: skillName }) === 'allow') : undefined);
  const checkFilePermission = async (name: string, input: any, cwd: string, allowInternalResource = true) => {
    if (typeof input?.path !== 'string' || !input.path.trim()) {
      throw new Error('A filesystem path is required.');
    }
    const workspace = await pathFs.realpath(cwd);
    const lexical = path.resolve(workspace, input.path);
    const additionalWorkingDirectories = permissionPolicy.getAdditionalWorkingDirectories();
    const security = securityFor(workspace, [...additionalWorkingDirectories.keys()]);
    const resolved = await security.resolvePathForPermissionCheck(input.path);
    const readable = readFileTools.has(name) || ['file_edit', 'file_patch', 'NotebookEdit'].includes(name);
    if (readable) {
      security.assertReadablePath(lexical);
      security.assertReadablePath(resolved);
    }
    let outsideWorkingDirectory = false;
    let workingResolved: string | undefined;
    try { workingResolved = await security.resolveWorkspacePath(input.path); }
    catch { outsideWorkingDirectory = true; }
    if (workingResolved !== undefined && workingResolved !== resolved) throw new Error('Filesystem path changed during permission evaluation.');
    // A case-only spelling of the same file is judged by its
    // canonical path (docs/specs/permissions-and-approval.md); a
    // symlink crossing the working-root boundary never inherits a grant.
    const alias = await classifyPathAlias(lexical, resolved, pathFs);
    const caseOnly = alias === 'case-only';
    if (outsideWorkingDirectory && lexical !== resolved && !caseOnly) throw new Error('Path resolves outside workspace; use the canonical target.');
    // Ocean's edit tools return a full-content preview. An external Edit
    // rule must not expose content restricted by a separate Read rule.
    if (outsideWorkingDirectory && ['file_edit', 'file_patch', 'NotebookEdit'].includes(name) &&
        [lexical, resolved].some(candidate => permissionPolicy.internalPathRestriction(candidate, false))) {
      throw new Error('External edit requires Read permission for its content preview.');
    }
    const explicitReadAllowed = readFileTools.has(name) && [lexical, resolved].every(candidate => permissionPolicy.allowsExternalRead(candidate, workspace));
    const explicitEditAllowed = !readFileTools.has(name) && outsideWorkingDirectory && [lexical, resolved].every(candidate => permissionPolicy.allowsExternalEdit(name, candidate, workspace));
    const check = readFileTools.has(name) ? checkReadPermissionForTool : checkWritePermissionForTool;
    const original = permissionPolicy.evaluateDecision(name, input);
    const resource = allowInternalResource && !original.managedRulesOnly &&
      original.action !== 'deny' && !(original.action === 'ask' && original.source !== 'default')
      ? internalResource(name, lexical, resolved) : undefined;
    // A credential target reached through an alias hard-denies like
    // a credential read, instead of downgrading to a classifier
    // ask (docs/specs/permissions-and-approval.md). Naming the
    // credential file directly keeps its existing tier behavior;
    // host internal resources keep their carve-out.
    if (!readable && !resource && alias !== 'identical' && !caseOnly) {
      security.assertReadablePath(resolved);
    }
    const permissionContext = {
      // Symlink/unverified alias evidence downgrades an otherwise
      // ordinary in-workspace target to an unproven ask in the
      // check itself, so every consumer sees the same decision
      // (docs/specs/permissions-and-approval.md).
      aliasNotice: alias === 'symlink' ? 'symlink-alias' as const
        : alias === 'other' || alias === 'unproven'
          ? 'validation-failed' as const : undefined,
      internalResources: resource ? [resource] : undefined,
      workspace, additionalWorkingDirectories, mode: permissionPolicy.getSelectedMode(), planning: permissionPolicy.isPlanning(), autoPolicies: permissionPolicy.getAutoPolicies(), pathsToCheck: caseOnly ? [resolved, resolved] : [lexical, resolved], outsideWorkingDirectory, explicitReadAllowed, explicitEditAllowed,
      evaluate: (candidate: string) => {
        const decision = permissionPolicy.evaluateDecision(name, { ...input, path: candidate });
        // Preserve exact session grants only for the identical or
        // proven case-only target and never override an explicit
        // rule on an absolute path.
        if ((lexical === resolved || caseOnly) && original.action === 'allow' && original.source === 'session' &&
            decision.action === 'ask' && decision.source === 'default') return original;
        return decision;
      },
    };
    let result = check(permissionContext);
    // Reference getDirectoryForPath: a directory suggests itself, not its
    // parent. Only inspect metadata after a default ask has produced a
    // suggestion, and never grant anything based on that metadata.
    if (result.behavior === 'ask' && result.suggestions?.length && outsideWorkingDirectory &&
        (lexical === resolved || caseOnly) && await pathFs.lstat(resolved).then(info => info.isDirectory()).catch(() => false)) {
      result = check({ ...permissionContext, targetIsDirectory: true });
    }
    if (caseOnly && result.behavior !== 'deny') {
      // Canonical judging must not launder a restriction written
      // against the spelling the model actually used.
      const lexicalRestriction = permissionPolicy.internalPathRestriction(
        lexical, !readFileTools.has(name));
      const lexicalDecision = permissionPolicy.evaluateDecision(
        name, { ...input, path: lexical });
      const restricted = lexicalRestriction
        ?? (lexicalDecision.action === 'deny'
          || (lexicalDecision.action === 'ask'
            && lexicalDecision.source !== 'default')
          ? lexicalDecision : undefined);
      if (restricted?.action === 'deny') {
        result = { behavior: 'deny', reason: restricted.reason,
          notice: noticeForDecision(restricted) };
      } else if (restricted?.action === 'ask'
        && (result.behavior === 'allow' || result.defaultAsk)) {
        result = { behavior: 'ask', reason: restricted.reason,
          notice: noticeForDecision(restricted) };
      }
    }
    return { result, resolved, outsideWorkingDirectory, alias };
  };
  // GrepTool/GlobTool in the reference delegate their getPath() to the same
  // Read decision as FileReadTool. Tool-specific restrictions remain in
  // the outer gate; search candidates must still pass live Read policy.
  const checkToolPathPermission = (name: string, input: any, cwd: string) =>
    searchTools.has(name)
      ? checkFilePermission('file_read', { path: input?.path === undefined || input.path === '.' ? cwd : input.path }, cwd, false)
      : checkFilePermission(name, input, cwd);
  const planRestriction = async (input: any) => {
    if (!planStorage?.permissionPath) return undefined;
    const sessionId = context.getSessionId?.() ?? context.sessionId;
    const target = planStorage.permissionPath(sessionId);
    const candidates = new Set([target]);
    try { candidates.add(await realpath(target)); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      try { candidates.add(path.join(await realpath(path.dirname(target)), path.basename(target))); }
      catch (parentError) { if ((parentError as NodeJS.ErrnoException).code !== 'ENOENT') throw parentError; }
    }
    const decisions = [...candidates].map(candidate => permissionPolicy.internalPathRestriction(candidate, input?.action !== 'list'));
    return decisions.find(decision => decision?.action === 'deny') ?? decisions.find(decision => decision?.action === 'ask');
  };
  const verifyScopedBashRead = async (input: Record<string, unknown>, cwd: string): Promise<{
    decision: 'deny' | 'ask' | 'allow'; directory?: string; managed?: ManagedDirectorySearch;
    restriction?: PathRestriction;
  } | undefined> => {
    const candidate = scopedBashRead(input);
    if (!candidate) return;
    const security = securityFor(cwd, [...permissionPolicy.getAdditionalWorkingDirectories().keys()]);
    let effective: string;
    try {
      effective = await security.resolveWorkspacePath(String(input.cwd || '.'));
    } catch (error) {
      const restriction = restrictionForError(error);
      return { decision: restriction.action, restriction };
    }
    // Restriction asks outrank unproven asks; a hard deny returns at once.
    let askRestriction: PathRestriction | undefined;
    let cdVerified = false;
    const noteAsk = (restriction: PathRestriction) => {
      if (!askRestriction || (askRestriction.kind === 'unproven'
        && restriction.kind === 'restriction')) askRestriction = restriction;
    };
    // Do not bypass an enabled OS sandbox with a host-managed traversal.
    const managed = candidate.managed && !permissionPolicy.getSandboxPolicy(effective).enabled ? candidate.managed : undefined;
    if (candidate.managed && !managed) {
      noteAsk(unprovenAsk('unproven-read-only',
        'Directory traversal cannot be proven read-only under the sandbox.'));
    }
    const audit = security.auditCommand(String(input.command));
    if (!audit.allowed) {
      const restriction = auditDeny(audit.reason);
      return { decision: 'deny', restriction };
    }
    for (const [i, read] of candidate.reads.entries()) {
      const segment = candidate.segments[i];
      const segmentAudit = security.auditCommand(segment.text);
      if (!segmentAudit.allowed) {
        const restriction = auditDeny(segmentAudit.reason);
        return { decision: 'deny', restriction };
      }
      for (const redirect of segment.redirects ?? []) {
        if (redirect.op === '>&') continue; // exact 2>&1, proved by both parsers
        // /dev/null is the sole special target. Do not grant its parent or
        // arbitrary device paths; verify it is the real character device.
        // Any other redirect target is judged like a path operand:
        // hard restrictions deny, the rest merely withholds the
        // deterministic allow instead of hard-denying.
        if (redirect.target !== '/dev/null') {
          const lexical = path.resolve(effective, redirect.target);
          try {
            const resolved = await security.resolvePathForPermissionCheck(lexical);
            if (redirect.op === '<') {
              security.assertReadablePath(lexical);
              security.assertReadablePath(resolved);
              await security.resolveWorkspacePath(lexical);
            }
            for (const target of new Set([lexical, resolved])) {
              const rule = permissionPolicy.internalPathRestriction(
                target, redirect.op !== '<');
              if (rule?.action === 'deny') {
                const restriction = restrictionDeny(
                  noticeForDecision(rule), rule.reason);
                return { decision: 'deny', restriction };
              }
              if (rule?.action === 'ask') {
                noteAsk(restrictionAsk(noticeForDecision(rule), rule.reason));
              }
            }
          } catch (error) {
            const restriction = restrictionForError(error);
            if (restriction.action === 'deny') {
              return { decision: 'deny', restriction };
            }
            noteAsk(restriction);
          }
          noteAsk(unprovenAsk('unproven-read-only',
            'A redirect target cannot be proven read-only.'));
          continue;
        }
        if (await realpath('/dev/null') !== '/dev/null'
            || !(await lstat('/dev/null')).isCharacterDevice()) {
          const restriction = unprovenAsk('validation-failed',
            'The null device could not be verified.');
          return { decision: 'ask', restriction };
        }
        const restriction = permissionPolicy.internalPathRestriction('/dev/null', redirect.op !== '<');
        if (restriction?.action === 'deny') {
          const deny = restrictionDeny(
            noticeForDecision(restriction), restriction.reason);
          return { decision: 'deny', restriction: deny };
        }
        if (restriction?.action === 'ask') {
          noteAsk(restrictionAsk(
            noticeForDecision(restriction), restriction.reason));
        }
      }
      if (read.requiresTraversal) {
        noteAsk(unprovenAsk('unproven-read-only',
          'Recursive traversal cannot be proven read-only.'));
      }
      for (const operand of read.paths) {
        const lexical = path.resolve(effective, operand);
        let resolved: string;
        try {
          resolved = await security.resolveReadablePath(lexical);
          security.assertReadablePath(lexical);
        } catch (error) {
          const restriction = restrictionForError(error);
          if (restriction.action === 'deny') {
            return { decision: 'deny', restriction };
          }
          noteAsk(restriction);
          continue;
        }
        for (const target of new Set([lexical, resolved])) {
          const rule = permissionPolicy.internalPathRestriction(target, false);
          const decision = permissionPolicy.evaluateDecision('file_read', {path: target});
          const denied = rule?.action === 'deny' ? rule
            : decision.action === 'deny' ? decision : undefined;
          if (denied) {
            const restriction = restrictionDeny(
              noticeForDecision(denied), denied.reason);
            return { decision: 'deny', restriction };
          }
          const asked = rule?.action === 'ask' ? rule
            : decision.action === 'ask' ? decision : undefined;
          if (asked) {
            // An explicit ask rule is a real restriction; a plain
            // default ask only means read-only was not proven.
            noteAsk(asked.source === 'default'
              ? unprovenAsk('unproven-read-only', asked.reason)
              : restrictionAsk(noticeForDecision(asked), asked.reason));
          }
        }
        const info = await pathFs.lstat(resolved).catch(() => undefined);
        // A case-only spelling of the same directory continues by
        // its canonical path; a symlink alias withholds the
        // deterministic allow and says so, without hard-denying a
        // target that already passed boundary and restriction
        // checks (docs/specs/permissions-and-approval.md). The
        // verified canonical directory is later passed directly to
        // the executor, avoiding CDPATH and shell lookup.
        const alias = await classifyPathAlias(lexical, resolved, pathFs);
        if (alias === 'symlink') {
          noteAsk(unprovenAsk('symlink-alias',
            'The path goes through a symbolic link, so it needs confirmation.'));
        } else if (alias === 'other' || alias === 'unproven') {
          noteAsk(unprovenAsk('validation-failed',
            'The path identity could not be verified.'));
        }
        if (segment.words[0] === 'cd') {
          if (!info?.isDirectory()) {
            noteAsk(unprovenAsk('validation-failed',
              'The target directory could not be verified.'));
          } else {
            effective = resolved;
            cdVerified = true;
          }
        } else if (managed && i===0) {
          if (!info?.isDirectory()) {
            noteAsk(unprovenAsk('validation-failed',
              'The search root directory could not be verified.'));
          }
        } else if (read.filesOnly && !info?.isFile()) {
          noteAsk(unprovenAsk('unproven-read-only',
            'A read operand is not a verified regular file.'));
        }
      }
    }
    return askRestriction
      ? { decision: 'ask', restriction: askRestriction,
          ...(candidate.cd && cdVerified && { directory: effective }),
          ...(managed && { managed }) }
      : { decision: 'allow', ...(candidate.cd && { directory: effective }), ...(managed && {managed}) };
  };
  // Every newly auto-approved literal read path shares the existing
  // resolved workspace and credential boundaries of the native read tools.
  const bashPathRestriction = async (input: any, cwd: string): Promise<PathRestriction | undefined> => {
    const scoped = await verifyScopedBashRead(input, cwd);
    if (scoped) return scoped.decision === 'allow' ? undefined : scoped.restriction;
    const roots = [...permissionPolicy.getAdditionalWorkingDirectories().keys()];
    let workDir: string;
    try {
      workDir = await securityFor(cwd, roots).resolveWorkspacePath(input.cwd || '.');
    } catch (error) {
      return restrictionForError(error);
    }
    const security = securityFor(workDir, roots);
    const audit = security.auditCommand(input.command);
    if (!audit.allowed) return auditDeny(audit.reason);
    // Restriction asks outrank unproven asks; hard denies return at once.
    let askRestriction: PathRestriction | undefined;
    const noteAsk = (restriction: PathRestriction) => {
      if (!askRestriction || (askRestriction.kind === 'unproven'
        && restriction.kind === 'restriction')) askRestriction = restriction;
    };
    const reference = analyzeReferenceBash(input.command);
    let compoundAsk = false;
    if (reference.kind === 'simple') {
      let compoundDeny: PathRestriction | undefined;
      const restricted=await checkBashCompoundPathRestrictions(reference.commands,workDir,{
        check:async(effective,access)=>{
          if(/[*?\[\]{}$]/.test(access.path)||access.path.startsWith('~')){
            noteAsk(unprovenAsk('unproven-read-only',
              'A wildcard or dynamic path cannot be proven read-only.'));
            return 'ask';
          }
          const lexical=path.resolve(effective,access.path);
          const scopedSecurity=securityFor(effective,roots);
          let resolved: string;
          try {
            resolved=await scopedSecurity.resolvePathForPermissionCheck(access.path==='.'?effective:access.path);
          } catch (error) {
            const restriction = restrictionForError(error);
            if (restriction.action === 'deny') compoundDeny = restriction;
            else noteAsk(restriction);
            return restriction.action;
          }
          let review=false;
          for(const target of new Set([lexical,resolved])){
            try {
              if(access.operation==='read')security.assertReadablePath(target);
            } catch (error) {
              compoundDeny = restrictionForError(error);
              return 'deny';
            }
            const restriction=permissionPolicy.internalPathRestriction(target,access.operation!=='read');
            if(restriction?.action==='deny'){
              compoundDeny = restrictionDeny(
                noticeForDecision(restriction), restriction.reason);
              return 'deny';
            }
            if(restriction?.action==='ask'){
              noteAsk(restrictionAsk(
                noticeForDecision(restriction), restriction.reason));
              review=true;
            }
          }
          return review?'ask':undefined;
        },
        isDirectory:async(effective,operand)=>{
          try {
            const resolved=await securityFor(effective,roots).resolvePathForPermissionCheck(operand);
            return await pathFs.lstat(resolved)
              .then(info=>info.isDirectory())
              .catch(error=>{
                if((error as NodeJS.ErrnoException).code==='ENOENT')return false;
                throw error;
              });
          } catch (error) {
            noteAsk(restrictionForError(error));
            return false;
          }
        },
        resolveDirectory:async(effective,operand)=>{
          const lexical=path.resolve(effective,operand);
          // Keep the outer workspace as authority. Never grant a directory
          // merely because it is the cwd of a later command. A case-only
          // spelling of the same directory continues by its canonical
          // path; a symlink alias withholds deterministic approval and
          // says so; a target outside the workspace hard-denies
          // (docs/specs/permissions-and-approval.md).
          let candidate: string;
          try {
            candidate=await security.resolvePathForPermissionCheck(lexical);
          } catch (error) {
            const restriction = restrictionForError(error);
            if (restriction.action === 'deny') compoundDeny = restriction;
            else noteAsk(restriction);
            return undefined;
          }
          const alias = await classifyPathAlias(lexical, candidate, pathFs);
          if (alias === 'symlink') {
            noteAsk(unprovenAsk('symlink-alias',
              'The path goes through a symbolic link, so it needs confirmation.'));
          } else if (alias === 'other' || alias === 'unproven') {
            noteAsk(unprovenAsk('validation-failed',
              'The path identity could not be verified.'));
          }
          const info=await pathFs.lstat(candidate).catch(()=>undefined);
          if(!info?.isDirectory()){
            noteAsk(unprovenAsk('validation-failed',
              'The target directory could not be verified.'));
            return undefined;
          }
          try {
            return await securityFor(cwd,roots).resolveWorkspacePath(candidate);
          } catch (error) {
            compoundDeny = restrictionForError(error);
            return undefined;
          }
        },
      });
      if(compoundDeny)return compoundDeny;
      if(restricted==='deny'){
        return restrictionDeny('restriction-denied',
          'The command path was denied by permission checks.');
      }
      if(restricted==='ask') compoundAsk = true;
    }
    for (const segment of inspectBashCommand(input).parsed) {
      const segmentAudit = security.auditCommand(segment.text);
      if (!segmentAudit.allowed) return auditDeny(segmentAudit.reason);
      const searchCommand = ['find','grep','rg','fd','fdfind','tree'].includes(segment.words[0]);
      const read = literalBashReadOnly(segment) ?? (searchCommand ? literalBashReadOnly(segment,true) : undefined);
      if (!read) {
        const createPaths = referenceBashCreatePaths({mode:permissionPolicy.getSelectedMode(),autoPolicies:permissionPolicy.getAutoPolicies()},segment.words);
        if (createPaths) {
          for (const target of createPaths) {
            let checked;
            try {
              checked = await checkFilePermission('file_write',{path:target},workDir,false);
            } catch (error) {
              const restriction = restrictionForError(error);
              if (restriction.action === 'deny') return restriction;
              noteAsk(restriction);
              continue;
            }
            const {result, resolved} = checked;
            // Creating a root `.ocean` directory is the launch.json
            // parent step, and writing the exempt launch file is a
            // plain default ask: neither is a path restriction, so
            // Auto classifies and bypass passes like an ordinary
            // shell write (docs/specs/permissions-and-approval.md).
            if (segment.words[0] === 'mkdir'
              && !isProtectedDirectoryCreation(resolved,
                [workDir, ...roots])) continue;
            if (result.behavior === 'deny') {
              return restrictionDeny(
                result.notice
                  ?? noticeForDecision({ action: 'deny', reason: result.reason }),
                result.reason);
            }
            if (result.unproven) {
              noteAsk(unprovenAsk(result.notice!, result.reason));
            } else if (result.behavior !== 'allow' && !result.defaultAsk) {
              noteAsk(restrictionAsk(
                result.notice
                  ?? noticeForDecision({ action: 'ask', reason: result.reason }),
                result.reason));
            }
          }
        }
        if (['cat','head','tail','wc','ls','grep','rg','find','fd','fdfind','tree'].includes(segment.words[0])) {
          noteAsk(unprovenAsk('unproven-read-only',
            'The command form cannot be proven read-only.'));
        }
        continue;
      }
      if (read.requiresTraversal) {
        noteAsk(unprovenAsk('unproven-read-only',
          'Recursive traversal cannot be proven read-only.'));
      }
      if (read.git && await isCurrentDirectoryBareGitRepo(workDir)) {
        noteAsk(unprovenAsk('unproven-read-only',
          'Git reads in a bare repository need confirmation.'));
      }
      for (const operand of read.paths) {
        const lexical = path.resolve(workDir, operand);
        let resolved: string;
        try {
          resolved = await security.resolveReadablePath(operand);
          security.assertReadablePath(lexical);
        } catch (error) {
          const restriction = restrictionForError(error);
          if (restriction.action === 'deny') return restriction;
          noteAsk(restriction);
          continue;
        }
        for (const target of new Set([lexical, resolved])) {
          const decision = permissionPolicy.evaluateDecision('file_read', {path: target});
          if (decision.action === 'deny') {
            return restrictionDeny(noticeForDecision(decision), decision.reason);
          }
          if (decision.action === 'ask') {
            noteAsk(decision.source === 'default'
              ? unprovenAsk('unproven-read-only', decision.reason)
              : restrictionAsk(noticeForDecision(decision), decision.reason));
          }
        }
        const alias = await classifyPathAlias(lexical, resolved, pathFs);
        if (alias === 'symlink') {
          noteAsk(unprovenAsk('symlink-alias',
            'The path goes through a symbolic link, so it needs confirmation.'));
        } else if (alias === 'other' || alias === 'unproven') {
          noteAsk(unprovenAsk('validation-failed',
            'The path identity could not be verified.'));
        }
        if (read.filesOnly && !await pathFs.lstat(resolved).then(info => info.isFile()).catch(() => false)) {
          noteAsk(unprovenAsk('unproven-read-only',
            'A read operand is not a verified regular file.'));
        }
      }
    }
    if (compoundAsk && !askRestriction) {
      // The compound pass asks for any leading cd by construction;
      // without a captured restriction that is merely unproven.
      noteAsk(unprovenAsk('unproven-read-only',
        'The compound command cannot be proven read-only.'));
    }
    return askRestriction;
  };
  const taskPlan = localToolSet.task_plan;
  const inPlan = async () => permissionPolicy.isPlanning() || await taskPlan.isPlanMode();
  // Normalize only the active execution root, not arbitrary directories or
  // model-supplied claims. Keep original input for exact grants and rules.
  const verifiedDefaultBashCwd = async (input: any, cwd: string): Promise<boolean> => {
    if (!input?.cwd || input.cwd === '.') return true;
    if (typeof input.cwd !== 'string' || !path.isAbsolute(input.cwd)) return false;
    const security = securityFor(cwd, [...permissionPolicy.getAdditionalWorkingDirectories().keys()]);
    const resolved = await security.resolveWorkspacePath(input.cwd);
    return resolved === await security.resolveWorkspacePath('.');
  };
  /** Reference engine consumes live host evidence. Its Allow cannot enlarge
   * native authority before independent joint acceptance. */
  const evaluateReferenceBash = async (input: Record<string, unknown>, cwd: string, signal?: AbortSignal) => {
    if (typeof input.command !== 'string' || !input.command.trim()) return {behavior:'deny' as const,message:'Bash host validation failed'};
    const version = permissionPolicy.getPolicyVersion();
    const additionalWorkingDirectories = permissionPolicy.getAdditionalWorkingDirectories();
    const security = securityFor(cwd,[...additionalWorkingDirectories.keys()]);
    if(input.cwd!==undefined&&typeof input.cwd!=='string')return {behavior:'deny' as const,message:'Bash host validation failed'};
    const workDir = await security.resolveWorkspacePath(input.cwd || '.');
    if (!security.auditCommand(input.command).allowed) return {behavior:'deny' as const,message:'Bash host validation failed'};
    const sandboxPolicy = permissionPolicy.getSandboxPolicy(workDir);
    const sandboxEnabled = shouldUseSandbox({command:input.command,dangerouslyDisableSandbox:input.dangerouslyDisableSandbox===true},sandboxPolicy);
    const bareGitRepository = await isCurrentDirectoryBareGitRepo(workDir);
    const controller = new AbortController();
    const abort = () => controller.abort(signal?.reason);
    if (signal?.aborted) abort();
    else signal?.addEventListener('abort',abort,{once:true});
    try {
      const getAppState = () => {
        if (permissionPolicy.getPolicyVersion() !== version || controller.signal.aborted)
          throw new Error('Bash permission context changed during evaluation.');
        const toolPermissionContext: ReferenceBashPermissionContext = {
          workspace:cwd, additionalWorkingDirectories, mode:permissionPolicy.getSelectedMode(), autoPolicies:permissionPolicy.getAutoPolicies(), planning:permissionPolicy.isPlanning(),
          readOnlyHost:{cwd:workDir,originalCwd:cwd,bareGitRepository,sandboxEnabled},
          getRules: action => permissionPolicy.getReferenceBashRules(action),
          shouldUseSandbox: candidate => shouldUseSandbox(candidate,sandboxPolicy),
          validatePath: async (operand,effective,operation) => {
            if (controller.signal.aborted || permissionPolicy.getPolicyVersion() !== version)
              throw new Error('Bash permission context changed during path validation.');
            if (!operand || /[\x00-\x1f\x7f*?\[\]{}$%]/.test(operand) || operand.startsWith('~') || operand.startsWith('=') ||
                operand.startsWith('\\\\') || operand.startsWith('//'))
              return {allowed:false,resolvedPath:operand,decisionReason:{type:'other',reason:'Unresolved shell path requires approval'}};
            const lexical=path.resolve(effective,operand);
            let resolved: string;
            try {
              resolved=await security.resolvePathForPermissionCheck(lexical);
            } catch (error) {
              const restriction = restrictionForError(error);
              return {allowed:false,resolvedPath:lexical,
                decisionReason:{type:restriction.action==='deny'?'rule':'other',
                  reason:restriction.reason ?? 'Path validation failed.'}};
            }
            const restrictions=[...new Set([lexical,resolved])].map(target=>permissionPolicy.internalPathRestriction(target,operation!=='read'));
            const denied=restrictions.find(d=>d?.action==='deny');
            if(denied)return {allowed:false,resolvedPath:resolved,decisionReason:{type:'rule',reason:denied.reason}};
            const asked=restrictions.find(d=>d?.action==='ask');
            if(asked)return {allowed:false,resolvedPath:resolved,decisionReason:{type:'other',reason:asked.reason}};
            // Creating a working root's `.ocean` directory (the
            // launch.json parent step) or naming it as a copy
            // destination directory is not a protected write
            // (docs/specs/permissions-and-approval.md): the command audit above has already
            // refused every form that lands anything but the exempt
            // launch file there, so path validation must not deny
            // the directory itself and break the three-tier
            // treatment. Explicit deny/ask rules above still win.
            if(operation!=='read'
              &&(lexical===resolved
                || await classifyPathAlias(lexical,resolved,pathFs)==='case-only')
              &&path.basename(resolved).toLowerCase()==='.ocean'
              &&!isProtectedDirectoryCreation(resolved,
                [cwd,...additionalWorkingDirectories.keys()]))
              return {allowed:true,resolvedPath:resolved};
            let result;
            try {
              ({result}=await checkFilePermission(operation==='read'?'file_read':'file_write',{path:lexical},cwd,false));
            } catch (error) {
              const restriction = restrictionForError(error);
              return {allowed:false,resolvedPath:resolved,
                decisionReason:{type:restriction.action==='deny'?'rule':'other',
                  reason:restriction.reason ?? 'Path validation failed.'}};
            }
            return {allowed:result.behavior==='allow'&&!result.requiresResolvedApproval,resolvedPath:resolved,
              decisionReason:result.behavior==='deny'?{type:'rule',reason:result.reason}:result.behavior==='ask'||result.requiresResolvedApproval?{type:'other',reason:result.reason}:undefined};
          },
        };
        return {toolPermissionContext};
      };
      const decision = await bashToolHasPermission({command:input.command,cwd:workDir},{
        getAppState,abortController:controller,options:{isNonInteractiveSession:false},
      });
      if(controller.signal.aborted||permissionPolicy.getPolicyVersion()!==version)return {behavior:'deny' as const,message:'Bash host validation failed'};
      return decision;
    } finally {signal?.removeEventListener('abort',abort);}
  };
  /** Mode authorization is granted by checkPermissionMode in the migrated
   * engine. This host check only certifies concrete, stateless operands.
   * Unknown flags, recursion, aliases, links and overwrite semantics stay
   * interactive rather than importing a reference Allow as a blanket grant. */
  const verifyReferenceModeMutation = async (input:Record<string,unknown>,cwd:string):Promise<boolean> => {
    if(permissionPolicy.getSelectedMode()!=='auto'||!permissionPolicy.getAutoPolicies().acceptEdits||permissionPolicy.isPlanning()||!await verifiedDefaultBashCwd(input,cwd))return false;
    const segments=inspectBashCommand(input).parsed;
    if(segments.length!==1||segments[0].redirects?.length||!agreesWithBashStructure(input.command,segments))return false;
    const reference=analyzeReferenceBash(input.command);
    if(reference.kind!=='simple'||reference.commands.length!==1)return false;
    const command=reference.commands[0].command;
    if(command.envVars.length||command.redirects.length||JSON.stringify(command.argv)!==JSON.stringify(segments[0].words))return false;
    const [name,...args]=command.argv;
    if(!['rm','rmdir','cp','mv','sed'].includes(name))return false;
    const root=await pathFs.realpath(cwd);
    const security=securityFor(root,[...permissionPolicy.getAdditionalWorkingDirectories().keys()]);
    if(!security.auditCommand(String(input.command)).allowed)return false;
    const operand=(value:string)=>!!value&&!value.startsWith('-')&&!path.isAbsolute(value)&&
      !/[\x00-\x1f\x7f\\:*?\[\]{}$~%]/.test(value)&&
      value.split('/').every(part=>part!==''&&part!=='.'&&part!=='..');
    const check=async(value:string,operation:'read'|'write',kind:'file'|'directory'|'missing'|'fileOrMissing'|'fileOrDirectory')=>{
      if(!operand(value))return undefined;
      const lexical=path.resolve(root,value);
      const resolved=await security.resolvePathForPermissionCheck(lexical);
      // A proven case-only spelling certifies like the canonical
      // one; any other alias withholds certification (it does not
      // hard-deny, the command falls back to ask/classifier).
      if(!lexical.startsWith(root+path.sep)
        || (resolved!==lexical
          && await classifyPathAlias(lexical,resolved,pathFs)!=='case-only'))return undefined;
      const restriction=[lexical,resolved].some(target=>
        permissionPolicy.internalPathRestriction(target,operation==='write'));
      if(restriction)return undefined;
      // File mutations may reveal file content through process output. Apply
      // the same credential restriction as native reads before granting.
      security.assertReadablePath(lexical);
      const {result,outsideWorkingDirectory}=await checkFilePermission(operation==='read'?'file_read':'file_write',{path:lexical},root,false);
      if(outsideWorkingDirectory||result.behavior!=='allow'||result.requiresResolvedApproval)return undefined;
      let info:Awaited<ReturnType<typeof pathFs.lstat>>|undefined;
      try{info=await pathFs.lstat(lexical);}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
      if(info?.isSymbolicLink())return undefined;
      if(info?.isFile()&&info.nlink!==1)return undefined;
      if(kind==='file'&&!info?.isFile()||kind==='directory'&&!info?.isDirectory()||
        kind==='missing'&&info||kind==='fileOrMissing'&&info&&!info.isFile()||
        kind==='fileOrDirectory'&&!info?.isFile()&&!info?.isDirectory())return undefined;
      return {lexical,info};
    };
    if(name==='rm'||name==='rmdir'){
      if(!args.length||args.length>32||!args.every(operand))return false;
      for(const arg of args)if(!await check(arg,'write',name==='rm'?'file':'directory'))return false;
      return true;
    }
    if(name==='sed'){
      // GNU long option has no optional backup operand ambiguity. BSD
      // -i suffix forms and multi-expression/backup edits remain review-only.
      if(args.length!==3||args[0]!=='--in-place')return false;
      const edit=analyzeSed(command.argv);
      return edit?.kind==='edit'&&edit.paths.length===1&&!!await check(edit.paths[0],'write','file');
    }
    // A single regular source and a new destination only. For a directory
    // target certify the implicit basename path, not just the directory.
    if(args.length!==2||!args.every(operand))return false;
    const [source,destination]=args;
    const src=await check(source,name==='cp'?'read':'write','file');
    if(!src)return false;
    if(name==='mv'&&!await check(source,'read','file'))return false;
    const dst=await check(destination,'write','fileOrMissing');
    if(dst)return !dst.info&&dst.lexical!==src.lexical;
    const dir=await check(destination,'write','directory');
    if(!dir)return false;
    const target=await check(path.join(destination,path.basename(source)),'write','missing');
    return !!target&&target.lexical!==src.lexical;
  };
  /** Reference-only Allow may authorize finite reads after every actual
   * operand has passed native Read policy and regular-file checks. No raw
   * recursive process, indirect file list, config lookup, shell state change,
   * or unverified executable/flag is covered by this certification. */
  const verifyReferenceFiniteRead = async (input:Record<string,unknown>,cwd:string):Promise<boolean>=>{
    if(!await verifiedDefaultBashCwd(input,cwd))return false;
    const segments=inspectBashCommand(input).parsed;
    if(!segments.length||segments.some(s=>s.redirects?.length||s.operator&&s.operator!=='&&'&&s.operator!=='|')||
      !agreesWithBashStructure(input.command,segments))return false;
    const reference=analyzeReferenceBash(input.command);
    if(reference.kind!=='simple'||reference.commands.length!==segments.length)return false;
    let hasNew=false;
    for(const [i,segment] of segments.entries()){
      const command=reference.commands[i].command;
      if(command.envVars.length||command.redirects.length||JSON.stringify(command.argv)!==JSON.stringify(segment.words))return false;
      const finite=referenceFiniteReadOperands(command.argv);
      if(finite)hasNew=true;
      else if(!literalBashReadOnly(segment,true,i>0&&segments[i-1].operator==='|'))return false;
    }
    if(!hasNew)return false;
    const root=await pathFs.realpath(cwd);
    const security=securityFor(root,[...permissionPolicy.getAdditionalWorkingDirectories().keys()]);
    for(const [i,segment] of segments.entries()){
      if(!security.auditCommand(segment.text).allowed)return false;
      const read=referenceFiniteReadOperands(segment.words)??literalBashReadOnly(segment,true,i>0&&segments[i-1].operator==='|');
      if(!read||('git' in read&&read.git)||('requiresTraversal' in read&&read.requiresTraversal)||segment.words[0]==='cd')return false;
      for(const operand of read.paths){
        const lexical=path.resolve(root,operand);
        const resolved=await security.resolveReadablePath(operand);
        if((lexical!==resolved
            && await classifyPathAlias(lexical,resolved,pathFs)!=='case-only')
          || [lexical,resolved].some(target=>
            permissionPolicy.internalPathRestriction(target,false)))return false;
        const {result,outsideWorkingDirectory}=await checkFilePermission('file_read',{path:lexical},root,false);
        if(outsideWorkingDirectory||result.behavior!=='allow'||result.requiresResolvedApproval)return false;
        const info=await pathFs.lstat(resolved);
        if(read.filesOnly&&(!info.isFile()||info.nlink!==1))return false;
      }
    }
    return true;
  };
  const evaluateBash = async (input: Record<string, unknown>, signal?: AbortSignal) => {
    try {
      const execution = await executionContext();
      const version=permissionPolicy.getPolicyVersion();
      const evidence=bashHostAuthorizationEvidence(input,permissionPolicy,await verifiedDefaultBashCwd(input,execution.cwd),(await verifyScopedBashRead(input,execution.cwd))?.decision==='allow',await verifyReferenceModeMutation(input,execution.cwd),await verifyReferenceFiniteRead(input,execution.cwd));
      if(evidence.restriction==='deny')return 'deny' as const;
      const reference=await evaluateReferenceBash(input,execution.cwd,signal);
      if(permissionPolicy.getPolicyVersion()!==version||signal?.aborted)return 'deny' as const;
      return resolveHostedBashPermission(reference,evidence);
    } catch (error) {
      // A validation failure that is not a hard restriction asks
      // instead of hard-denying; the path check then classifies it
      // for the card/classifier (docs/specs/permissions-and-approval.md).
      // Host-state failures stay denied.
      const message = error instanceof Error ? error.message : String(error);
      if (/permission context changed|unsafe persisted|persisted worktree/i
        .test(message)) return 'deny' as const;
      return restrictionForError(error).action;
    }
  };
  const planBashBlocked = async (input: any, cwd: string) => {
    try {
      return !isPlanReadOnlyGit(input, await verifiedDefaultBashCwd(input,cwd)) || (await bashPathRestriction(input, cwd)) !== undefined;
    } catch { return true; }
  };
  const skillHasRules = (input: any) => !!skills.find(skill => skill.manifest.name === input?.skill_name)?.manifest['allowed-tools']?.length;
  const tools: Record<string, AgentTool> = Object.fromEntries(
    Object.entries(localToolSet).map(([name, definition]) => {
      const localTool = definition as any;
      return [name, {
        get description() {
          const dir = fileTools.has(name) ? scratchpadDir() : undefined;
          const memory = name === 'file_read' ? planStorage?.sessionMemoryPath?.(currentSessionId(), context.cwd) : undefined;
          return localTool.description + (dir ? '\nFor temporary task files, this session has a private scratchpad directory: ' + dir + '. Use absolute paths there; normal explicit permission restrictions still apply.' : '') +
            (memory && !permissionPolicy.internalPathRestriction(memory, false)
              ? '\nCurrent session historical summary (read-only): ' + memory : '');
        },
        inputSchema: localTool.inputSchema,
        ...(name === 'file_read' ? {
          readAgentMemory: (binding: AgentMemoryBinding) => {
            const sessionId = currentSessionId();
            const version = permissionPolicy.getPolicyVersion();
            return loadAgentMemoryPrompt(binding, context.cwd, (file, resource) => {
              if (currentSessionId() !== sessionId || permissionPolicy.getPolicyVersion() !== version) return false;
              try { securityFor(context.cwd).assertReadablePath(file); }
              catch { return false; }
              const decision = checkReadPermissionForTool({
                workspace: context.cwd, mode: permissionPolicy.getSelectedMode(), planning: permissionPolicy.isPlanning(), autoPolicies: permissionPolicy.getAutoPolicies(),
                pathsToCheck: [file, file], outsideWorkingDirectory: true,
                internalResources: [resource],
                explicitReadAllowed: permissionPolicy.allowsExternalRead(file, context.cwd),
                evaluate: candidate => permissionPolicy.evaluateDecision('file_read', { path: candidate }),
              });
              return decision.behavior === 'allow' && permissionPolicy.getPolicyVersion() === version;
            });
          },
        } : {}),
        ...(localTool.toModelOutput ? { toModelOutput: localTool.toModelOutput } : {}),
        // Advisory synchronous SDK metadata only. Actual dispatch uses the
        // async evaluateBashPermission gate and revalidates host evidence.
        requiresApproval: (input: any) => name === 'bash' ? !bashHostAuthorizationEvidence(input,permissionPolicy).executionCertified : ['EnterWorktree', 'ExitWorktree'].includes(name) || (name === 'checkpoint' && ['rollback', 'delete'].includes(input?.action)) ||
          (name === 'activate_skill' && skillHasRules(input) && !permissionPolicy.skillCommandPolicyVersion(input.skill_name)) || permissionPolicy.requiresApproval(name, input, {
          alwaysAskInBypass: name === 'powershell',
        }) || (name === 'local_git' && structuredGitRestriction(input, permissionPolicy) === 'ask'),
        ...(name === 'activate_skill' ? {
          skillCommandPolicyVersion: (skillId: string) => permissionPolicy.skillCommandPolicyVersion(skillId),
          skillInteractivePolicyVersion: (skillId: string) => permissionPolicy.skillInteractivePolicyVersion(skillId),
          verifySkillBinding: (binding: SkillBinding) => {
            const skill = skills.find(item => item.manifest.name === binding.id);
            if (!skill || (skill.source ?? 'project') !== binding.source || permissionPolicy.evaluate('activate_skill', { skill_name: binding.id }) === 'deny') return false;
            try {
              return skillRevision(skill, skill.content) === binding.revision &&
                JSON.stringify(skill.manifest['allowed-tools'] ?? null) === JSON.stringify(binding.allowedTools ?? null) &&
                JSON.stringify(skill.manifest['requires-approval'] ?? null) === JSON.stringify(binding.requiresApproval ?? null);
            } catch { return false; }
          },
          describeSkillActivation: (skillId: string) => {
            const policyVersion = permissionPolicy.skillInteractivePolicyVersion(skillId);
            const skill = skills.find(item => item.manifest.name === skillId);
            const allowedTools = skill?.manifest['allowed-tools'];
            if (!policyVersion || !skill || !allowedTools?.length) return undefined;
            return { skillId, revision: skillRevision(skill, skill.content), allowedTools: [...allowedTools], policyVersion };
          },
        } : {}),
        // Command permissions are checked against the same resolved execution
        // context as the tool. Protected configuration stays interactive.
        ...(['file_write', 'file_edit', 'file_patch', 'NotebookEdit', 'bash', 'powershell'].includes(name) ? {
          commandGrantEligible: async (input: any) => {
            if (!permissionPolicy.allowsCommandGrant(name, input)) return false;
            try {
              const execution = await executionContext();
              const security = securityFor(execution.cwd, [...permissionPolicy.getAdditionalWorkingDirectories().keys()]);
              if (name === 'bash') {
                if(typeof input?.command !== 'string' || parseShellCommand(input.command).type !== 'command' ||
                    !security.auditCommand(input.command).allowed || !await security.resolveWorkspacePath(input.cwd || '.')) return false;
                const decision=await evaluateReferenceBash(input,execution.cwd,execution.signal);
                // A reference safety or explicit Ask must never be satisfied
                // by a reusable command/skill grant. Only ordinary unmatched
                // commands and Allows can reach the existing grant boundary.
                return decision.behavior==='allow'||decision.behavior==='passthrough';
              }
              if (name === 'powershell') {
                const segments = await resolvePowerShellCommandSegments(input, execution.cwd, execution.signal, [...permissionPolicy.getAdditionalWorkingDirectories().keys()]);
                return !!segments && segments.every(segment => {
                  const decision = permissionPolicy.evaluateDecision(name, { ...input, command: segment.text });
                  return decision.action !== 'deny' && !(decision.action === 'ask' && decision.source !== 'default');
                });
              }
              if (typeof input?.path !== 'string') return false;
              const resolved = await security.resolveWorkspacePath(input.path);
              const relative = path.relative(execution.cwd, resolved);
              return !relative.split(path.sep).some(part => ['.git', '.ocean', '.claude', '.agents', '.vscode', '.ssh', '.aws', '.azure', '.gnupg'].includes(part.toLowerCase())) &&
                !/(^|[\\/])(?:\.env(?:\..*)?|.*\.(?:pem|key|p12|pfx)|(?:credentials|secrets?)\.json)$/i.test(relative);
            } catch { return false; }
          },
          commandRulesMatch: async (input: any, scopes: readonly (readonly string[] | null)[]) => {
            try {
              const execution = await executionContext();
              const origin = { settingsRoot: execution.cwd, workspaceRoot: execution.cwd };
              const resolved = name === 'bash' || name === 'powershell' ? input : { ...input, path: await securityFor(execution.cwd).resolveWorkspacePath(input.path) };
              if (name === 'powershell') {
                const segments = await resolvePowerShellCommandSegments(input, execution.cwd, execution.signal, [...permissionPolicy.getAdditionalWorkingDirectories().keys()]);
                return !!segments && segments.every(segment => {
                  const args = { ...input, command: segment.text };
                  const decision = permissionPolicy.evaluateDecision(name, args);
                  if (decision.action === 'deny' || (decision.action === 'ask' && decision.source !== 'default')) return false;
                  return segment.outputOnly || skillCommandRulesMatch(name, scopes, args, origin, undefined, true);
                });
              }
              return skillCommandRulesMatch(name, scopes, resolved, origin);
            } catch { return false; }
          },
        } : {}),
        ...(name === 'task_plan' ? {
          additionalPermission: async (input: any) => {
            try {
              const action = (await planRestriction(input))?.action;
              return action === 'deny' || action === 'ask' ? action : undefined;
            } catch { return 'deny'; }
          },
        } : {}),
        ...(name === 'project_memory' ? {
          additionalPermission: async (input: any) => {
            try {
              return permissionPolicy.internalMemoryRestriction(input, (await executionContext()).cwd)?.action as 'deny' | 'ask' | undefined;
            } catch { return 'deny'; }
          },
        } : {}),
        ...(pathPermissionTools.has(name) ? {
          ...(fileTools.has(name) ? {
            internalResourcePermission: async (input: any) => {
              try {
                const { result } = await checkToolPathPermission(name, input, (await executionContext()).cwd);
                return result.behavior === 'allow' && result.internalResource === true;
              } catch { return false; }
            },
          } : {}),
          permissionSuggestions: async (input: any) => {
            const { result } = await checkToolPathPermission(name, input, (await executionContext()).cwd);
            return result.behavior === 'ask' && !result.unproven
              ? result.suggestions ?? [] : [];
          },
          ...(fileTools.has(name) && !readFileTools.has(name) ? {
            classifierEligibleAsk: async (input: any) => {
              try {
                const cwd = (await executionContext()).cwd;
                const { result, resolved } =
                  await checkToolPathPermission(name, input, cwd);
                return result.behavior === 'ask'
                  && result.defaultAsk === true
                  && isExemptLaunchTarget(resolved,
                    [cwd, ...permissionPolicy
                      .getAdditionalWorkingDirectories().keys()]);
              } catch { return false; }
            },
          } : {}),
          additionalPermission: async (input: any) => {
            try {
              const { result } = await checkToolPathPermission(name, input, (await executionContext()).cwd);
              if (result.behavior === 'allow') return undefined;
              if (result.behavior === 'deny') {
                return restrictionDeny(
                  result.notice
                    ?? noticeForDecision({ action: 'deny', reason: result.reason }),
                  result.reason);
              }
              // A symlink-alias / unverified-identity ask is unproven:
              // Manual cards it with the real reason, Auto classifies
              // it. It outranks an explicit search allow rule, which
              // cannot grant a deterministic alias allow.
              if (result.unproven) {
                return unprovenAsk(result.notice!, result.reason);
              }
              // A8: an explicit precise allow rule for this exact search
              // (argsHash pin) satisfies the path ask; deny still wins and
              // execution re-checks every candidate path.
              if (searchTools.has(name)) {
                const decision = permissionPolicy.evaluateDecision(name, input);
                if (decision.action === 'allow' && decision.source === 'rule') return undefined;
              }
              return result.defaultAsk ? 'ask' as const
                : restrictionAsk(
                    result.notice
                      ?? noticeForDecision({ action: 'ask', reason: result.reason }),
                    result.reason);
            } catch (error) { return restrictionForError(error); }
          },
        } : {}),
        ...(name === 'local_git' ? {
          additionalPermission: async (input: any) => structuredGitRestriction(input, permissionPolicy),
        } : {}),
        ...(name === 'bash' ? {
          // A shell write whose only target is the exempt launch
          // file (plus creating its parent directory) is a plain
          // default ask like an ordinary file write: Auto classifies
          // it and bypass passes it, instead of the uncertified-
          // redirect card every other shell write keeps.
          classifierEligibleAsk: async (input: any) => {
            try {
              if (typeof input?.command !== 'string') return false;
              const cwd = (await executionContext()).cwd;
              const roots = [cwd, ...permissionPolicy
                .getAdditionalWorkingDirectories().keys()];
              const security = securityFor(cwd, roots.slice(1));
              if (!security.auditCommand(input.command).allowed) return false;
              if (permissionPolicy.internalPathRestriction(
                path.join(cwd, '.ocean', 'launch.json'), true)) return false;
              const decision = permissionPolicy
                .evaluateDecision('bash', input);
              if (decision.action === 'deny'
                || decision.action === 'ask'
                  && decision.source !== 'default') return false;
              const reference = analyzeReferenceBash(input.command);
              if (reference.kind !== 'simple' || !reference.commands.length)
                return false;
              let writesLaunch = false;
              let createsLaunchParent = false;
              for (const item of reference.commands) {
                const writeRedirects = (item.command.redirects ?? [])
                  .filter((redirect: any) => redirect.op !== '<');
                for (const redirect of writeRedirects) {
                  if (!isExemptLaunchTarget(
                    path.resolve(cwd, redirect.target), roots)) return false;
                  writesLaunch = true;
                }
                const [word, ...args] = item.argv;
                if (word === 'mkdir') {
                  const targets = args.filter(arg => !arg.startsWith('-'));
                  if (!targets.length || !targets.every(target =>
                    !isProtectedDirectoryCreation(
                      path.resolve(cwd, target), roots))) return false;
                  // Creating the launch parent alone follows the
                  // same three tiers as writing the launch file.
                  if (targets.some(target => {
                    const resolved = path.resolve(cwd, target);
                    return path.basename(resolved).toLowerCase() === '.ocean'
                      && !isProtectedDirectoryCreation(resolved, roots);
                  })) createsLaunchParent = true;
                  continue;
                }
                if (word === 'tee' || word === 'sponge') {
                  const targets = args.filter(arg => !arg.startsWith('-'));
                  if (!targets.length || !targets.every(target =>
                    isExemptLaunchTarget(
                      path.resolve(cwd, target), roots))) return false;
                  writesLaunch = true;
                  continue;
                }
                if (word === 'cp' || word === 'install') {
                  // Directory forms land `launch.json` inside the
                  // root `.ocean`: `cp launch.json .ocean`,
                  // `cp launch.json .ocean/`, `cp -t .ocean
                  // launch.json` are the same write.
                  const destDirIndex = args.findIndex(arg =>
                    arg === '-t' || arg === '--target-directory');
                  const destDir = destDirIndex >= 0
                    ? args[destDirIndex + 1]
                    : args.find(arg =>
                      arg.startsWith('--target-directory='))
                      ?.slice('--target-directory='.length);
                  const operands = args.filter((arg, index) =>
                    !arg.startsWith('-')
                    && !(destDirIndex >= 0 && index === destDirIndex + 1));
                  const sources = destDir !== undefined
                    ? operands : operands.slice(0, -1);
                  const dest = destDir ?? operands[operands.length - 1];
                  if (!dest || !sources.length || !sources.every(source =>
                    path.posix.basename(source.replace(/\\/g, '/'))
                      === 'launch.json')) return false;
                  const destResolved = path.resolve(cwd, dest);
                  const landsLaunch = isExemptLaunchTarget(
                    destResolved, roots)
                    || (path.basename(destResolved).toLowerCase() === '.ocean'
                      && !isProtectedDirectoryCreation(destResolved, roots));
                  if (!landsLaunch) return false;
                  writesLaunch = true;
                  continue;
                }
                if (word === 'touch') {
                  const targets = args.filter(arg => !arg.startsWith('-'));
                  if (!targets.length || !targets.every(target =>
                    isExemptLaunchTarget(
                      path.resolve(cwd, target), roots))) return false;
                  writesLaunch = true;
                  continue;
                }
                if (writeRedirects.length
                  && ['echo', 'printf', 'cat'].includes(word)) continue;
                // A literal producer feeding `tee` writes nothing
                // itself; `cat` is excluded because its read side
                // keeps its own restrictions.
                if (!writeRedirects.length
                  && ['echo', 'printf'].includes(word)) continue;
                return false;
              }
              return writesLaunch || createsLaunchParent;
            } catch { return false; }
          },
          evaluateBashPermission: evaluateBash,
          verifyBashDefaultCwd: async input => {
            try { return await verifiedDefaultBashCwd(input, (await executionContext()).cwd); }
            catch { return false; }
          },
          verifyBashScopedRead: async input => {
            try { return (await verifyScopedBashRead(input, (await executionContext()).cwd))?.decision === 'allow'; }
            catch { return false; }
          },
          additionalPermission: async (input: any) => {
            try { return await bashPathRestriction(input, (await executionContext()).cwd); }
            catch (error) { return restrictionForError(error); }
          },
          permissionSuggestions: async (input: any) => {
            try {
              const execution=await executionContext();
              const version=permissionPolicy.getPolicyVersion();
              if (!permissionPolicy.canPersistBashSuggestions() || await bashPathRestriction(input, execution.cwd)) return [];
              const native=bashPermissionSuggestions(input,permissionPolicy);
              if(!native.length)return [];
              const reference=await evaluateReferenceBash(input,execution.cwd,execution.signal);
              if(permissionPolicy.getPolicyVersion()!==version || execution.signal?.aborted || reference.behavior==='deny' || reference.behavior==='allow')return [];
              return intersectReferenceBashSuggestions(native,'suggestions' in reference ? reference.suggestions : undefined);
            } catch { return []; }
          },
        } : {}),
        ...(name === 'powershell' ? {
          // A PowerShell write whose only target is the exempt
          // launch file (plus creating its parent directory) is a
          // plain default ask like an ordinary file write: Auto
          // classifies it and bypass passes it, instead of the
          // always-ask card every other PowerShell command keeps.
          // Explicit deny/ask rules and planning still win: the
          // whole-command decision must be a plain default ask (or
          // allow) and no path restriction may cover the launch
          // file.
          classifierEligibleAsk: async (input: any) => {
            try {
              if (typeof input?.command !== 'string') return false;
              const cwd = (await executionContext()).cwd;
              const roots = [cwd, ...permissionPolicy
                .getAdditionalWorkingDirectories().keys()];
              const security = securityFor(cwd, roots.slice(1));
              if (!security.auditPowerShellCommand(input.command).allowed)
                return false;
              if (permissionPolicy.internalPathRestriction(
                path.join(cwd, '.ocean', 'launch.json'), true)) return false;
              if (permissionPolicy.internalPathRestriction(
                path.join(cwd, '.ocean'), true)) return false;
              const decision = permissionPolicy
                .evaluateDecision('powershell', input);
              if (decision.action === 'deny'
                || decision.action === 'ask'
                  && decision.source !== 'default') return false;
              let writesLaunch = false;
              let createsLaunchParent = false;
              const statements = input.command.split(/[;\r\n]+/)
                .map((statement: string) => statement.trim())
                .filter(Boolean);
              if (!statements.length) return false;
              for (const statement of statements) {
                // A deny/ask rule naming one statement must not be
                // laundered by the combined form.
                const statementDecision = permissionPolicy
                  .evaluateDecision('powershell', { command: statement });
                if (statementDecision.action === 'deny'
                  || statementDecision.action === 'ask'
                    && statementDecision.source !== 'default') return false;
                const tokens = [...statement
                  .matchAll(/"([^"]*)"|'([^']*)'|([^\s|]+)/g)]
                  .map(match => match[1] ?? match[2] ?? match[3]);
                const verb = (tokens[0] ?? '').toLowerCase()
                  .replace(/^[&.(]+/, '');
                const rest = tokens.slice(1);
                const named = (names: string[]): string | undefined => {
                  for (let i = 0; i < rest.length; i++) {
                    const token = rest[i].toLowerCase();
                    for (const flag of names) {
                      if (token === flag) return rest[i + 1];
                      if (token.startsWith(flag + ':')
                        || token.startsWith(flag + '=')) {
                        return rest[i].slice(flag.length + 1);
                      }
                    }
                  }
                  return undefined;
                };
                const positionals: string[] = [];
                for (let i = 0; i < rest.length; i++) {
                  const token = rest[i];
                  if (token === '|') return false;
                  if (token.startsWith('-')) {
                    // Switches with a separate value: skip the value
                    // so it is not mistaken for a path positional.
                    if (/^-(?:value|encoding|itemtype|type|name)$/i
                      .test(token)) i++;
                    continue;
                  }
                  positionals.push(token);
                }
                const resolveTarget = (target: string) =>
                  path.resolve(cwd, target.replace(/\\/g, '/'));
                if (['set-content', 'add-content', 'out-file',
                  'tee-object', 'sc', 'ac', 'tee'].includes(verb)) {
                  const target = named(['-path', '-literalpath',
                    '-filepath']) ?? positionals[0];
                  if (!target || !isExemptLaunchTarget(
                    resolveTarget(target), roots)) return false;
                  writesLaunch = true;
                  continue;
                }
                if (verb === 'mkdir' || verb === 'md'
                  || ((verb === 'new-item' || verb === 'ni')
                    && /-(?:itemtype|type)[:=\s]+["']?directory\b/i
                      .test(statement))) {
                  const target = named(['-path', '-literalpath'])
                    ?? positionals[0];
                  if (!target) return false;
                  const resolved = resolveTarget(target);
                  if (path.basename(resolved).toLowerCase() !== '.ocean'
                    || isProtectedDirectoryCreation(resolved, roots)) {
                    return false;
                  }
                  createsLaunchParent = true;
                  continue;
                }
                if (['copy-item', 'cp'].includes(verb)) {
                  const dest = named(['-destination',
                    '-destinationpath']) ?? positionals[1];
                  const source = positionals[0];
                  if (!dest || !source
                    || path.posix.basename(source.replace(/\\/g, '/'))
                      !== 'launch.json') return false;
                  const resolved = resolveTarget(dest);
                  if (!isExemptLaunchTarget(resolved, roots)
                    && !(path.basename(resolved).toLowerCase() === '.ocean'
                      && !isProtectedDirectoryCreation(resolved, roots))) {
                    return false;
                  }
                  writesLaunch = true;
                  continue;
                }
                return false;
              }
              return writesLaunch || createsLaunchParent;
            } catch { return false; }
          },
          additionalPermission: async (input: any) => {
            const execution = await executionContext();
            return checkPowerShellSubcommandPolicy(input, execution.cwd,
              args => permissionPolicy.evaluateDecision(name, args), execution.signal,
              (operation, target) => permissionPolicy.evaluateDecision(operation === 'read' ? 'file_read' : 'file_write', { path: target }), [...permissionPolicy.getAdditionalWorkingDirectories().keys()]);
          },
        } : {}),
        beforeApproval: async (input: any) => {
          if (await worktreeLifecycleDenied(name, input)) return 'Permission policy denied the corresponding managed worktree operation.';
          if (name === 'local_git' && (structuredGitRestriction(input, permissionPolicy) === 'deny' ||
              (input?.action === 'pull' && permissionPolicy.evaluate('bash', { command: gitPullCommand }) === 'deny'))) {
            return 'Permission policy denied the corresponding Git shell command.';
          }
          if (name === 'bash') {
            try {
              const execution = await executionContext();
              const cwd = await securityFor(execution.cwd, [...permissionPolicy.getAdditionalWorkingDirectories().keys()]).resolveWorkspacePath(input.cwd || '.');
              shouldUseSandbox(input, permissionPolicy.getSandboxPolicy(cwd));
              if (await inPlan() && await planBashBlocked(input, execution.cwd)) return 'Plan mode permits only verified read-only Git commands through Bash.';
            } catch (error) { return (error as Error).message; }
          }
          if (name === 'activate_skill' && skillHasRules(input) && permissionPolicy.getSelectedMode() === 'auto' && permissionPolicy.getAutoPolicies().dontAsk && !permissionPolicy.skillCommandPolicyVersion(input.skill_name))
            return 'The dontAsk auto policy blocks Skill activation without an explicit allow rule.';
          if (name !== 'task_plan' && name !== 'bash' && await taskPlan.isPlanMode() && !isAllowedDuringPlan(name, input)) {
            return `Plan mode is active. ${name} is blocked until task_plan(action="exit") ends planning.`;
          }
          if (name === 'task_plan') {
            try {
              const restriction = await planRestriction(input);
              if (restriction?.action === 'deny') return restriction.reason;
            } catch (error) { return (error as Error).message; }
          }
          if (name === 'project_memory') {
            try {
              const restriction = permissionPolicy.internalMemoryRestriction(input, (await executionContext()).cwd);
              if (restriction?.action === 'deny') return restriction.reason;
            } catch (error) { return (error as Error).message; }
          }
          if (pathPermissionTools.has(name)) {
            try {
              const { result } = await checkToolPathPermission(name, input, (await executionContext()).cwd);
              if (result.behavior === 'deny') return result.reason;
            } catch (error) { return (error as Error).message; }
          }
          return (name === 'bash' ? await evaluateBash(input) : permissionPolicy.evaluate(name, input)) === 'deny'
            ? `Permission policy denied ${name}. Check the active Ocean settings.`
            : undefined;
        },
        execute: async (input: any, options: { abortSignal?: AbortSignal; toolCallId?: string; referenceDiscovery?: boolean; skillInvocation?: 'user'; skillFork?: ToolContext['skillFork'] }) => {
          if (await worktreeLifecycleDenied(name, input)) return { error: 'Permission policy denied the corresponding managed worktree operation.' };
          if (name === 'local_git' && (structuredGitRestriction(input, permissionPolicy) === 'deny' ||
              (input?.action === 'pull' && permissionPolicy.evaluate('bash', { command: gitPullCommand }) === 'deny'))) {
            return { error: 'Permission policy denied the corresponding Git shell command.' };
          }
          if (name !== 'task_plan' && name !== 'bash' && await taskPlan.isPlanMode() && !isAllowedDuringPlan(name, input)) {
            return { error: `Plan mode is active. ${name} is blocked until task_plan(action="exit") ends planning.` };
          }
          if ((name === 'bash' ? await evaluateBash(input,options?.abortSignal) : permissionPolicy.evaluate(name, input)) === 'deny') {
            return { error: `Permission policy denied ${name}. Check the active Ocean settings.` };
          }
          const policyVersion = permissionPolicy.getPolicyVersion();
          const execution = await executionContext();
          let executionInput = input;
          let managedSearch: {plan:ManagedDirectorySearch;cwd:string} | undefined;
          let authorizeExternalRead: ToolContext['authorizeExternalRead'];
          let authorizeExternalEdit: ToolContext['authorizeExternalEdit'];
          if (name === 'task_plan') {
            try {
              const restriction = await planRestriction(input);
              if (restriction?.action === 'deny') return { error: restriction.reason };
            } catch (error) { return { error: (error as Error).message }; }
          }
          if (name === 'project_memory') {
            const restriction = permissionPolicy.internalMemoryRestriction(input, execution.cwd);
            if (restriction?.action === 'deny') return { error: restriction.reason };
          }
          if (pathPermissionTools.has(name)) {
            try {
              const { result, resolved, outsideWorkingDirectory } = await checkToolPathPermission(name, input, execution.cwd);
              if (searchTools.has(name) && result.behavior !== 'allow'
                && !result.unproven) return { error: 'Search path denied by active read policy.' };
              if (result.behavior === 'deny') return { error: result.reason };
              if (outsideWorkingDirectory) {
                if (result.behavior !== 'allow') return { error: 'External path requires an explicit path rule or additional working directory approval.' };
                const bound = (lexical: string, canonical: string) => lexical === resolved && canonical === resolved && permissionPolicy.getPolicyVersion() === policyVersion;
                if (searchTools.has(name)) {
                  // A Read rule authorizes the search root, not every file
                  // beneath it. Re-evaluate each exact canonical candidate,
                  // never register the root as an additional working directory.
                  authorizeExternalRead = (lexical, canonical) => {
                    const relative = path.relative(resolved, canonical);
                    const contained = relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
                    return lexical === canonical && contained &&
                      permissionPolicy.getPolicyVersion() === policyVersion &&
                      permissionPolicy.allowsExternalRead(canonical, execution.cwd);
                  };
                } else {
                  // The internal resource grant belongs to this invocation and the
                  // active session, and is checked again at the filesystem
                  // boundary. Never widen additional working directories.
                  const allowedInternal = (lexical: string, canonical: string) =>
                    result.internalResource === true && currentSessionId() === execution.sessionId &&
                    !!internalResource(name, lexical, canonical);
                  if (readFileTools.has(name)) authorizeExternalRead = (lexical, canonical) =>
                    bound(lexical, canonical) && (allowedInternal(lexical, canonical) || permissionPolicy.allowsExternalRead(canonical, execution.cwd));
                  else authorizeExternalEdit = (lexical, canonical) =>
                    bound(lexical, canonical) && (allowedInternal(lexical, canonical) || permissionPolicy.allowsExternalEdit(name, canonical, execution.cwd));
                }
              }
              // Keep the lexical search path for candidate-level alias checks.
              if (!searchTools.has(name)) executionInput = { ...input, path: resolved };
            } catch (error) { return { error: (error as Error).message }; }
          }
          if (name === 'bash') {
            try {
              if (await inPlan() && await planBashBlocked(input, execution.cwd)) return { error: 'Plan mode permits only verified read-only Git commands through Bash.' };
              // Validate the original command's sandbox exception rules before
              // normalizing an approved leading cd for execution.
              const originalCwd = await securityFor(execution.cwd, [...permissionPolicy.getAdditionalWorkingDirectories().keys()]).resolveWorkspacePath(input.cwd || '.');
              shouldUseSandbox(input, permissionPolicy.getSandboxPolicy(originalCwd));
              const scoped = await verifyScopedBashRead(input, execution.cwd);
              const pathRestriction = scoped?.decision === 'deny'
                ? scoped.restriction
                : await bashPathRestriction(input, execution.cwd);
              if (pathRestriction?.action === 'deny') {
                return { error: 'Bash path or command denied by active policy'
                  + (pathRestriction.notice
                    ? ` [ocean-denial:${pathRestriction.notice}]` : '') + '.' };
              }
              if (scoped?.managed) {
                // An approved unproven root still runs the managed
                // traversal, which re-checks every descendant; a
                // restriction ask on the root does not.
                if (scoped.decision !== 'allow'
                  && scoped.restriction?.kind !== 'unproven') {
                  return {error:'Managed search root requires a permitted canonical path.'};
                }
                managedSearch={plan:scoped.managed,cwd:originalCwd};
              }
              if (scoped?.directory) {
                const candidate = scopedBashRead(input)!;
                // Bash calls are stateless. Run the read-only suffix directly
                // in the verified canonical directory, not via shell CDPATH.
                // A lone cd validates the directory without changing Host cwd.
                const command = candidate.segments.slice(1).map(s => s.text + (s.operator ? ' ' + s.operator + ' ' : '')).join('') || 'cd .';
                executionInput = { ...input, cwd: scoped.directory, command };
              }
            } catch (error) { return { error: (error as Error).message }; }
          }
          if (name === 'powershell' && await checkPowerShellSubcommandPolicy(input, execution.cwd,
              args => permissionPolicy.evaluateDecision(name, args), options?.abortSignal,
              (operation, target) => permissionPolicy.evaluateDecision(operation === 'read' ? 'file_read' : 'file_write', { path: target }), [...permissionPolicy.getAdditionalWorkingDirectories().keys()]) === 'deny')
            return { error: 'PowerShell subcommand denied by active policy.' };
          const usesWorkingRoots = fileTools.has(name) || ['grep', 'glob', 'checkpoint', 'bash', 'powershell'].includes(name);
          const getAdditionalWorkingRoots = usesWorkingRoots ? () => [...permissionPolicy.getAdditionalWorkingDirectories().keys()] : undefined;
          const additionalWorkingRoots = getAdditionalWorkingRoots?.();
          if (permissionPolicy.getPolicyVersion() !== policyVersion) return { error: 'Permission policy changed before tool execution.' };
          const verifyCheckpointPolicy = () => {
            if (permissionPolicy.getPolicyVersion() !== policyVersion) throw new Error('Permission policy changed during file operation.');
          };
          const evaluateCheckpointPath = (tool: 'file_read' | 'file_write', target: string) => permissionPolicy.evaluate(tool, { path: target });
          if (managedSearch) {
            const {plan,cwd}=managedSearch;
            return executeTool({...localTool,execute:async (validated:any,ctx:ToolContext)=>{
              const data=await executeManagedDirectorySearch(plan,{
                cwd,workspace:execution.cwd,roots:additionalWorkingRoots??[],signal:ctx.signal,timeoutMs:validated.timeout_ms,
                verifyPolicy:()=>{
                  verifyCheckpointPolicy();
                  if(permissionPolicy.getSandboxPolicy(cwd).enabled) throw new Error('Sandbox policy changed before managed search.');
                },
                canRead:target=>permissionPolicy.evaluateDecision('file_read',{path:target}).action==='allow' &&
                  !permissionPolicy.internalPathRestriction(target,false),
              });
              return {data,ui:createUIKit({version:2,uiType:'code_block',props:{command:input.command,output:data.stdout.trim(),status:'success',language:'bash'}})};
            }},input,{...execution,signal:options?.abortSignal});
          }
          const result = await executeTool(localTool, executionInput, { ...execution, additionalWorkingRoots, getAdditionalWorkingRoots, verifyCheckpointPolicy, evaluateCheckpointPath, authorizeExternalRead, authorizeExternalEdit, isCheckpointExemptPath: (resolved: string) => !!scratchpadResource(name, resolved, resolved), getSandboxPolicy: cwd => permissionPolicy.getSandboxPolicy(cwd), signal: options?.abortSignal, toolCallId: options?.toolCallId, referenceDiscovery: name === 'glob' && options?.referenceDiscovery === true, skillInvocation: name === 'activate_skill' ? options?.skillInvocation : undefined, skillFork: name === 'activate_skill' ? options?.skillFork : undefined });
          // One todo system: tool execution is the evidence that derives
          // step status (编号3). SOP: an activated skill's AGP declaration
          // instantiates the list when none is active.
          try {
            if (name === 'activate_skill' && result && !result.error && result.agp) {
              await taskPlan.declareAgp(result.agp);
            } else {
              await taskPlan.observeToolResult(name, executionInput, result);
            }
          } catch { /* todo derivation never blocks execution */ }
          return result;
        },
      }];
    }),
  );

  if (!mcpManager) return tools;

  const resourceServers = mcpManager.listResourceServers?.() ?? [];
  if (resourceServers.length > 0) {
    const server = z.string().min(1).max(64).refine((id) => resourceServers.includes(id), 'Unknown MCP resource server');
    const pageSchema = z.object({ server, cursor: z.string().max(4096).optional() });
    const resourceTools = {
      mcp_list_resources: {
        description: `List resources from a connected MCP server. Resource servers: ${resourceServers.join(', ')}`,
        schema: pageSchema,
      },
      mcp_list_resource_templates: {
        description: 'List URI templates for parameterized resources on a connected MCP server.',
        schema: pageSchema,
      },
      mcp_read_resource: {
        description: 'Read a resource URI exposed by a connected MCP server.',
        schema: z.object({ server, uri: z.string().min(1).max(4096) }),
      },
    };
    for (const [name, resource] of Object.entries(resourceTools)) {
      const check = (input: { server: string }) => permissionPolicy.evaluate(name, input, input.server);
      const blocked = async (input: { server: string }) => {
        if (await taskPlan.isPlanMode()) return 'Plan mode is active. MCP resources require an authorized execution session.';
        return check(input) === 'deny' ? `Permission denied for MCP server ${input.server}.` : undefined;
      };
      tools[name] = {
        description: resource.description,
        inputSchema: resource.schema,
        requiresApproval: (input: { server: string }) => check(input) === 'ask',
        beforeApproval: blocked,
        execute: async (raw: unknown, options: { abortSignal?: AbortSignal }) => {
          const parsed = resource.schema.safeParse(raw);
          if (!parsed.success) return { error: 'Invalid MCP resource arguments.' };
          const denial = await blocked(parsed.data);
          if (denial) return { error: denial };
          try {
            const { data } = parsed;
            const signal = options?.abortSignal;
            const value = 'uri' in data
              ? await mcpManager.readResource(data.server, data.uri, signal)
              : name === 'mcp_list_resource_templates'
                ? await mcpManager.listResourceTemplates(data.server, data.cursor, signal)
                : await mcpManager.listResources(data.server, data.cursor, signal);
            const serialized = JSON.stringify(value);
            return serialized.length <= 80_000 ? value : { truncated: true, preview: serialized.slice(0, 80_000) };
          } catch (error) {
            options?.abortSignal?.throwIfAborted();
            return { error: error instanceof Error ? error.message : String(error) };
          }
        },
      };
    }
  }

  const mcpDefinitions = await mcpManager.getAllTools();
  for (const definition of mcpDefinitions) {
    tools[definition.name] = {
      description: definition.description || `Call ${definition.name} on MCP server ${definition.server}.`,
      inputSchema: jsonSchema<Record<string, unknown>>(definition.inputSchema as any, {
        validate: async (value: unknown) => {
          if (!value || typeof value !== 'object' || Array.isArray(value))
            return { success: false as const, error: new Error('MCP tool arguments must be an object.') };
          // Use the same compiled MCP schema that the transport validates.
          const result = definition.validateInput(value);
          return result.valid
            ? { success: true as const, value: value as Record<string, unknown> }
            : { success: false as const, error: new Error('Invalid MCP tool arguments.') };
        },
      }),
      // MCP server tools can have arbitrary side effects; require approval by default.
      requiresApproval: (input: any) => permissionPolicy.evaluate(definition.name, input, definition.server) === 'ask',
      permissionServer: definition.server,
      commandGrantEligible: async (input: any) => permissionPolicy.allowsCommandGrant(definition.name, input, definition.server),
      commandRulesMatch: async (input: any, scopes: readonly (readonly string[] | null)[]) => skillCommandRulesMatch(definition.name, scopes, input, undefined, definition.server),
      beforeApproval: async (input: any) => {
        if (await taskPlan.isPlanMode()) {
          return `Plan mode is active. MCP tool ${definition.name} is blocked until task_plan(action="exit") ends planning.`;
        }
        return permissionPolicy.evaluate(definition.name, input, definition.server) === 'deny'
          ? `Permission policy denied MCP server ${definition.server}. Check the active Ocean settings.`
          : undefined;
      },
      execute: async (input: Record<string, any>, options: { abortSignal?: AbortSignal; toolCallId?: string; skillInvocation?: 'user' }) => {
        if (await taskPlan.isPlanMode()) {
          return { error: `Plan mode is active. MCP tool ${definition.name} is blocked until task_plan(action="exit") ends planning.` };
        }
        try {
          if (permissionPolicy.evaluate(definition.name, input, definition.server) === 'deny') {
            return { isError: true, error: `Permission policy denied MCP server ${definition.server}. Check the active Ocean settings.` };
          }
          const output = await mcpManager.callTool(definition.name, input, {
            signal: options?.abortSignal,
          });
          const serialized = JSON.stringify(output);
          if (serialized.length <= 80_000) return output;
          return {
            truncated: true,
            totalCharacters: serialized.length,
            preview: serialized.slice(0, 80_000),
          };
        } catch (error) {
          if (options?.abortSignal?.aborted) throw error;
          return { isError: true, error: (error as Error).message };
        }
      },
    };
  }
  return tools;
}

function isAllowedDuringPlan(name: string, input: any): boolean {
  if (['file_read', 'NotebookRead', 'grep', 'glob', 'activate_skill', 'lsp'].includes(name)) return true;
  if (name === 'project_memory') return input?.action === 'list';
  if (name === 'bash') return isPlanReadOnlyGit(input);
  if (name !== 'local_git') return false;
  // Internal RPC and legacy recovery retain their existing read-only path.
  return ['status', 'log', 'diff', 'branch', 'worktree_list'].includes(input?.action);
}

/**
 * Get tool descriptions for system prompt
 */
export function getToolDescriptions(context: ToolContext) {
  const tools = getTools(context);
  return Object.values(tools).map(tool => ({
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema,
  }));
}
