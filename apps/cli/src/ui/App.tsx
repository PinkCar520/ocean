import { planningIntent, AskUserQuestionTool, createInteractiveAskUserQuestionTool, reviewDigest } from '@ocean/core';
import { interactionModes, policyLabel, selectedPolicy } from '@ocean/contracts';
import { exportConversation } from '../commands/export.js';
import { sessionDiagnosticKey } from '../observability/sessionScope.js';
import { buildDebugPrompt } from '../skills/bundled/debug.js';
import { manualSkillInput, userSkillCommands } from '../skills/manualInvocation.js';
import { SubmissionGuard } from './composer/submissionGuard.js';
import { InputQueue, type QueuedInput } from './composer/inputQueue.js';
import { useQueueProcessor } from './composer/useQueueProcessor.js';
import { QueuedInputPreview } from './composer/QueuedInputPreview.js';
import { cliColors } from './design/tokens.js';
import type { PermissionMode } from '@ocean/core/permission-policy';
import { LifecycleHooks, runSessionLifecycle, type SessionStartSource, type SessionEndReason } from '../utils/lifecycle-hooks.js';
import { ensureWorkspaceTrust, confirmWorkspaceTrust } from '../utils/permissions/workspaceTrust.js';
import React, { useState, useCallback, useEffect, useRef, useMemo, useLayoutEffect, useSyncExternalStore } from 'react';
import { Box, Text, useInput, useApp, useStdin, measureElement, type DOMElement } from 'ink';
import { renderTerminal } from './terminal/renderTerminal.js';
import TextInput from 'ink-text-input';
import type { ModelMessage } from 'ai';
import type { CliConfig, LoadedSkill, ModelProvider, ToolContext } from '../types.js';
import { createModelRouter } from '../llm/model-router.js';
import { buildSystemPrompt } from '../llm/chat.js';
import { INTERACTIVE_MODEL_TURN_LIMIT, runOceanCoreLocal } from '../llm/core-local-runtime.js';
import { maybeSyncCliSession, runCliSyncCommand } from '../llm/cli-session-sync.js';
import { beginCliTurnCapture, createCliRewind, runCliRewindCommand } from '../cli-rewind.js';
import { createCliToolAuthorization } from '../tools/core-tool-authorization.js';
import { createCliClassifier } from '../llm/auto-classifier.js';
import { createInteractivePlanModeTools, isPlanModeTool } from '../tools/planMode.js';
import { executePlanCommand } from './commands/planCommand.js';
import { bindPlanFileTools } from '../tools/planFileTools.js';
import { inspectBashCommand } from '@ocean/local-tools/tools/bash-approval.js';
import { compactContext, type CompactionMetrics } from '../llm/compaction.js';
import { ContextWarning } from './conversation/ContextWarning.js';
import { manualCompactSession } from '../llm/manualCompact.js';
import { maybeExtractSessionMemory, sessionMemoryEnabled } from '../llm/sessionMemoryExtraction.js';
import { toAgentToolSet, createAgentMcpHost } from '../tools/index.js';
import { formatToolList } from '@ocean/local-tools/tools/tool-list.js';
import { discoverSkills } from '../skills/loader.js';
import { SkillAvailability } from '../skills/availability.js';
import { McpPanel, type McpPanelInput } from './panels/McpPanel.js';
import { SkillsPanel } from './panels/SkillsPanel.js';
import { ModelPicker } from './panels/ModelPicker.js';
import { ResumePicker } from './panels/ResumePicker.js';
import { isRelatedResumeWorkspace, relatedResumeTarget, resolveResumeSession, resumableSessions, safeSessionText, type WorktreeResumeTarget } from '../utils/resumeSessions.js';
import { PermissionRuleList } from './permissions/PermissionRuleList.js';
import { RecentDenials } from '../utils/permissions/recentDenials.js';
import { getDirectoryCompletions } from '../utils/permissions/directoryCompletion.js';
import { resolveWorkingDirectory } from '@ocean/local-tools/utils/permissions/sessionContext.js';
import { homedir } from 'node:os';
import { preferencePath, type ModelEffort } from '../llm/modelSelection.js';
import { McpClientManager } from '../mcp/client.js';
import { SessionStore, type StoredSession } from '../utils/session-store.js';
import { formatTodoState } from '../tools/task-plan.js';
import { PermissionPolicy, defaultSessionPermissionGrants } from '@ocean/local-tools/utils/permission-policy.js';
import { StatusBar, CLI_VERSION } from './layout/StatusBar.js';
import { HelpPanel } from './panels/HelpPanel.js';
import { StatusPanel } from './panels/StatusPanel.js';
import { buildStatusReport, type StatusReport } from './commands/statusReport.js';
import { Messages } from './conversation/Messages.js';
import { RunStatus } from './conversation/RunStatus.js';
import type { ScrollBoxHandle } from './terminal/ScrollBox.js';
import { useScrollKeybindingHandler } from './terminal/ScrollKeybindingHandler.js';
import { routeMouseReport, useMouseReports } from './terminal/liveViewport.js';
import { useTerminalStdout, useTerminalWindowSize } from './terminal/useTerminalStdout.js';
import { startExecutionProgress, pauseExecutionProgress, markExecutionActivity, observeExecutionToolResult } from './conversation/executionProgress.js';
import { TranscriptPanel, transcriptEntries } from './panels/TranscriptPanel.js';
import { createMessageView, acceptAssistantMessage, acceptTranscript, failMessageView, applyContentStreamEvent, applyShellProgress, acceptToolResult } from './conversation/messageView.js';
import { MessageInput } from './composer/MessageInput.js';
import { explicitShellCommand } from './composer/shellCompletion.js';
import { PromptHistory } from '../history.js';
import type { OceanInputHandler } from '../hooks/useOceanInput.js';
import { useExitOnCtrlCD } from '../hooks/useExitOnCtrlCD.js';
import * as path from 'node:path';
import * as fs from 'node:fs';

export interface InkAppProps {
  userId: string;
  displayName?: string;
  workspace: string;
  cliConfig: CliConfig;
  skills: LoadedSkill[];
  skillAvailability?: SkillAvailability;
  toolContext: ToolContext;
  setSessionMode?: (mode: PermissionMode) => void;
  tools: Record<string, any>;
  modelRouter: ReturnType<typeof createModelRouter>;
  mcpManager: McpClientManager;
  mcpTools: Array<{ name: string; description: string }>;
  sessionStore: SessionStore;
  activeSession: { session: StoredSession };
  systemPrompt: string;
  /** Native Ink approval coordinator for interactive terminal approvals. */
  approvalCoordinator: InkApprovalCoordinator;
  /** Approval handler bound to the coordinator; passed to runChatLoop. */
  approvalHandler: ApprovalHandler;
  /** Returns the current policy fingerprint for drift detection. */
  getPolicyVersion: (toolName?: string) => string;
  requestLogin?: () => void;
  initialResumePicker?: boolean;
  requestWorktreeResume?: (target: WorktreeResumeTarget) => void;
  requestLogout: () => void;
  sessionLifecycle?: {
    start(id: string, source: SessionStartSource): Promise<void>;
    end(id: string, reason: SessionEndReason): Promise<void>;
  };
}

import { resolveApiKey, removeCredentials, getAutoUserId, LOGOUT_SUCCESS_MESSAGE, LOGOUT_ENV_KEY_MESSAGE } from '../utils/auth.js';
import { ensureAuth } from '../utils/interactiveAuth.js';
import { DiagnosticHeader } from './layout/DiagnosticNotice.js';
import { diagnosticCommand, getDebugLogPath } from '../observability/debugLog.js';
import { openDiagnosticFile } from '../observability/diagnosticFileLink.js';
import { builtinCommandName, commandUsageScores, isCommandInvocation } from './commands/slashCommands.js';
import { allowedReferenceTool, attachReferences, referencePromptForHistory } from './references/contextReferences.js';
import { filterReferenceFiles, ReferenceGitIndexCache } from './references/contextReferenceIndex.js';
import { loadSubagents } from '../subagents/delegate.js';
import { agentReferenceSuggestions, mcpReferenceSuggestions, resolveExtraReference, type ReferenceExtra } from './references/referenceExtras.js';
import { createMcpPromptReader, discoverMcpPromptCommands, isMcpPromptCommand, resolveMcpPromptCommand } from './commands/mcpPromptCommands.js';
import { CONFIG } from '../utils/config.js';
import { InkApprovalCoordinator, type PendingApproval } from '../approval/ink-approval.js';
import { ApprovalPrompt, type ApprovalPromptInput } from './permissions/ApprovalPrompt.js';
import type { ApprovalHandler, ApprovalRequest } from '../approval/types.js';

/**
 * Main Ink App component
 */
export function InkApp(props: InkAppProps) {
  const { exit } = useApp();

  const { userId, displayName } = props;
  const promptHistory = useMemo(() => new PromptHistory(userId, props.workspace), [userId, props.workspace]);
  const [messageView, setMessageView] = useState(() => createMessageView(props.activeSession.session.messages));
  const { messages, streamingText, pendingAssistant, toolCalls: currentToolCalls, toolResults: currentToolResults, uncommittedReply } = messageView;
  const setMessages = (next: ModelMessage[] | ((previous: ModelMessage[]) => ModelMessage[])) =>
    setMessageView(previous => ({ ...previous, messages: typeof next === 'function' ? next(previous.messages) : next }));
  const [isThinking, setIsThinking] = useState(false);
  const [contextMetrics, setContextMetrics] = useState<{ sessionId: string; modelId: string; metrics: CompactionMetrics }>();
  const [isWaitingInput, setIsWaitingInput] = useState(true);
  const [selectedModel, setSelectedModel] = useState('');
  const [transcriptOpen, setTranscriptOpen] = useState(false);
  const [historySession,setHistorySession]=useState<string>();
  const browsingHistory=historySession===props.activeSession.session.id;
  const historyScroll=useRef<ScrollBoxHandle|null>(null);
  const handleHistoryScroll=useScrollKeybindingHandler({scrollRef:historyScroll,isActive:true,onLatest:()=>setHistorySession(undefined)});
  const terminalSize=useTerminalWindowSize();
  const historyHeight=Math.max(1,terminalSize.rows-14);
  const transcript = useMemo(() => transcriptOpen ? transcriptEntries(messageView) : null, [transcriptOpen, messageView]);
  const transcriptInput = useRef<OceanInputHandler | null>(null);
  const permissionPolicy = useMemo(
    () => new PermissionPolicy(props.workspace, undefined, {
      mode: props.toolContext.getPermissionMode,
      verifyWorkspaceTrust: props.toolContext.verifyWorkspaceTrust,
      additionalDirectories: props.toolContext.commandAdditionalDirectories,
      grants: defaultSessionPermissionGrants,
      sessionId: () => props.activeSession.session.id,
    }),
    [props.workspace, props.toolContext.getPermissionMode, props.activeSession],
  );
  const commandUsage = useMemo(() => {
    try { return commandUsageScores(promptHistory.recent()); }
    catch { return new Map<string,number>(); }
  },[promptHistory,isThinking]);
  const permissionMode = policyLabel(permissionPolicy.getSelectedMode()) +
    (permissionPolicy.isPlanning() ? ' · Planning' : '');
  const [helpQuery, setHelpQuery] = useState<string | null>(null);
  const helpOpen = helpQuery !== null;
  const helpOpening = useRef(false);
  const helpInput = useRef<OceanInputHandler | null>(null);
  const stageCommand = useRef<((command: string) => void) | null>(null);
  const openHelp = useCallback((query = '') => {
    helpOpening.current = true;
    setHelpQuery(query);
  }, []);
  const closeHelp = () => {
    helpOpening.current = false;
    setHelpQuery(null);
  };
  const [statusOpen, setStatusOpen] = useState(false);
  const [statusReport, setStatusReport] = useState<StatusReport>([]);
  const statusInput = useRef<OceanInputHandler | null>(null);
  // Only the newest /status request may publish a report; closing or reopening
  // drops any in-flight credential lookup.
  const statusRequest = useRef(0);
  const closeStatus = () => {
    statusRequest.current++;
    setStatusOpen(false);
  };
  const [mcpOpen, setMcpOpen] = useState(false);
  const mcpInput = useRef<McpPanelInput | null>(null);
  const [skillsOpen, setSkillsOpen] = useState(false);
  const [modelOpen, setModelOpen] = useState(false);
  const [resumeOpen, setResumeOpen] = useState(!!props.initialResumePicker);
  const resumeInput = useRef<OceanInputHandler | null>(null);
  const [permissionsOpen, setPermissionsOpen] = useState(false);
  const recentDenials = useMemo(() => new RecentDenials(), [userId, props.workspace, props.activeSession.session.id]);
  const permissionsInput = useRef<OceanInputHandler | null>(null);
  const modelInput = useRef<OceanInputHandler | null>(null);
  const [, refreshSkills] = useState(0);
  const [commandOutput, setCommandOutput] = useState<string | null>(null);
  const [commandType, setCommandType] = useState<'help' | 'model' | 'skills' | 'tools' | 'mcp' | 'tasks' | 'error' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const exitConfirmation = useExitOnCtrlCD(exit);
  const showExitHint = exitConfirmation.pending !== null;
  const activeAbortController = useRef<AbortController | null>(null);
  const submissionGuard = useRef(new SubmissionGuard()).current;
  const inputQueue = useRef(new InputQueue()).current;
  const queuedInputs = useSyncExternalStore(inputQueue.subscribe,inputQueue.getSnapshot);
  const sessionId = props.activeSession.session.id;
  const queuePaused = inputQueue.getPaused(sessionId);
  const [pendingApprovals, setPendingApprovals] = useState<PendingApproval[]>([]);

  // Subscribe to the approval coordinator so the UI re-renders when a tool
  // needs approval or a decision is made.
  useEffect(() => {
    const sync = () => {
      const pending = props.approvalCoordinator.getPending();
      const now = performance.now();
      setPendingApprovals(pending);
      setMessageView(previous => {
        if (!previous.executionProgress) return previous;
        const executionProgress = pauseExecutionProgress(previous.executionProgress, pending.length > 0, now);
        return executionProgress === previous.executionProgress ? previous : { ...previous, executionProgress };
      });
    };
    sync();
    return props.approvalCoordinator.subscribe(sync);
  }, [props.approvalCoordinator]);
  const pendingApproval = pendingApprovals[0];
  const approvalInput = useRef<ApprovalPromptInput | null>(null);
  const composerInput = useRef<OceanInputHandler | null>(null);
  const composerVoiceCancel = useRef<(() => boolean) | null>(null);
  const voiceEnabledRef = useRef(false);
  const [voiceEnabled, setVoiceEnabled] = useState(false);
  const skillsInput = useRef<OceanInputHandler | null>(null);
  const appInput = useRef<OceanInputHandler>(() => {});

  // 测量整帧高度：输入框据此把真实终端光标放到输入行，
  // 否则中文输入法的预编辑文本和候选词会画在整帧最底部。
  const rootRef = useRef<DOMElement>(null);
  const [frameHeight, setFrameHeight] = useState(0);
  useEffect(() => {
    const element = rootRef.current;
    if (!element) return;
    const { height } = measureElement(element);
    setFrameHeight(prev => (prev === height ? prev : height));
  });

  useEffect(() => {
    const resolved = props.modelRouter.resolveModel(props.modelRouter.getSelection().model ?? undefined);
    setSelectedModel(resolved.id);
  }, []);

  const commitModel = (model: string | null, effort?: ModelEffort) => {
    try {
      props.modelRouter.selectModel(model, effort);
      setContextMetrics(undefined);
      const resolved = props.modelRouter.resolveModel(model ?? undefined);
      setSelectedModel(resolved.id);
      setCommandOutput('✓ Selected model: ' + resolved.id + (effort ? ' · ' + effort + ' effort' : ''));
      setCommandType('model');
    } catch (err) {
      setCommandOutput('✗ ' + (err instanceof Error ? err.message : String(err)));
      setCommandType('error');
    }
  };

  const referenceGitCache=useMemo(()=>new ReferenceGitIndexCache(),[props.workspace,userId]);
  const listReferenceFiles = useCallback(async (onProgress?: (files: string[]) => void, signal?: AbortSignal) => {
    const hooks = LifecycleHooks.load(props.workspace, undefined, props.toolContext.verifyWorkspaceTrust, () => props.modelRouter.getModel());
    const version = permissionPolicy.getPolicyVersion();
    const data = await allowedReferenceTool('glob', { path: '.', pattern: '**/*' }, props.tools, permissionPolicy, hooks, signal);
    const files = Array.isArray(data.files) ? data.files.filter((file: unknown): file is string => typeof file === 'string') : [];
    const filtered = await filterReferenceFiles(props.workspace, files, signal, stage => {
      if (!signal?.aborted && permissionPolicy.getPolicyVersion() === version) onProgress?.(stage);
    },referenceGitCache,async ignorePath=>{
      try{
        const result=await allowedReferenceTool('file_read',{path:ignorePath},props.tools,permissionPolicy,hooks,signal);
        return typeof result.content==='string'&&!result.truncated?result.content:undefined;
      }catch{signal?.throwIfAborted();return undefined;}
    });
    if (permissionPolicy.getPolicyVersion() !== version) return [];
    return filtered;
  }, [props.workspace, props.tools, props.toolContext.verifyWorkspaceTrust, permissionPolicy,referenceGitCache]);

  const listReferenceExtras = useCallback(async (onProgress?: (items: ReferenceExtra[]) => void, signal?: AbortSignal) => {
    props.toolContext.verifyWorkspaceTrust?.();
    const version = permissionPolicy.getPolicyVersion();
    const hooks = LifecycleHooks.load(props.workspace, undefined, props.toolContext.verifyWorkspaceTrust, () => props.modelRouter.getModel());
    const agents = agentReferenceSuggestions(loadSubagents(props.workspace));
    if (!signal?.aborted && permissionPolicy.getPolicyVersion() === version) onProgress?.(agents);
    const resources = await mcpReferenceSuggestions((props.mcpManager.listResourceServers?.() ?? []), async (name, args) => {
      if (permissionPolicy.getPolicyVersion() !== version) throw Error('Permission policy changed during reference discovery.');
      return allowedReferenceTool(name, args, props.tools, permissionPolicy, hooks, signal);
    });
    return !signal?.aborted && permissionPolicy.getPolicyVersion() === version ? [...agents, ...resources] : [];
  }, [props.workspace, props.tools, props.mcpManager, props.toolContext.verifyWorkspaceTrust, permissionPolicy]);

  const listCommandArguments=useCallback(async (command:'/resume'|'/add-dir'|'/remove-dir',signal?:AbortSignal,query='')=>{
    props.toolContext.verifyWorkspaceTrust?.();
    const version=permissionPolicy.getPolicyVersion();
    const safe=(value:string)=>value.replace(/[\x00-\x1f\x7f-\x9f]/g,' ');
    if(command==='/resume'){
      const sessions=await props.sessionStore.list(props.workspace);
      signal?.throwIfAborted();
      if(permissionPolicy.getPolicyVersion()!==version)return [];
      return resumableSessions(sessions, props.activeSession.session.id).map(session=>({value:session.id,label:safe(session.title)+' ('+session.id+')',description:'Resume session'}));
    }
    if(command==='/remove-dir')return [...permissionPolicy.getAdditionalWorkingDirectories().keys()]
      .filter(directory=>safe(directory)===directory).map(directory=>({value:directory,label:directory,description:'Session directory'}));
    // The explicit add-directory picker is a host-only user operation.
    // It does not widen the model's working roots or emit a tool receipt.
    const directories=await getDirectoryCompletions(query,props.workspace,homedir(),signal);
    signal?.throwIfAborted();
    props.toolContext.verifyWorkspaceTrust?.();
    if(permissionPolicy.getPolicyVersion()!==version)return [];
    return directories.filter(directory=>safe(directory.path)===directory.path)
      .map(directory=>({value:directory.path,label:directory.path,description:'Directory'}));
  },[props.workspace,props.sessionStore,props.toolContext.verifyWorkspaceTrust,permissionPolicy]);

  const listMcpCommands = useCallback(async (signal?:AbortSignal) => {
    const servers=props.mcpManager.listPromptServers?.() ?? [];
    if (!servers.length) return [];
    props.toolContext.verifyWorkspaceTrust?.();
    const hooks=LifecycleHooks.load(props.workspace,undefined,props.toolContext.verifyWorkspaceTrust, () => props.modelRouter.getModel());
    return discoverMcpPromptCommands(servers,createMcpPromptReader(props.mcpManager,permissionPolicy,hooks,signal));
  },[props.workspace,props.mcpManager,props.toolContext.verifyWorkspaceTrust,permissionPolicy]);

  const handleSubmit = useCallback(async (input: string, queued?: readonly QueuedInput[]) => {
    const first=queued?.[0];
    const following=queued?.slice(1).map(item=>item.value.trim())??[];
    let trimmed = input.trim();
    if (!trimmed || isThinking || (first && first.sessionId !== props.activeSession.session.id)) return;
    const releaseSubmission = submissionGuard.tryAcquire();
    if (!releaseSubmission) return;
    try {
    if (first && (inputQueue.getPaused(first.sessionId) || inputQueue.peek(item => item.sessionId === first.sessionId) !== first)) return;
    try {
      props.toolContext.verifyWorkspaceTrust?.();
      props.skillAvailability?.refresh(props.workspace, [...permissionPolicy.getAdditionalWorkingDirectories().keys()]);
      refreshSkills(n => n + 1);
    }
    catch (error) {
      if (first) inputQueue.setPaused(first.sessionId,true);
      setError((error as Error).message); return;
    }
    // Only consume after synchronous trust validation. Once consumed,
    // never retry automatically: a failed turn may have durable side effects.
    if (queued && !inputQueue.removeBatch(queued)) return;

    setCommandOutput(null);
    setCommandType(null);
    setError(null);
    try { for(const item of queued??[{value:input}])promptHistory.append(item.value, props.activeSession.session.id); }
    catch { /* history is optional; do not block the submitted command */ }
    setMessageView(previous => createMessageView(previous.messages));

    if (trimmed.toLowerCase() === '/mcp') { setMcpOpen(true); return; }
    if (trimmed.toLowerCase() === '/skills') { setSkillsOpen(true); return; }
    if (/^\/debug\s+diagnose(?:\s|$)/i.test(trimmed)) {
      trimmed = buildDebugPrompt(sessionDiagnosticKey(props.workspace, props.activeSession.session.id), trimmed.replace(/^\/debug\s+diagnose\s*/i, ''));
    }
    const intents = [trimmed, ...following].map(value => planningIntent(value));
    const only = intents.includes('only');
    const review = !only && intents.includes('review');
    if (review && !permissionPolicy.isPlanning() && props.setSessionMode) {
      try {
        const version = permissionPolicy.getPolicyVersion();
        if (permissionPolicy.evaluate('EnterPlanMode', {}) === 'deny') throw Error('Planning denied by policy.');
        permissionPolicy.applyPlanModeTransition('enter', { sessionId: props.activeSession.session.id, policyVersion: version });
      } catch (error) { setError(String(error)); return; }
    }
    if (review) trimmed = trimmed.replace(/^\/plan\s+--review(?:\s+|$)/i, 'Prepare a plan for my approval: ');
    const manualSkill = manualSkillInput(trimmed,props.skills);
    const mcpPrompt = !manualSkill && isMcpPromptCommand(trimmed);
    if (only && /^\/plan\s+(?!open(?:\s|$))/i.test(trimmed)) trimmed = trimmed.replace(/^\/plan\s+/i, 'Plan only: ');
    if (!mcpPrompt && !manualSkill && isCommandInvocation(trimmed)) {
      try {
        const prompt = await handleCommand(trimmed);
        if (!prompt) return;
        trimmed = prompt;
      }
      catch (err) { inputQueue.setPaused(props.activeSession.session.id,true); setCommandOutput(err instanceof Error ? err.message : String(err)); setCommandType('error'); return; }
    }

    const userMsg: ModelMessage = { role: 'user', content: trimmed };
    const followingMessages: ModelMessage[] = following.map(content=>({role:'user',content}));
    const startedAt = performance.now();
    setMessageView(previous => ({ ...previous, messages: [...previous.messages, userMsg,...followingMessages],
      executionProgress: startExecutionProgress(startedAt, props.activeSession.session.plan) }));
    setIsThinking(true);
    setIsWaitingInput(false);
    const abortController = new AbortController();
    activeAbortController.current = abortController;

    try {
      const refreshed = await toAgentToolSet({ ...props.toolContext, onShellProgress: (id, name, progress) => {
        if (activeAbortController.current !== abortController || abortController.signal.aborted) return;
        const now = performance.now();
        setMessageView(previous => applyShellProgress(previous, id, name, progress, now));
      } }, props.mcpManager, props.skills, props.sessionStore);
      for (const name of Object.keys(props.tools)) delete props.tools[name];
      Object.assign(props.tools, refreshed);
      const model = props.modelRouter.getModel();
      const hooks = LifecycleHooks.load(props.workspace, undefined, props.toolContext.verifyWorkspaceTrust, () => props.modelRouter.getModel());
      // Check the submitted prompt before resolving references or dispatching Core.
      for(const text of [trimmed,...following]){
        const submitted = await hooks.run('UserPromptSubmit', { prompt: text }, abortController.signal);
        abortController.signal.throwIfAborted();
        if (submitted.blocked) throw new Error(submitted.reason || 'UserPromptSubmit hook blocked submission.');
      }
      const sessionId = props.activeSession.session.id;
      const referencePolicyVersion = permissionPolicy.getPolicyVersion();
      const readReference: import('./references/contextReferences.js').ReferenceReader = async (name, args) => {
        if (permissionPolicy.getPolicyVersion() !== referencePolicyVersion) throw Error('Permission policy changed during reference resolution.');
        return allowedReferenceTool(name, args, props.tools, permissionPolicy, hooks, abortController.signal);
      };
      const prompt = manualSkill || explicitShellCommand(trimmed) ? trimmed : mcpPrompt
        ? await resolveMcpPromptCommand(trimmed,props.mcpManager.listPromptServers?.() ?? [],createMcpPromptReader(props.mcpManager,permissionPolicy,hooks,abortController.signal))
        : await attachReferences(trimmed, readReference,
        path => resolveExtraReference(path, () => loadSubagents(props.workspace), (props.mcpManager.listResourceServers?.() ?? []), readReference));
      const followingPrompts: (typeof prompt)[]=[];
      for(const text of following){
        followingPrompts.push(await attachReferences(text,readReference,path=>resolveExtraReference(path,()=>loadSubagents(props.workspace),(props.mcpManager.listResourceServers?.()??[]),readReference)));
        abortController.signal.throwIfAborted();
      }
      if (permissionPolicy.getPolicyVersion() !== referencePolicyVersion) throw Error('Permission policy changed during reference resolution.');
      const systemPrompt = props.skillAvailability ? buildSystemPrompt(userId, props.skills, props.workspace, undefined, permissionPolicy) : props.systemPrompt;
      // Show only the resolved attachment summaries. The actual content is
      // retained in the same prompt sent to Core and its durable transcript.
      setMessages(prev => prev.map(message => {
        if(message===userMsg)return {role:'user',content:prompt};
        const index=followingMessages.indexOf(message);
        return index>=0?{role:'user',content:followingPrompts[index]!}:message;
      }));
      const toolApprovals = new Map<string, string>();
      const planFile=props.setSessionMode?await props.sessionStore.openPlanFile(sessionId,props.workspace):undefined;
      const planHost={policy:permissionPolicy,sessionId,currentSessionId:()=>props.activeSession.session.id,signal:abortController.signal,verifyTrust:props.toolContext.verifyWorkspaceTrust};
      const planMode=planFile?createInteractivePlanModeTools({...planHost,planFile}):undefined;
      const questions=createInteractiveAskUserQuestionTool({...planHost,policy:{
        evaluate:(name:string,args?:Record<string,unknown>)=>permissionPolicy.evaluate(name,args),
        getPolicyVersion:()=>permissionPolicy.getPolicyVersion(),
        // Core's AskUserQuestion port still names the selected-mode getter getMode.
        getMode:()=>permissionPolicy.getSelectedMode(),
        getAutoPolicies:()=>permissionPolicy.getAutoPolicies(),
      }});
      const runTools={...(planFile?bindPlanFileTools(props.tools,{...planHost,file:planFile}):props.tools),...planMode?.tools,[AskUserQuestionTool.name]:questions.tool};
      const authorization = createCliToolAuthorization(
        permissionPolicy,
        async context => {
          const bashReview = context.toolName === 'bash' ? inspectBashCommand(context.input as Record<string, unknown>) : undefined;
          const transition=isPlanModeTool(context.toolName);
          const inquiry=context.toolName===AskUserQuestionTool.name;
          if((transition && !planMode)||((transition||inquiry)&&context.skillApprovalContext))return false;
          const version=props.getPolicyVersion(context.toolName);
          const review=context.toolName==='ExitPlanMode'?planMode?.reviewPlan():undefined;
          if(context.toolName==='ExitPlanMode'&&!review?.content.trim())return false;
          const decision = await props.approvalHandler({
            toolName: context.toolName,
            toolCallId: context.invocationId,
            args: review?{plan:review.content,planFilePath:review.path,planReviewDigest:reviewDigest(context.runId,context.invocationId,review.content)}:context.input as Record<string, unknown>,
            approvalReason: bashReview && (bashReview.reason || 'Active permissions require confirmation'),
            sessionApprovalEligible: transition || inquiry ? false : bashReview && bashReview.segments.length > 0,
            sessionId, workspace: props.workspace,
            policyVersion: version,
            skillApprovalContext: context.skillApprovalContext,
            commandGrantEligible: context.commandGrantEligible,
            skillActivationApproval: context.skillActivationApproval,
            permissionSuggestions: context.permissionSuggestions,
            classifierNotice: context.classifierNotice,
            permissionNotice: context.permissionNotice,
            signal: abortController.signal,
          });
          if(inquiry && decision.kind==='approved' && (decision.scope!=='once'||decision.interrupt||decision.updatedInput||decision.persistUpdates||decision.updatedPermissions||!questions.recordAnswer(context,version,decision.inquiryResponse)))return false;
          if(context.toolName==='ExitPlanMode' && decision.planReviewResponse?.status==='dismissed') {
            abortController.abort();
            return false;
          }
          if(transition && decision.kind==='approved' && (decision.scope!=='once'||decision.interrupt||decision.updatedInput||decision.persistUpdates||decision.updatedPermissions||
            (context.toolName==='ExitPlanMode'&&!decision.planReviewResponse)||
            !planMode?.recordApproval(context,version,review,decision.planReviewResponse)))return false;
          if (decision.kind === 'rejected') toolApprovals.set(context.invocationId, 'rejected');
          else if (decision.kind === 'approved' && !decision.interrupt && !decision.updatedInput) toolApprovals.set(context.invocationId, decision.scope || 'once');
          if (decision.kind === 'rejected') recentDenials.record({ invocationId: context.invocationId, toolName: context.toolName, input: context.input, reason: decision.reason ?? 'Denied by user' });
          if (decision.kind === 'approved' && decision.scope === 'permissionUpdates' && decision.persistUpdates && !decision.interrupt && !decision.updatedInput) return { kind: 'permission_update_allow' as const, apply: decision.persistUpdates };
          if (decision.persistUpdates) await decision.persistUpdates();
          if (decision.kind === 'approved' && !decision.interrupt && !decision.updatedInput && decision.scope === 'skill') return { kind: 'skill_activation_allow' as const };
          if (decision.kind === 'approved' && !decision.interrupt && !decision.updatedInput && decision.scope === 'command') return { kind: 'command_allow' as const };
          return decision.kind === 'approved' && !decision.interrupt && !decision.updatedInput;
        },
        runTools,
        event => recentDenials.record(event),
        { classify: createCliClassifier(props.modelRouter, () => permissionPolicy.getClassifierModel()), userRequest: () => typeof prompt === 'string' ? prompt : prompt.filter(part => part.type === 'text').map(part => part.text).join('\n') },
      );
      let stopFeedback: string | undefined;
      // Issue 4: checkpoint capture for /rewind. Strict scope — only
      // file-tool edits link checkpoints; capture failure warns visibly.
      const rewindWarnings: string[] = [];
      // One banner per turn: a later status update replaces it.
      const capture = await beginCliTurnCapture({
        store: createCliRewind({ userId, workspace: props.workspace, additionalDirectories: props.toolContext.commandAdditionalDirectories }),
        sessionId,
        workspace: props.workspace,
        turnIndex: props.activeSession.session.messages
          .filter(message => message.role === 'user').length,
        prompt: trimmed,
        followingPrompts: following,
        onWarning: message => {
          rewindWarnings.splice(0, rewindWarnings.length, message);
          setCommandOutput(message);
          setCommandType('error');
        },
      });
      try {
      await runOceanCoreLocal({
        maxSteps: INTERACTIVE_MODEL_TURN_LIMIT,
        sessionStore: props.sessionStore,
        sessionId, prompt, followingPrompts, workspace: props.workspace,
        planning: only || (review && !props.setSessionMode) ? 'only' : permissionPolicy.isPlanning() ? 'review' : undefined,
        model, tools: runTools, skills: props.skills,
        systemPrompt: !only && permissionPolicy.isPlanning() && planFile
          ? systemPrompt + '\nCurrent private plan file: ' + planFile.path : systemPrompt,
        authorization, reportPolicyDenials: true, streaming: true, signal: abortController.signal,
        recordedToolApproval: id => toolApprovals.get(id),
        delegation: { approvalHandler: props.approvalHandler }, agentMcpHost: createAgentMcpHost(props.toolContext, props.sessionStore),
        completion: {
          verify: async (_, text) => {
            if (!text.trim()) return [];
            const stop = await hooks.run('Stop', { last_assistant_message: text }, abortController.signal);
            if (stop.blocked) {
              stopFeedback = stop.reason || 'Continue working before stopping.';
              return [];
            }
            return ['Stop hook accepted'];
          },
          onIncomplete: async () => stopFeedback
            ? { role: 'user', content: `Stop hook feedback: ${stopFeedback}` }
            : undefined,
        },
        prepareContext: async (request, _signal, reservation) => {
          await props.modelRouter.refreshModelCapabilities();
          _signal?.throwIfAborted();
          return compactContext([...request], {
          hooks, sessionId, reactive: reservation?.reactive, activePromptBatch: reservation?.activePromptBatch,
          microcompact: { mainThread: true },
          boundary: request.at(-1)?.role === 'tool' ? 'any' : 'user',
          model, ...props.modelRouter.getCompactionOptions(), systemPrompt: reservation?.systemPrompt ?? systemPrompt, signal: abortController.signal,
          reservedMessages: reservation?.historicalData, projectToolBatches: reservation?.projectToolBatches, scope: sessionId, previous: props.activeSession.session.compaction,
          usage: props.activeSession.session.usage,
          providerContextEstimate: reservation?.providerContextEstimate,
          onCommittedCompaction: reservation?.onCommittedCompaction,
          sessionMemory: sessionMemoryEnabled() ? props.activeSession.session.sessionMemory : undefined,
          onMetrics: metrics => setContextMetrics({ sessionId, modelId: props.modelRouter.resolveModel(props.modelRouter.getSelection().model ?? undefined).id, metrics }),
          persist: async snapshot => {
            props.activeSession.session = await props.sessionStore.saveCompaction(sessionId, props.workspace, snapshot);
          },
          });
        },
        beforeToolUse: async (name, input, callId) => {
          const verdict = await hooks.run('PreToolUse', {
            tool_name: name, tool_input: input, tool_use_id: callId,
          }, abortController.signal);
          return verdict.blocked ? verdict.reason || 'PreToolUse hook blocked execution.' : undefined;
        },
        afterToolUse: async (name, input, callId, output) => {
          const verdict = await hooks.run('PostToolUse', {
            tool_name: name, tool_input: input, tool_use_id: callId, tool_response: output,
          }, abortController.signal);
          return verdict.blocked ? { result: output, hookFeedback: verdict.reason } : output;
        },
        onToolFailure: async (name, input, callId, error) => {
          await hooks.run('ToolUseFailure', {
            tool_name: name, tool_input: input, tool_use_id: callId, error: String(error),
          }, abortController.signal);
        },
        onStreamEvent: event => {
          const now = performance.now();
          setMessageView(previous => applyContentStreamEvent(previous, event, now));
        },
        onAssistantMessage: message => setMessageView(previous => acceptAssistantMessage(previous, message)),
        onTranscript: transcript => setMessageView(previous => acceptTranscript(previous, transcript)),
        onToolCall: (toolName, args, id) => {
          capture.onToolCall(toolName, args, id);
          const now = performance.now();
          setMessageView(previous => ({
            ...previous, streamMode: 'tool-use', toolCalls: [...previous.toolCalls, { id, name: toolName, args }],
            executionProgress: markExecutionActivity(previous.executionProgress, now),
          }));
        },
        onToolResult: (toolName, toolResult, id) => {
          capture.onToolResult(toolName, toolResult, id);
          const now = performance.now();
          setMessageView(previous => ({ ...acceptToolResult(previous, { id, name: toolName, result: toolResult }),
            executionProgress: observeExecutionToolResult(previous.executionProgress, toolName, toolResult, now) }));
        },
      });
      } finally {
        await capture.finish();
      }
      const persisted = await props.sessionStore.load(sessionId, props.workspace);
      if (!persisted) throw new Error('Shared Agent Core completed without a persisted session');
      props.activeSession.session = persisted;
      setMessageView(previous => acceptTranscript(previous, persisted.messages));
      if (sessionMemoryEnabled()) props.activeSession.session = await maybeExtractSessionMemory({
        store: props.sessionStore, session: persisted, model, ...props.modelRouter.getCompactionOptions(), systemPrompt,
        signal: abortController.signal, verifyTrust: props.toolContext.verifyWorkspaceTrust,
      });
      // 2.7: upload only when this session explicitly opted into sync.
      const syncWarning = await maybeSyncCliSession(props.sessionStore, props.workspace, sessionId);
      if (rewindWarnings.length > 0) {
        setCommandOutput([...rewindWarnings, syncWarning].filter(Boolean).join('\n'));
        setCommandType('error');
      } else if (syncWarning) setCommandOutput(syncWarning);
      else props.activeSession.session = await props.sessionStore.load(sessionId, props.workspace) ?? props.activeSession.session;
    } catch (err: any) {
      inputQueue.setPaused(props.activeSession.session.id,true);
      const saved = await props.sessionStore.loadPersisted(props.activeSession.session.id, props.workspace).catch(() => undefined);
      if (saved) props.activeSession.session = saved;
      setMessageView(previous => failMessageView(previous, saved?.messages));
      setError(abortController.signal.aborted ? 'Stopped current turn.' : (err.message || 'Unknown error occurred'));
    } finally {
      if (activeAbortController.current === abortController) activeAbortController.current = null;
      setIsThinking(false);
      setIsWaitingInput(true);
    }
    } catch (err) {
      inputQueue.setPaused(props.activeSession.session.id,true);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      releaseSubmission();
    }
  }, [isThinking, messages, selectedModel, props, userId, promptHistory, recentDenials, submissionGuard, inputQueue]);

  const submitPrompt = useCallback((input: string) => {
    if (!input.trim()) return;
    // Always enter through the same queue so an idle submission cannot
    // overtake an earlier item or be lost in the React render gap.
    inputQueue.enqueue(input,props.activeSession.session.id);
  },[inputQueue,props.activeSession]);
  const executeQueuedInput=useCallback(async (items:readonly QueuedInput[])=>{
    // Recheck synchronous UI/approval owners, not just rendered state.
    if(helpOpening.current || approvalInput.current || props.approvalCoordinator.getPending().length ||
      statusInput.current || mcpInput.current || skillsInput.current || modelInput.current || permissionsInput.current || resumeInput.current)return;
    if(items[0])await handleSubmit(items[0].value,items);
  },[handleSubmit,props.approvalCoordinator]);
  useQueueProcessor({queue:inputQueue,guard:submissionGuard,sessionId,
    blocked:isThinking || !!pendingApproval || transcriptOpen || helpOpen || statusOpen || mcpOpen || skillsOpen || modelOpen || permissionsOpen || resumeOpen,
    executeQueuedInput});

  const resumeSession = async (argument: string) => {
    props.toolContext.verifyWorkspaceTrust?.();
    const target = props.requestWorktreeResume ? await relatedResumeTarget(props.sessionStore, props.workspace, argument) : undefined;
    if (target) {
      props.toolContext.verifyWorkspaceTrust?.();
      props.requestWorktreeResume?.(target);
      exit();
      return;
    }
    const next = await resolveResumeSession(props.sessionStore, props.workspace, argument);
    props.toolContext.verifyWorkspaceTrust?.();
    await props.sessionStore.bindPermissionState(next);
    if (next.id !== props.activeSession.session.id) {
      await props.sessionLifecycle?.end(props.activeSession.session.id, 'resume');
      props.activeSession.session = next;
      await props.sessionLifecycle?.start(next.id, 'resume');
    } else {
      props.activeSession.session = next;
    }
    props.skillAvailability?.refresh(props.workspace, [...permissionPolicy.getAdditionalWorkingDirectories().keys()]);
    refreshSkills(n => n + 1);
    setMessageView(createMessageView(next.messages));
    setCommandOutput('Resumed ' + safeSessionText(next.title));
    setCommandType('help');
  };

  // Live values the /status panel reports. The memo keeps the memoized command
  // handler reading current state instead of the render that created it.
  const statusBase = useMemo(() => ({
    userId,
    identity: displayName,
    workspace: props.workspace,
    model: selectedModel,
    effort: props.modelRouter.getSelection().effort,
    permissionMode,
    sessionId: props.activeSession.session.id,
    sessionTitle: props.activeSession.session.title,
    messageCount: messages.length,
    queuedInputs: queuedInputs.filter(item => item.sessionId === props.activeSession.session.id).length,
    skillsCount: props.skills.length,
    voiceEnabled,
    mcp: mcpServerSummary(props.mcpManager),
    version: CLI_VERSION,
    node: process.version,
    platform: `${process.platform} ${process.arch}`,
  }), [userId, displayName, props.workspace, props.activeSession.session, props.skills, props.mcpManager,
    selectedModel, permissionMode, messages.length, queuedInputs, voiceEnabled]);

  const handleCommand = useCallback(async (cmd: string) => {
    const parts = cmd.slice(1).trim().split(/\s+/);
    const command = (builtinCommandName('/' + parts[0]) ?? '/' + parts[0].toLowerCase()).slice(1);
    const args = cmd.trim().slice(parts[0].length+1).trim();

    switch (command) {
      case 'help':
        openHelp(args);
        break;

      case 'debug':
        setCommandOutput(/^open(?:\s|$)/i.test(args)
          ? await openDiagnosticFile(args.slice(4).trim(), getDebugLogPath())
          : diagnosticCommand(args, sessionDiagnosticKey(props.workspace, props.activeSession.session.id)));
        setCommandType('help');
        break;

      case 'export':
        setCommandOutput(exportConversation(props.activeSession.session.messages, args));
        setCommandType('help');
        break;

      case 'voice': {
        const enabled = !voiceEnabledRef.current;
        voiceEnabledRef.current = enabled;
        setVoiceEnabled(enabled);
        setCommandOutput(enabled ? 'Voice mode enabled. Hold Space to speak; release to transcribe. Esc cancels.' : 'Voice mode disabled.');
        setCommandType('help');
        break;
      }

      case 'login':
        if (process.env.OCEAN_API_KEY) {
          setCommandOutput('OCEAN_API_KEY is set; unset it before changing the saved login.');
          setCommandType('error');
        } else if (props.requestLogin) {
          setIsWaitingInput(false);
          props.requestLogin();
          exit();
        } else {
          setCommandOutput('Login is unavailable in this host.');
          setCommandType('error');
        }
        break;

      case 'logout':
        if (process.env.OCEAN_API_KEY) {
          setCommandOutput(LOGOUT_ENV_KEY_MESSAGE);
          setCommandType('error');
        } else if (await removeCredentials()) {
          props.requestLogout();
          exit();
        } else {
          setCommandOutput('! Already logged out.');
        }
        break;

      case 'status': {
        const request = ++statusRequest.current;
        // Publish immediately so the panel opens while the account facts resolve.
        const pending = { ...statusBase, login: 'checking' as const };
        setStatusReport(buildStatusReport(pending));
        setStatusOpen(true);
        const key = await resolveApiKey();
        if (request !== statusRequest.current) break;
        if (!key) {
          setStatusReport(buildStatusReport({ ...pending, login: 'logged-out' }));
          break;
        }
        const identity = displayName || await getAutoUserId();
        if (request !== statusRequest.current) break;
        setStatusReport(buildStatusReport({ ...pending, login: 'logged-in', identity,
          credential: process.env.OCEAN_API_KEY ? 'OCEAN_API_KEY' : 'Saved credentials' }));
        break;
      }

      case 'clear': {
        setContextMetrics(undefined);
        const id = props.activeSession.session.id;
        await props.sessionLifecycle?.end(id, 'clear');
        props.activeSession.session = await props.sessionStore.save(id, props.workspace, [], { resetPlanFile: true });
        await props.sessionStore.bindPermissionState(props.activeSession.session);
        setMessages([]);
        await props.sessionLifecycle?.start(id, 'clear');
        // A synced session must not keep the cleared copy on the Gateway.
        const clearSyncWarning = await maybeSyncCliSession(props.sessionStore, props.workspace, id);
        setCommandOutput(clearSyncWarning ?? 'Conversation cleared');
        setCommandType('help');
        break;
      }

      case 'new': {
        setContextMetrics(undefined);
        const next = props.sessionStore.createDraft(props.workspace);
        await props.sessionStore.bindPermissionState(next);
        await props.sessionLifecycle?.end(props.activeSession.session.id, 'other');
        props.activeSession.session = next;
        await props.sessionLifecycle?.start(next.id, 'startup');
        props.skillAvailability?.refresh(props.workspace, [...permissionPolicy.getAdditionalWorkingDirectories().keys()]);
        refreshSkills(n => n + 1);
        setMessages([]);
        setCommandOutput(`Started session ${props.activeSession.session.id}`);
        setCommandType('help');
        break;
      }

      case 'compact': {
        const controller = new AbortController();
        activeAbortController.current = controller;
        const startedAt = performance.now();
        setMessageView(previous => ({ ...previous, executionProgress: startExecutionProgress(startedAt) }));
        setIsThinking(true); setIsWaitingInput(false);
        try {
          await props.modelRouter.refreshModelCapabilities();
          controller.signal.throwIfAborted();
          const result = await manualCompactSession({ store: props.sessionStore, workspace: props.workspace,
            id: props.activeSession.session.id, model: props.modelRouter.getModel(), ...props.modelRouter.getCompactionOptions(),
            systemPrompt: buildSystemPrompt(userId, props.skills, props.workspace, undefined, permissionPolicy),
            hooks: LifecycleHooks.load(props.workspace, undefined, props.toolContext.verifyWorkspaceTrust, () => props.modelRouter.getModel()),
            verifyTrust: props.toolContext.verifyWorkspaceTrust, instructions: args, signal: controller.signal });
          props.activeSession.session = result.session;
          setContextMetrics(undefined);
          setCommandOutput('Compacted conversation (' + result.before + ' → ' + result.after + ' tokens estimated). Original history retained.');
          setCommandType('help');
        } finally {
          if (activeAbortController.current === controller) activeAbortController.current = null;
          setIsThinking(false); setIsWaitingInput(true);
        }
        break;
      }
      case 'resume': {
        if (!args) setResumeOpen(true);
        else await resumeSession(args);
        break;
      }

      case 'plan': {
        if (!props.setSessionMode) throw new Error('Plan mode is unavailable in this host.');
        const id = props.activeSession.session.id;
        const file = await props.sessionStore.openPlanFile(id, props.workspace);
        const result = await executePlanCommand({
          args, file, policy: permissionPolicy, sessionId: id,
          verify: () => {
            props.toolContext.verifyWorkspaceTrust?.();
            if (props.activeSession.session.id !== id) throw new Error('Planning session changed.');
          },
        });
        setCommandOutput(result.message);
        setCommandType('help');
        return result.prompt;
      }

      case 'tasks': {
        const session = await props.sessionStore.load(props.activeSession.session.id, props.workspace);
        setCommandOutput(formatTodoState(session.plan));
        setCommandType('tasks');
        break;
      }

      case 'rewind': {
        const result = await runCliRewindCommand({
          store: createCliRewind({ userId, workspace: props.workspace, additionalDirectories: props.toolContext.commandAdditionalDirectories }),
          sessionStore: props.sessionStore,
          workspace: props.workspace,
          sessionId: props.activeSession.session.id,
          args,
        });
        let message = result.message;
        if (result.session) {
          props.activeSession.session = result.session;
          setContextMetrics(undefined);
          setMessageView(createMessageView(result.session.messages));
          const syncWarning = await maybeSyncCliSession(
            props.sessionStore, props.workspace, result.session.id);
          if (syncWarning) message += '\n' + syncWarning;
          else props.activeSession.session = await props.sessionStore.load(
            result.session.id, props.workspace) ?? result.session;
        }
        setCommandOutput(message);
        setCommandType('help');
        break;
      }

      case 'sync': {
        const result = await runCliSyncCommand(
          props.sessionStore, props.workspace, props.activeSession.session.id, args,
        );
        props.activeSession.session = result.session;
        setCommandOutput(result.message);
        setCommandType('help');
        break;
      }

      case 'add-dir':
      case 'remove-dir': {
        try {
          if (!args.trim()) throw new Error('Provide a directory path.');
          const directory = command === 'add-dir'
            ? resolveWorkingDirectory(args,props.workspace,homedir())
            : path.resolve(props.workspace,args);
          permissionPolicy.applySessionUpdates([{ type: command === 'add-dir' ? 'addDirectories' : 'removeDirectories', destination: 'session', directories: [directory] }]);
          const directories = [...permissionPolicy.getAdditionalWorkingDirectories().keys()];
          props.skillAvailability?.refresh(props.workspace, directories);
          refreshSkills(n => n + 1);
          setCommandOutput('Session working directories: ' + (directories.join(', ') || '(none)'));
          setCommandType('help');
        } catch (error) {
          setCommandOutput((error as Error).message);
          setCommandType('error');
        }
        break;
      }
      case 'permissions':
      case 'mode': {
        // Keep existing explicit /permissions <mode> compatibility.
        if (command === 'permissions' && !args) { setPermissionsOpen(true); break; }
        const policy = permissionPolicy;
        const modes = interactionModes;
        const choice = selectedPolicy(args ?? '');
        if (!args) {
          setCommandOutput(`Permission mode: ${policyLabel(policy.getSelectedMode())}\nAvailable: ${modes.join(', ')}`);
          setCommandType('help');
        } else if (!choice) {
          setCommandOutput(`Unknown mode: ${args}. Available: ${modes.join(', ')}`);
          setCommandType('error');
        } else {
          try {
            const next = choice;
            if (props.setSessionMode) props.setSessionMode(next);
            else if (next === 'bypass' || policy.getSelectedMode() === 'bypass') {
              policy.applySessionUpdates([{ type: 'setMode', mode: next, destination: 'session' }]);
            } else await policy.setWorkspaceMode(next);
            setCommandOutput(`Permission mode: ${policyLabel(policy.getSelectedMode())}`);
            setCommandType('help');
          } catch (err: any) {
            setCommandOutput(`Could not change permission mode: ${err.message}`);
            setCommandType('error');
          }
        }
        break;
      }

      case 'model':
        if (args) commitModel(args === 'default' ? null : args);
        else setModelOpen(true);
        break;

      case 'skills':
        setSkillsOpen(true);
        break;

      case 'tools':
        setCommandOutput(formatToolList(props.tools));
        setCommandType('tools');
        break;

      case 'mcp':
        setMcpOpen(true);
        break;

      case 'exit':
      case 'quit':
        exit();
        break;

      default:
        setCommandOutput(`Unknown command: /${command}. Type /help for available commands.`);
        setCommandType('error');
    }
  }, [props, displayName, permissionPolicy, exit, openHelp, statusBase]);

  const {stdout} = useTerminalStdout();
  const {stdin} = useStdin();
  const liveChat = !statusOpen && !pendingApproval && !transcript && !helpOpen && !skillsOpen && !mcpOpen && !modelOpen && !permissionsOpen && !resumeOpen;
  const fixed = liveChat && !!stdout.isTTY && process.env.INK_SCREEN_READER !== 'true'
    && !/^(1|true|yes|on)$/i.test(process.env.OCEAN_CLI_ACCESSIBILITY ?? '');
  const wheel = fixed && 'isTTY' in stdin && stdin.isTTY === true && process.env.TERM !== 'dumb';
  useEffect(() => {
    if (!wheel) return;
    const restore = () => { if (stdout.writable) stdout.write('\x1b[?1000l\x1b[?1006l'); };
    stdout.write('\x1b[?1006h\x1b[?1000h');
    process.once('exit', restore);
    return () => { process.off('exit', restore); restore(); };
  }, [wheel, stdout]);

  useMouseReports(wheel, up => {
    handleHistoryScroll('', {wheelUp:up, wheelDown:!up} as Parameters<typeof handleHistoryScroll>[1]);
  });
  const handleAppInput: OceanInputHandler = (input, key) => {
    if (routeMouseReport(input, () => {})) return;
    const approvals = props.approvalCoordinator.getPending();
    if (key.shift && key.tab && approvals.length === 1 && props.setSessionMode &&
        approvals[0]?.request.toolName === 'ExitPlanMode' &&
        typeof approvals[0].request.args.planReviewDigest === 'string' &&
        approvals[0].request.sessionId === props.activeSession.session.id && permissionPolicy.isPlanning()) {
      const selected = permissionPolicy.getSelectedMode();
      try {
        // This changes only the selected permission mode; the review remains pending.
        props.setSessionMode(selected === 'manual' ? 'auto' : 'manual');
        setCommandOutput(`Permission mode: ${policyLabel(permissionPolicy.getSelectedMode())}`);
        setCommandType('help');
      } catch (error) { setCommandOutput(String(error)); setCommandType('error'); }
      return;
    }
    if (approvalInput.current || approvals.length) {
      if (key.ctrl && input === 'c') {
        inputQueue.setPaused(props.activeSession.session.id,true);
        activeAbortController.current?.abort(new Error('Stopped by user'));
      }
      else approvalInput.current?.(input, key);
      return;
    }
    if (transcript) { transcriptInput.current?.(input, key); return; }
    if (helpOpen || helpOpening.current) { helpInput.current?.(input, key); return; }
    if (statusInput.current) { statusInput.current(input, key); return; }
    if (mcpInput.current) { mcpInput.current(input, key); return; }
    if (skillsInput.current) { skillsInput.current(input, key); return; }
    if (modelInput.current) { modelInput.current(input, key); return; }
    if (permissionsInput.current) { permissionsInput.current(input, key); return; }
    if (resumeInput.current) { resumeInput.current(input, key); return; }
    if (statusOpen || mcpOpen || skillsOpen || modelOpen || permissionsOpen || resumeOpen) return;
    if (key.ctrl && input === 'o') { setHistorySession(undefined); setTranscriptOpen(true); return; }
    if ((fixed || browsingHistory) && handleHistoryScroll(input,key)) return;
    if (fixed && key.return) historyScroll.current?.scrollToBottom();
    if (key.pageUp && (messages.length > 0 || streamingText || currentToolCalls.length > 0 || pendingAssistant || uncommittedReply)) {
      setHistorySession(props.activeSession.session.id);return;
    }
    // Ordinary composer input returns to live output without losing the key.
    // Approval and modal routing above retain precedence.
    if (browsingHistory) setHistorySession(undefined);
    if (key.shift && key.tab && !isThinking && !submissionGuard.isActive && props.setSessionMode) {
      const current = permissionPolicy.getSelectedMode();
      const next = current === 'manual' ? 'auto' : current === 'auto' ? 'bypass' : 'manual';
      try {
        props.setSessionMode(next);
        setCommandOutput(`Permission mode: ${policyLabel(permissionPolicy.getSelectedMode())}`);
        setCommandType('help');
      }catch(error){setCommandOutput(String(error));setCommandType('error');}
      return;
    }
    if (key.escape && isThinking) {
      inputQueue.setPaused(props.activeSession.session.id,true);
      activeAbortController.current?.abort(new Error('Stopped by user'));
      return;
    }
    if (input === 'g' && key.ctrl && inputQueue.getSnapshot().some(item=>item.sessionId===props.activeSession.session.id)) {
      inputQueue.setPaused(props.activeSession.session.id,!inputQueue.getPaused(props.activeSession.session.id));
      return;
    }
    if (input === 'c' && key.ctrl && composerVoiceCancel.current?.()) return;
    if (input === 'c' && key.ctrl) {
      exitConfirmation.press('Ctrl-C');
      return;
    }
    composerInput.current?.(input, key);
  };
  // Stable subscription; modal and composer never receive the same event.
  useLayoutEffect(() => { appInput.current = handleAppInput; }, [handleAppInput]);
  useInput(useCallback<OceanInputHandler>((input, key) => appInput.current(input, key), []));

  return (
    <Box ref={rootRef} flexDirection="column" width="100%" height={fixed ? Math.max(1,terminalSize.rows-1) : undefined}>
      <Box flexShrink={0} flexDirection="column">
        <DiagnosticHeader enabled={fixed} {...terminalSize}>
          <StatusBar
            userId={userId}
            displayName={displayName}
            workspace={props.workspace}
            model={selectedModel}
            permissionMode={permissionMode}
            skills={props.skills}
          />
        </DiagnosticHeader>
      </Box>

      {(!transcript || pendingApproval) && !helpOpen && !statusOpen && !mcpOpen && !skillsOpen && !modelOpen && !permissionsOpen && !resumeOpen && <Messages
        key={props.activeSession.session.id}
        messages={messages}
        streamingText={streamingText}
        pendingAssistant={pendingAssistant}
        uncommittedReply={uncommittedReply}
        isThinking={isThinking && !pendingApproval}
        toolCalls={currentToolCalls}
        toolResults={currentToolResults}
        shellProgress={messageView.shellProgress}
        approvalCallId={pendingApproval?.request.toolCallId}
        commandOutput={commandOutput}
        commandType={commandType}
        error={error}
        historyViewport={(fixed || browsingHistory)&&!pendingApproval?{initialPageUp:!fixed,height:fixed ? terminalSize.rows : historyHeight,scrollRef:historyScroll}:undefined}
      />}

      <Box flexShrink={0} flexDirection="column">
      <RunStatus active={isThinking && !pendingApproval && !transcript && !helpOpen && !statusOpen && !skillsOpen && !mcpOpen && !modelOpen && !permissionsOpen && !resumeOpen}
        mode={messageView.streamMode} streamingText={streamingText} progress={messageView.executionProgress}
        hasActiveTools={currentToolCalls.some(call => !currentToolResults.some(result => result.id === call.id && result.name === call.name))} />

      {pendingApproval && (
        <ApprovalPrompt
          key={pendingApproval.id}
          inputRouter={approvalInput}
          pending={pendingApproval}
          onDecide={(id, decision) => props.approvalCoordinator.decide(id, decision)}
        />
      )}

      {transcript && <Box display={pendingApproval ? 'none' : 'flex'}>
        <TranscriptPanel entries={transcript} inputRouter={transcriptInput}
          active={!pendingApproval} onClose={() => setTranscriptOpen(false)} />
      </Box>}

      {helpQuery !== null && <Box display={pendingApproval ? 'none' : 'flex'}>
        <HelpPanel initialQuery={helpQuery} skills={userSkillCommands(props.skills)} listMcpCommands={listMcpCommands}
          usage={commandUsage} active={!pendingApproval} inputRouter={helpInput} onClose={closeHelp}
          onSelect={command => { stageCommand.current?.(command); closeHelp(); }} />
      </Box>}
      {statusOpen && <Box display={pendingApproval ? 'none' : 'flex'}>
        <StatusPanel report={statusReport} active={!pendingApproval} inputRouter={statusInput} onClose={closeStatus} />
      </Box>}
      {mcpOpen && <McpPanel manager={props.mcpManager} inputRouter={mcpInput} onClose={() => setMcpOpen(false)} />}
      {skillsOpen && <SkillsPanel inputRouter={skillsInput} skills={props.skillAvailability?.catalog ?? props.skills}
        enabled={skill => props.skills.includes(skill)}
        onToggle={skill => {
          try { props.toolContext.verifyWorkspaceTrust?.(); props.skillAvailability?.toggle(skill); refreshSkills(n => n + 1); }
          catch (err) { setError(String(err)); }
        }} onClose={() => setSkillsOpen(false)} />}
      {modelOpen && <ModelPicker router={props.modelRouter} inputRouter={modelInput}
        onSelect={(model, effort) => { commitModel(model, effort); setModelOpen(false); }}
        onCancel={() => { setCommandOutput('Kept model as ' + selectedModel); setCommandType('model'); setModelOpen(false); }} />}
      {permissionsOpen && <PermissionRuleList policy={permissionPolicy} workspace={props.workspace} sessionId={props.activeSession.session.id}
        inputRouter={permissionsInput} onClose={changes => { setPermissionsOpen(false); setCommandOutput(changes?.length ? changes.join('\n') : 'Permissions dialog dismissed'); setCommandType('help'); }} denials={recentDenials.list()}
        onRetry={entries => { setPermissionsOpen(false); submitPrompt('Please reconsider these previously denied tool operations only if still necessary. Re-evaluate all current permissions and ask for approval where required. Do not bypass any restriction. Operations: ' + JSON.stringify(entries.map(entry => ({ tool: entry.toolName, command: entry.retryCommand })))); }}
        onChange={() => { props.skillAvailability?.refresh(props.workspace, [...permissionPolicy.getAdditionalWorkingDirectories().keys()]); refreshSkills(n => n + 1); }} />}
      {resumeOpen && <ResumePicker store={props.sessionStore} workspace={props.workspace}
        currentId={props.activeSession.session.id} verifyTrust={props.toolContext.verifyWorkspaceTrust}
        inputRouter={resumeInput} onCancel={() => { setResumeOpen(false); setCommandOutput('Resume cancelled'); setCommandType('help'); }}
        onWorktreeSelect={props.requestWorktreeResume ? async (id, workspace) => {
          const release = submissionGuard.tryAcquire();
          if (!release) throw new Error('Another submission is active.');
          try {
            props.toolContext.verifyWorkspaceTrust?.();
            const target = await relatedResumeTarget(props.sessionStore, props.workspace, id);
            if (!target || target.workspace !== workspace) throw new Error('The selected worktree changed.');
            props.toolContext.verifyWorkspaceTrust?.();
            props.requestWorktreeResume?.(target);
            exit();
          } finally { release(); }
        } : undefined}
        onSelect={async id => {
          const release = submissionGuard.tryAcquire();
          if (!release) throw new Error('Another submission is active.');
          try { await resumeSession(id); setResumeOpen(false); }
          finally { release(); }
        }} />}
      <Box display={pendingApproval || transcript || helpOpen || statusOpen || skillsOpen || mcpOpen || modelOpen || permissionsOpen || resumeOpen ? 'none' : 'flex'} flexDirection="column">
      {!isThinking && contextMetrics?.sessionId === props.activeSession.session.id && contextMetrics.modelId === selectedModel && <ContextWarning metrics={contextMetrics.metrics} />}
      <QueuedInputPreview entries={queuedInputs} sessionId={sessionId} paused={queuePaused} />
      <MessageInput
        key={userId + ':' + props.activeSession.session.id}
        loadHistory={() => promptHistory.forSession(props.activeSession.session.id, messages.flatMap(message => {
          if (message.role !== 'user') return [];
          const text = referencePromptForHistory(message.content);
          return text ? [text] : [];
        }))}
        loadSearchHistory={() => [
          ...promptHistory.recent().map(entry => entry.display),
          ...messages.flatMap(message => message.role === 'user' ? [referencePromptForHistory(message.content)] : []).reverse(),
        ].filter(Boolean)}
        isWaiting={isWaitingInput}
        isThinking={isThinking}
        onSubmit={submitPrompt}
        onRecallQueuedInput={() => inputQueue.recall(props.activeSession.session.id)?.value}
        queueWhileBusy
        onEmptyCtrlD={exit}
        listReferenceFiles={listReferenceFiles}
        listReferenceExtras={listReferenceExtras}
        skillCommands={userSkillCommands(props.skills)}
        commandUsage={commandUsage}
        listMcpCommands={listMcpCommands}
        listCommandArguments={listCommandArguments}
        frameHeight={frameHeight}
        rowsBelowInput={showExitHint ? 1 : 0}
        isActive={!pendingApproval && !transcript && !helpOpen && !statusOpen && !skillsOpen && !mcpOpen && !modelOpen && !permissionsOpen && !resumeOpen}
        inputRouter={composerInput}
        stageCommandRef={stageCommand}
        onOpenHelp={openHelp}
        voiceCancelRef={composerVoiceCancel}
        voiceEnabled={voiceEnabled}
      />

      </Box>
      {showExitHint && (
        <Box marginLeft={3}>
          <Text color={cliColors.muted}>Press Ctrl-C again to exit</Text>
        </Box>
      )}
      </Box>
    </Box>
  );
}

/** MCP availability for /status; a broken configuration must not break the panel. */
function mcpServerSummary(manager: McpClientManager) {
  try {
    const servers = manager.getServerStatuses();
    return { connected: servers.filter(server => server.status === 'connected').length, total: servers.length };
  } catch { return { connected: 0, total: 0 }; }
}

/**
 * Resolve the logged-in user's display name from Gateway.
 * Falls back to undefined so the caller can show the local user id.
 */
async function resolveDisplayName(apiKey: string | null): Promise<string | undefined> {
  if (!apiKey) return undefined;
  try {
    const gatewayUrl = process.env.OCEAN_GATEWAY_URL || 'http://localhost:3000';
    const response = await fetch(`${gatewayUrl}/api/user/profile`, {
      headers: { Authorization: `Bearer ${apiKey}`, 'x-api-key': apiKey },
      signal: AbortSignal.timeout(2000),
    });
    if (!response.ok) return undefined;
    const data = await response.json() as { profile?: { name?: string; workId?: string } };
    return data.profile?.name?.trim() || data.profile?.workId || undefined;
  } catch {
    return undefined;
  }
}

/**
 * Initialize and render the Ink app
 */
type InkAppOptions = { modelId?: string; userId: string; workspace: string; continueSession?: boolean; resume?: string; resumePicker?: boolean; newSessionId?: string; forkSession?: boolean; commandAdditionalDirectories?: readonly string[]; worktreeSource?: string };
type InkSessionExit = { action: 'login'; previousId?: string; modelId?: string } | { action: 'logout' | 'exit' } | { action: 'worktree'; target: WorktreeResumeTarget; previousId?: string };

export async function runInkApp(options: InkAppOptions) {
  let next = options;
  for (;;) {
    let result: InkSessionExit;
    try { result = await runInkSession(next); }
    catch (error) {
      // A declined or invalid destination never inherits the previous Host.
      // The existing source conversation remains on disk and can be reopened.
      if (!next.worktreeSource) throw error;
      process.stderr.write('Unable to resume worktree: ' + safeSessionText(String(error)) + '\n');
      return;
    }
    if (result.action === 'worktree') {
      const { target } = result;
      // The previous Host has already ended its lifecycle and disconnected MCP.
      // Do not carry its approval coordinator, temporary directory grants or modes.
      next = { userId: next.userId, workspace: target.workspace, resume: target.id, worktreeSource: target.sourceWorkspace };
      continue;
    }
    if (result.action !== 'login') return;
    // Release the old Ink host before using the same authentication entrypoint
    // as ocean login. A changed identity starts a fresh conversation.
    let cancelled = false;
    const authenticated = await ensureAuth(process.env.OCEAN_GATEWAY_URL || 'http://localhost:3000', true, () => { cancelled = true; });
    if (!authenticated) {
      if (!cancelled || !await resolveApiKey()) return;
      // Cancellation did not replace credentials. Reopen the original
      // durable conversation using the normal trusted Host entry.
      next = { userId: next.userId, workspace: next.workspace, resume: result.previousId,
        modelId: result.modelId, commandAdditionalDirectories: next.commandAdditionalDirectories };
      continue;
    }
    next = { userId: await getAutoUserId(), workspace: next.workspace, commandAdditionalDirectories: next.commandAdditionalDirectories };
  }
}

async function runInkSession(options: InkAppOptions): Promise<InkSessionExit> {
  // Direct native Host entry owns consent before any project initialization.
  const verifyWorkspaceTrust = await ensureWorkspaceTrust(options.workspace, confirmWorkspaceTrust);
  if (options.worktreeSource && !await isRelatedResumeWorkspace(options.worktreeSource, options.workspace))
    throw new Error('The destination is no longer a registered worktree of the source repository.');
  verifyWorkspaceTrust();
  const sessionStore = new SessionStore();
  if (options.resume && !options.worktreeSource && !options.forkSession) {
    const target = await relatedResumeTarget(sessionStore, options.workspace, options.resume);
    if (target) return { action: 'worktree', target };
  }
  // Validate and load the session before discovering project skills or MCP.
  const activeSession: { session: StoredSession } = {
    session: await sessionStore.openInteractive(options.workspace, options),
  };
  await sessionStore.bindPermissionState(activeSession.session);
  const cliConfig: CliConfig = {
    defaultAiProvider: process.env.DEFAULT_AI_PROVIDER,
    deepseekApiKey: process.env.DEEPSEEK_API_KEY,
    deepseekBaseUrl: process.env.DEEPSEEK_BASE_URL,
    deepseekModel: process.env.DEEPSEEK_MODEL,
    anthropicApiKey: process.env.ANTHROPIC_API_KEY,
    anthropicModel: process.env.ANTHROPIC_MODEL,
    geminiApiKey: process.env.GEMINI_API_KEY,
    geminiModel: process.env.GEMINI_MODEL,
    dashscopeApiKey: process.env.DASHSCOPE_API_KEY,
    dashscopeBaseUrl: process.env.DASHSCOPE_BASE_URL,
    dashscopeModel: process.env.DASHSCOPE_MODEL,
    openaiApiKey: process.env.OPENAI_API_KEY,
    openaiBaseUrl: process.env.OPENAI_BASE_URL,
    openaiModel: process.env.OPENAI_MODEL,
    localApiKey: process.env.LOCAL_API_KEY,
    localBaseUrl: process.env.LOCAL_BASE_URL,
    localModel: process.env.LOCAL_MODEL,
    userId: options.userId,
    workspacePath: options.workspace,
  };

  const modelRouter = createModelRouter(cliConfig, { preferenceFile: preferencePath(options.userId), initialModel: options.modelId });

  const skillAvailability = new SkillAvailability(discoverSkills(options.workspace, undefined, options.commandAdditionalDirectories), options.workspace);
  const skills = skillAvailability.enabled;

  const mcpManager = new McpClientManager(cliConfig, verifyWorkspaceTrust);
  let mcpTools: Array<{ name: string; description: string }> = [];
  try {
    await mcpManager.loadConfig();
    await mcpManager.connectAll();
    mcpTools = await mcpManager.getAllTools();
  } catch { /* skip */ }

  const toolContext: ToolContext = {
    cwd: options.workspace,
    verifyWorkspaceTrust,
    userId: options.userId,
    sessionId: activeSession.session.id,
    getSessionId: () => activeSession.session.id,
    commandAdditionalDirectories: options.commandAdditionalDirectories,
  };

  const tools: Record<string, any> = await toAgentToolSet(toolContext, mcpManager, skills, sessionStore);

  // Interactive CLI uses native terminal approval by default (no forced web jump).
  // A single PermissionPolicy instance backs both session grants and the policy
  // fingerprint used for drift detection.
  const approvalPolicy = new PermissionPolicy(options.workspace, undefined, {
    grants: defaultSessionPermissionGrants,
    verifyWorkspaceTrust,
    additionalDirectories: options.commandAdditionalDirectories,
    sessionId: () => activeSession.session.id,
  });
  const systemPrompt = buildSystemPrompt(options.userId, skills, options.workspace, undefined, approvalPolicy);
  const approvalCoordinator = new InkApprovalCoordinator({
    validateRequest: request => request.sessionId === activeSession.session.id &&
      request.policyVersion === approvalPolicy.getPolicyVersion(request.toolName),
    grantSession: (toolName, args, request) => approvalPolicy.grantSession(toolName, args, undefined, request),
    applyPermissionSuggestions: (request, updates) => approvalPolicy.applyApprovalSuggestions(updates, request, request.signal),
  });
  const approvalHandler: ApprovalHandler = (request: ApprovalRequest) => approvalCoordinator.request(request);

  const apiKey = await resolveApiKey();
  const displayName = await resolveDisplayName(apiKey);

  const terminalExit: { result: InkSessionExit } = { result: { action: 'exit' } };
  const loadHooks = () => LifecycleHooks.load(options.workspace, undefined, verifyWorkspaceTrust, () => modelRouter.getModel());
  const sessionLifecycle = {
    start: (id: string, source: SessionStartSource) => runSessionLifecycle(loadHooks, 'SessionStart', { session_id: id, source }),
    end: (id: string, reason: SessionEndReason) => runSessionLifecycle(loadHooks, 'SessionEnd', { session_id: id, reason }),
  };
  await sessionLifecycle.start(activeSession.session.id,
    options.resume || options.forkSession || (options.continueSession && activeSession.session.messages.length > 0) ? 'resume' : 'startup');
  try {
  const { waitUntilExit } = await renderTerminal(
    <InkApp
      userId={options.userId}
      displayName={displayName}
      workspace={options.workspace}
      cliConfig={cliConfig}
      requestLogin={() => { terminalExit.result = { action: 'login',
        previousId: activeSession.session.messages.length ? activeSession.session.id : undefined,
        modelId: modelRouter.getSelection().model ?? undefined }; }}
      skills={skills}
      skillAvailability={skillAvailability}
      toolContext={toolContext}
      setSessionMode={(mode) => approvalPolicy.applySessionUpdates([{type:'setMode',mode,destination:'session'}])}
      tools={tools}
      modelRouter={modelRouter}
      mcpManager={mcpManager}
      mcpTools={mcpTools}
      sessionStore={sessionStore}
      activeSession={activeSession}
      systemPrompt={systemPrompt}
      approvalCoordinator={approvalCoordinator}
      approvalHandler={approvalHandler}
      getPolicyVersion={toolName => approvalPolicy.getPolicyVersion(toolName)}
      requestWorktreeResume={target => { terminalExit.result = { action: 'worktree', target, previousId: activeSession.session.id }; }}
      requestLogout={() => { terminalExit.result = { action: 'logout' }; }}
      sessionLifecycle={sessionLifecycle}
      initialResumePicker={options.resumePicker}
    />,
    { exitOnCtrlC: false },
  );

  await waitUntilExit();
  } finally {
    try {
      await sessionLifecycle.end(activeSession.session.id, terminalExit.result.action === 'login' || terminalExit.result.action === 'logout' ? 'logout' : terminalExit.result.action === 'worktree' ? 'resume' : 'prompt_input_exit');
    } finally {
      await mcpManager.disconnectAll();
    }
  }
  if (terminalExit.result.action === 'logout') {
    process.stdout.write(`${LOGOUT_SUCCESS_MESSAGE}\n`);
  } else if (activeSession.session.messages.length > 0) {
    process.stdout.write(`\nResume this session with:\nocean --resume ${activeSession.session.id}\n`);
  }
  return terminalExit.result;
}

function findSkillsDir(startDir: string): string | null {
  const candidates = ['agents/skills', '.claude/skills', '.ocean/skills'];
  let current = startDir;
  while (true) {
    for (const candidate of candidates) {
      const dir = path.join(current, candidate);
      if (fs.existsSync(dir)) return dir;
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return null;
}
