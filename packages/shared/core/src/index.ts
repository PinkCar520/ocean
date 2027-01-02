export interface OceanBaseEvent {
  eventId: string;
  source: 'web' | 'cli' | 'im';
  timestamp: number;
}

export {
  IS_PUBLIC_KEY,
  evaluateTool,
  evaluateToolDecision,
  evaluatePermission,
  evaluatePermissionDecision,
  permissionPolicyVersion,
  isPermissionSettings,
  parsePermissionSettings,
  getManagedPermissionPaths,
  mergeManagedPermissionSettings,
  mergeSandboxSettings,
  stripWorkspaceEscalation,
  permissionHookVerdict,
  isReadOnlyTool,
  isPowerShellCommandGrantEligible,
  matchRule,
  normalizeRules,
  wildcardToRegex,
  preciseAllowRulePattern,
  isArgsHashRulePattern,
} from './permission-policy.js';
export type {
  AutoPolicies,
  AutoClassifierConfig,
  NormalizedRule,
  PermissionAction,
  PermissionMode,
  PermissionRule,
  PermissionSettings,
  PermissionDecision,
  ClassifierNotice,
  PermissionNotice,
} from './permission-policy.js';
export {
  resolveAutoDecision,
  buildClassifierPrompt,
  parseClassifierVerdict,
  parseClassifierFilterVerdict,
  AutoClassifierSession,
  ClassifierCircuitBreakers,
  CLASSIFIER_DEFAULT_TIMEOUT_MS,
  CLASSIFIER_CONSECUTIVE_BLOCK_LIMIT,
  CLASSIFIER_TOTAL_BLOCK_LIMIT,
  CLASSIFIER_NO_VERDICT_LIMIT,
  CLASSIFIER_BREAKER_IDLE_TTL_MS,
  classifierBreakerPaused,
} from './auto-classifier.js';
export type {
  ClassifierInput,
  ClassifierVerdict,
  ClassifyFn,
  ClassifierAuditRecord,
  ClassifierStage,
  ClassifierPrompt,
  ResolveAutoDecisionOptions,
  ClassifierBreakerState,
  ClassifierBreakerStore,
} from './auto-classifier.js';
export { SessionPermissionGrants, canonicalPermissionInput } from './session-permission-grants.js';
export {
  hardBlockedMemoryReason,
  memorySensitiveTopicGuidance,
  MEMORY_SENSITIVE_TOPIC_MARKING_GUIDANCE,
  MEMORY_HARD_BLOCK_GUIDANCE,
  SENSITIVE_TOPIC_MEMORY_REFUSAL,
  SENSITIVE_TOPIC_MEMORY_SAVED_NOTICE,
} from './sensitive-memory.js';

export interface BugDetail {
  id: string;
  title: string;
  status: 'active' | 'resolved' | 'closed';
  assignee: string;
  severity: 'low' | 'medium' | 'high';
  createdAt: string;
  description: string;
  attachments?: Array<{ url: string; name?: string; contentType?: string; size?: number; extension?: string }>;
}

export interface OceanLocalActionRequest {
  toolName: string;
  args: Record<string, any>;
}

export interface RPCMessage {
  id: string;
  method: string;
  params: any;
}

export interface RPCResponse {
  id: string;
  result?: any;
  error?: any;
}

// ──────────────────────────────────────────────
// Skill System Types
// ──────────────────────────────────────────────

/** Skill 单个执行步骤定义 */
export interface SkillStep {
  /** 步骤唯一 ID */
  id: string;
  /** 调用的 MCP 工具名 */
  tool: string;
  /** 用户可读的步骤描述 */
  description: string;
  /** 依赖的前置步骤 ID 列表（DAG） */
  dependsOn?: string[];
  /** 是否需要人工确认（Y/N）才能执行 */
  requireConfirm?: boolean;
  /** 该步骤的静态参数（可被前序步骤输出覆盖） */
  staticParams?: Record<string, any>;
}

/** Skill 定义 */
export interface Skill {
  /** 技能唯一名称，如 'review-code', 'deploy' */
  name: string;
  /** 展示描述 */
  description: string;
  /** 触发关键词列表（用于意图识别） */
  triggers: string[];
  /** 步骤列表 */
  steps: SkillStep[];
  /** 是否自动注入 .AIGUIDE.md 团队规范 */
  aiguideEnabled?: boolean;
}

/** Skill 执行上下文 */
export interface SkillContext {
  interactionMode?: 'manual' | 'auto' | 'bypass';
  /** Unified entry: main model may escalate chat to a work task. */
  autoEscalation?: boolean;
  /** Life memory synthesis for this run (A5): global && session && !incognito. */
  memoryEnabled?: boolean;
  /** Incognito run (A5): no history persistence, no memory read/write. */
  incognito?: boolean;
  planOnly?: boolean;
  reviewBeforeExecution?: boolean;
  /** 当前用户工号 */
  userId: string;
  /** DB 用户标识（UUID，Space/Membership 归属校验用；Run 链路优先） */
  dbId?: string;
  /** 来源渠道 */
  source: 'web' | 'cli' | 'im';
  /** 用户所在工作区路径（用于加载 .AIGUIDE.md） */
  workspacePath?: string;
  /** 请求原始消息 */
  userMessage: string;
  /** 解析出的技能输入参数 */
  extractedParams?: Record<string, any>;
  /** 明确选中的技能 ID 列表 */
  skillIds?: string[];
  /** 云端附件引用（字节已落 Gateway 磁盘，Worker 按引用解析进模型请求） */
  attachments?: { id: string; name: string; contentType: string; url: string }[];
}

/** Skill 执行步骤结果 */
export interface SkillStepResult {
  stepId: string;
  tool: string;
  status: 'pending' | 'running' | 'done' | 'failed' | 'skipped';
  result?: any;
  error?: string;
}

/** Skill 完整执行报告 */
export interface SkillExecutionReport {
  skillName: string;
  status: 'planned' | 'running' | 'completed' | 'failed' | 'cancelled';
  steps: SkillStepResult[];
  startedAt: number;
  completedAt?: number;
}

// ──────────────────────────────────────────────
// Generative UI Protocol v2
// ──────────────────────────────────────────────
export type {
  UIComponentType,
  UIBase,
  UITaskStep,
  UITaskPlanProps,
  UITaskPlan,
  UICodeBlockProps,
  UICodeBlock,
  UIDiffViewerProps,
  UIDiffViewer,
  UIFilePreviewProps,
  UIFilePreview,
  UIKit,
  ToolResult,
} from './ui-protocol.js';

export type { PermissionHookOutcome } from './permission-policy.js';
export { uniquePermissionRuleIds } from './permission-policy.js';
export { parseShellCommand, collectShellRestrictionCommands } from './shell-ast.js';
export { splitLiteralBash, literalBashReadOnly } from './shell/bashReadOnly.js';
export { analyzeReferenceBash, referenceBashCreatePaths } from './shell/bash/evidence.js';
export { parseBashCommandStructure, agreesWithBashStructure, ParsedCommand, buildParsedCommandFromRoot } from './shell/bash/parsedCommand.js';
export { splitCommandWithOperators, splitCommand_DEPRECATED, extractOutputRedirections, isHelpCommand } from './shell/bash/commands.js';
export { tryParseShellCommand, tryQuoteShellArgs, hasMalformedTokens, hasShellQuoteSingleQuoteBug } from './shell/bash/shellQuote.js';
export { extractHeredocs, restoreHeredocs, containsHeredoc } from './shell/bash/heredoc.js';
export { analyzeSed, isLinePrintingCommand, isPrintCommand, sedCommandIsAllowedByAllowlist, hasFileArgs, extractSedExpressions, checkSedConstraints } from './shell/bash/sedValidation.js';
export { isSedInPlaceEdit, parseSedEditCommand, applySedSubstitution } from './shell/bash/sedEditParser.js';
export { analyzeBashSecurity, bashCommandIsSafe_DEPRECATED, bashCommandIsSafeAsync_DEPRECATED, stripSafeHeredocSubstitutions, hasSafeHeredocSubstitution } from './shell/bash/bashSecurity.js';
export { bashRestrictionCandidates, stripAllLeadingEnvVars, stripSafeWrappers, splitBashRestrictionCandidates } from './shell/bash/restrictionCandidates.js';
export { checkBashCompoundPathRestrictions, checkPathConstraints as checkBashPathConstraints, createPathChecker as createBashPathChecker } from './shell/bash/pathValidation.js';
export { referenceFiniteReadOperands, checkReadOnlyConstraints as checkBashReadOnlyConstraints, isCommandSafeViaFlagParsing as isBashCommandSafeViaFlagParsing } from './shell/bash/readOnlyValidation.js';
export { checkPermissionMode as checkBashPermissionMode, getAutoAllowedCommands as getBashAutoAllowedCommands } from './shell/bash/modeValidation.js';
export type { ReferencePathPermissionContext, ReferenceReadOnlyHost } from './shell/bash/validationHost.js';
export { evaluateBashPermissions, collectBashHostAuthorizationEvidence, resolveHostedBashPermission, bashToolHasPermission, bashToolCheckExactMatchPermission, bashToolCheckPermission, checkCommandAndSuggestRules } from './shell/bash/bashPermissions.js';
export { checkCommandOperatorPermissions } from './shell/bash/bashCommandHelpers.js';
export type { BashHostAuthorizationEvidence } from './shell/bash/bashPermissions.js';
export type { ReferenceBashPermissionContext, ToolUseContext as ReferenceBashToolUseContext } from './shell/bash/permissionMigrationHost.js';
export { changesBashShellState, reduceBashCommandRestrictions } from './shell/bash/bashCommandHelpers.js';
export type { ReferenceBashEvidence, ReferenceBashCommand, ReferenceBashAccess } from './shell/bash/evidence.js';
export type { LiteralBashSegment, BashReadOnly } from './shell/bashReadOnly.js';
export { parsePermissionRule as parseShellPermissionRule, matchWildcardPattern as matchShellWildcardPattern } from './shell/ruleMatching.js';

export { countTextTokens, type TokenEncoding } from './tokenizer.js';

export { EgressPolicy, type EgressVerdict } from './network/egress-policy.js';
export { fetchWebText, searchWeb } from './network/web-fetch.js';
export { collectMcpTools, mcpToolPages } from './network/mcp-pagination.js';

export { RUNTIME_STATES, canTransition, replayRuntime, countInlineModelTurns, hasModelTurnBudget } from './runtime-contract.js';
export type { RuntimeIdentity, RuntimeState, RuntimeEvent, RuntimeSnapshot, RuntimeEventStore, RuntimeHost, ToolInvocation, ToolExecutionRecord } from './runtime-contract.js';
export { MemoryRuntimeEventStore } from './runtime-memory-store.js';
export { AgentRuntime } from './agent-runtime.js';
export { ToolRuntime, normalizeToolOutput, InvalidToolInput, POLICY_TOOL_DENIAL_MESSAGE } from './tool-runtime.js';
export type { ToolDescriptor, ToolAuthorization, ToolPolicyContext, SkillActivationApproval } from './tool-runtime.js';
export { assembleContext, validateCompaction, validateHistoryCompactionBoundary, validateCachedCompaction, ContextBudgetError, deriveModelContextBudget } from './context-engine.js';
export type { ContextLayers, ContextBudgetEvidence } from './context-engine.js';
export { resolveSkills, skillAllowedTools, skillScopesAllowTool, skillRequiresToolApproval, skillRevisionDigest, skillPermissionContextDigest, skillApprovalPolicyVersion, skillActivationAuthorizesCommand, skillCommandAllows, parseSkillCommandRules, skillCommandRulesMatch, parseBooleanFrontmatter } from './skills-runtime.js';
export type { SkillDescriptor, SkillActivation, SkillBinding } from './skills-runtime.js';
export { AgentExecutionDriver, AgentExecutionEngine, IncompleteModelResponseError, assertModelResponseComplete, validateAgentModelDecision, nextDurableToolCall, planDurableModelDecision, nextAgentExecutionDirective, planAgentExecutionResume, planAgentCompletion, planAgentFailure, planAgentTurn } from './agent-execution-engine.js';
export type { AgentModelDecision, AgentModelRequestPolicy, AgentModelPort, AgentTranscriptPort, AgentCompletionPort, AgentExecutionPorts, AgentExecutionResult, AgentExecutionDirective, AgentTerminalDirective, AgentFailureDirective, AgentTurnReadiness, AgentTurnPlan } from './agent-execution-engine.js';
export { chatImageMiddleware } from './chat-image-middleware.js';

export { parseNativePowerShell, decodePowerShellAst, nativePowerShellReadOnlyPaths, nativePowerShellReadOnlySegments, powerShellDenyFragments, analyzePowerShellPaths, classifyPowerShellPath, isDangerousPowerShellRemovalPath, isDangerousPowerShellRemovalRawPath } from './powershell/ast.js';
export { collectPowerShellGuardDecisions, collectPowerShellFallbackDecisions, powerShellFallbackPathCandidates, collectPowerShellRuleDecisions, referencePowerShellPermissionCandidate, reducePowerShellDecisions, type EvaluatePathRule } from './powershell/permissions.js';
export type { PowerShellPermissionDecision } from './powershell/permissions.js';
export { referencePowerShellGitSafety, isGitInternalPathPS, isDotGitPathPS, isCurrentDirectoryBareGitRepo } from './powershell/gitSafety.js';
export { getCommandPrefixStatic as getPowerShellCommandPrefixStatic, getCompoundCommandPrefixesStatic as getPowerShellCompoundCommandPrefixesStatic } from './powershell/staticPrefix.js';
export type { CommandSpec, CommandSpecLoader } from './shell/commandSpec.js';
export { referencePowerShellMode, isSymlinkCreatingCommand } from './powershell/modeValidation.js';
export { referencePowerShellSecurity } from './powershell/security.js';
export { referencePowerShellReadOnly } from './powershell/readOnlyValidation.js';
export type { PowerShellAstEvidence, PowerShellAstElement, PowerShellReadOnlySegment, PowerShellLiteralEvidence, PowerShellPathAccess, PowerShellPathAnalysis } from './powershell/ast.js';

export { powershellToolCheckExactMatchPermission, powershellToolCheckPermission } from './powershell/ruleMatching.js';

export { transformRawOutput as transformPowerShellRawOutput, mapStatementType as mapPowerShellStatementType, mapElementType as mapPowerShellElementType } from './powershell/parser.js';

export { checkPowerShellPathEvidence, extractPathsFromCommand } from './powershell/pathValidation.js';
export type { PowerShellPathDecision, PowerShellPathHost } from './powershell/pathValidation.js';

export { checkPathSafetyForAutoEdit, hasSuspiciousWindowsPathPattern, allWorkingDirectories, pathInWorkingPath, pathInAllowedWorkingPath, normalizePatternsToPath, checkEditableInternalPath, checkReadableInternalPath, checkReadPermissionForTool, checkWritePermissionForTool, generateSuggestions, createReadRuleSuggestion } from './permissions/filesystem.js';
export { isProtectedRelativePath, isProtectedWriteTarget, isProtectedDirectoryCreation, isExemptLaunchTarget, isProtectedLiteralPath } from './filesystem/protected-paths.js';
export type { FilesystemPermissionContext, InternalPathResource, FilesystemToolPermissionContext, FilesystemToolPermissionResult, FilesystemPermissionSuggestion } from './permissions/filesystem.js';

export { getFileReadIgnorePatterns } from './permission-policy.js';

export { parseSessionPermissionUpdate, applyPermissionUpdate, applyPermissionUpdates, extractRules, hasRules, supportsPersistence } from './permissions/permissionUpdate.js';
export type { SessionPermissionUpdate, SessionPermissionContext } from './permissions/permissionUpdate.js';

export { parseArguments, parseArgumentNames, generateProgressiveArgumentHint, substituteArguments } from './skills/argumentSubstitution.js';

export { parseSkillPaths, matchesSkillPaths } from './skills/conditionalSkills.js';

export { traceWorkerDelivery, traceWorkerModel, traceWorkerTool, traceCliRun, traceCliModel, traceCliTool, recordAgentUsage } from './observability/agentTrace.js';

export { traceContextCompaction, traceContextSummary, type ContextCompactionObservation } from './observability/agentTrace.js';

export { recordPermissionDecision, traceApprovalWait, recordApprovalGate } from './observability/agentTrace.js';

export { recordApprovalLifecycle, recordToolAuthorization } from './observability/agentTrace.js';

export { recordApprovalCancellation } from './observability/agentTrace.js';

export { recordSkillActivation, traceMcpOperation, traceSubagentExecution, recordSubagentLifecycle, recordSkillBindings } from './observability/agentTrace.js';

export { MODEL_PROVIDER_IDS, buildModelCatalog, resolveConfiguredModel, ModelSelectionError, resolveModelContextCapabilities, CLASSIFIER_DEFAULT_MODELS, resolveClassifierDefaultModel } from './modelCatalog.js';
export type { ModelProviderId, ConfiguredModel, ModelContextCapabilities } from './modelCatalog.js';

export { priceTierAt, nextOffPeakStart, BUILTIN_PRICE_CALENDAR, priceCalendarFromConfig, MODEL_PRICING, estimateCost, DEFAULT_MODEL_ROUTING, parseModelRoutingConfig, resolveRoutedModel, applyPeakRouting, type PriceCalendar, type PriceTier, type ModelRoutingConfig } from './model-pricing.js';
export type { ModelPrice, TieredModelPrice, TokenUsage, RoutedModel, RoutingDecision } from './model-pricing.js';

export { PERSISTED_EMBEDDING_DIMENSIONS, validatePersistedEmbedding, validatePersistedEmbeddingBatch, bindPersistedEmbedding, bindPersistedEmbeddingBatch } from './embeddingContract.js';
export type { EmbeddingProviderPort, BatchEmbeddingProviderPort } from './embeddingContract.js';
export type { SpeechAudioInput, SpeechTextSource, SpeechProviderPort } from './speechContract.js';

export { traceProviderAttempt, recordProviderRetryScheduled, recordProviderRetryObserved } from './observability/agentTrace.js';
export { prepareToolIdentitySettings } from './tool-identity-settings-migration.js';
export type { ToolIdentitySettingsBlocker, ToolIdentitySettingsPreparation } from './tool-identity-settings-migration.js';
export { permissionRuleValueFromString, permissionRuleValueToString, escapeRuleContent, unescapeRuleContent, isValidPermissionRuleText } from './permissions/permissionRuleParser.js';
export type { PermissionRuleValue } from './permissions/permissionRuleParser.js';
export { taskAnalysisInstructions, communicationInstructions, toolDivisionInstructions, planningIntent } from './taskAnalysis.js';
export { createInteractivePlanModeTools, isPlanModeTool } from './planMode.js';
export type { PlanningPermissionPort, PlanningFilePort, PlanningFileReview } from './planMode.js';
export { reviewDigest, resolvePlanReview } from './planReview.js';
export type { PlanReviewResponse, PlanReviewDecision, PlanReviewResolution } from './planReview.js';
export { transitionPlanningRestriction, planningTransitionBlock } from './permissions/permissionUpdate.js';
export { EnterPlanModeTool } from './planning/EnterPlanModeTool/EnterPlanModeTool.js';
export { ExitPlanModeV2Tool } from './planning/ExitPlanModeTool/ExitPlanModeV2Tool.js';
export { AskUserQuestionTool, resolveUserQuestions, createInteractiveAskUserQuestionTool, canAskUserQuestion } from './planning/AskUserQuestionTool/AskUserQuestionTool.js';
export { PlanFile } from './planning/planFile.js';
export type { PlanReview } from './planning/planFile.js';
export { privateDirectory, privateFile, storageRoot, ensurePrivateDirectory, internalDigest } from './planning/internalStorage.js';
export { bindPlanFileTools } from './planning/planFileTools.js';
export { planningToolScope } from './planning/planningToolScope.js';
export { createHostedPlan, readHostedPlan, hostedPlanPath, hostedPlanFileTools, isHostedPlanFileTool, applyHostedPlanFileTool, PLAN_ENTRY_QUESTION, PLAN_ENTRY_APPROVE, PLAN_ENTRY_DECLINE } from './planning/hostedPlan.js';

export { planningApprovalBlock } from './planning/transitionAuthorization.js';
export { hostedPlanningSessionAvailable, hostedPlanningStateBlock, hostedPlanningTransitionBlock, resolveHostedPlanEntry, resolveHostedPlanReview, hostedPlanAccessBlock, selectHostedPlanReviewMode } from './planning/hostedPlanLifecycle.js';
export type { HostedPlanningContext } from './planning/hostedPlanLifecycle.js';

export { initializeExplicitHostedPlan } from './planning/hostedPlanLifecycle.js';
