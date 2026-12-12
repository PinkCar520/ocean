/**
 * Ocean-authored candidate declarations, not recovered original source.
 * Scope: observed constructors in restored-src/src/utils/messages.ts and
 * the progress consumers in AgentTool, SkillTool, queryHelpers and Tool.ts.
 * Provider payloads are type parameters: this module does not fabricate the
 * Anthropic SDK, attachment, origin, permission or streaming contracts.
 * The complete Message union and normalization types remain unverified.
 */
export type MessageIdentity = { uuid: string; timestamp: string };
export type AssistantPayload = {
  role: 'assistant';
  type: 'message';
  id: string;
  model: string;
  content: readonly unknown[];
  usage: { input_tokens: number; output_tokens: number; cache_creation_input_tokens?: number | null; cache_read_input_tokens?: number | null };
};
export type AssistantMessage<P extends AssistantPayload = AssistantPayload, APIError = unknown, SDKError = unknown> = MessageIdentity & {
  type: 'assistant';
  message: P;
  requestId?: string;
  apiError?: APIError;
  error?: SDKError;
  errorDetails?: string;
  isApiErrorMessage?: boolean;
  isVirtual?: true;
};
export type UserMessage<Block = unknown, Origin = unknown, Mode = unknown, Direction = unknown> = MessageIdentity & {
  type: 'user';
  message: { role: 'user'; content: string | Block[] };
  isMeta?: true;
  isVisibleInTranscriptOnly?: true;
  isVirtual?: true;
  isCompactSummary?: true;
  summarizeMetadata?: { messagesSummarized: number; userContext?: string; direction?: Direction };
  toolUseResult?: unknown;
  mcpMeta?: { _meta?: Record<string, unknown>; structuredContent?: Record<string, unknown> };
  imagePasteIds?: number[];
  sourceToolAssistantUUID?: string;
  permissionMode?: Mode;
  origin?: Origin;
};
export type ProgressMessage<P> = MessageIdentity & {
  type: 'progress';
  toolUseID: string;
  parentToolUseID: string;
  data: P;
};
type SystemBase<S extends string> = MessageIdentity & { type: 'system'; subtype: S };
type WithContent = { content: string; isMeta: false };
export type SystemInformationalMessage<Level> = SystemBase<'informational'> & WithContent & { level: Level; toolUseID?: string; preventContinuation?: boolean };
export type SystemPermissionRetryMessage = SystemBase<'permission_retry'> & WithContent & { commands: string[]; level: 'info' };
export type SystemBridgeStatusMessage = SystemBase<'bridge_status'> & WithContent & { url: string; upgradeNudge?: string };
export type SystemScheduledTaskFireMessage = SystemBase<'scheduled_task_fire'> & WithContent;
export type SystemStopHookSummaryMessage<HookInfo, Level> = SystemBase<'stop_hook_summary'> & {
  hookCount: number; hookInfos: HookInfo[]; hookErrors: string[];
  preventedContinuation: boolean; stopReason?: string; hasOutput: boolean;
  level: Level; toolUseID?: string; hookLabel?: string; totalDurationMs?: number;
};
export type SystemTurnDurationMessage = SystemBase<'turn_duration'> & {
  isMeta: false; durationMs: number; budgetTokens?: number; budgetLimit?: number;
  budgetNudges?: number; messageCount?: number;
};
export type SystemAwaySummaryMessage = SystemBase<'away_summary'> & WithContent;
export type SystemMemorySavedMessage = SystemBase<'memory_saved'> & { isMeta: false; writtenPaths: string[] };
export type SystemAgentsKilledMessage = SystemBase<'agents_killed'> & { isMeta: false };
export type SystemApiMetricsMessage = SystemBase<'api_metrics'> & {
  isMeta: false; ttftMs: number; otps: number; isP50?: boolean;
  hookDurationMs?: number; turnDurationMs?: number; toolDurationMs?: number;
  classifierDurationMs?: number; toolCount?: number; hookCount?: number;
  classifierCount?: number; configWriteCount?: number;
};
export type SystemLocalCommandMessage = SystemBase<'local_command'> & WithContent & { level: 'info' };
export type SystemCompactBoundaryMessage = SystemBase<'compact_boundary'> & WithContent & {
  level: 'info';
  compactMetadata: { trigger: 'manual' | 'auto'; preTokens: number; userContext?: string; messagesSummarized?: number };
  logicalParentUuid?: string;
};
export type SystemMicrocompactBoundaryMessage = SystemBase<'microcompact_boundary'> & WithContent & {
  level: 'info';
  microcompactMetadata: { trigger: 'auto'; preTokens: number; tokensSaved: number; compactedToolIds: string[]; clearedAttachmentUUIDs: string[] };
};
export type SystemAPIErrorMessage<APIError = Error> = SystemBase<'api_error'> & {
  level: 'error'; cause?: Error; error: APIError; retryInMs: number; retryAttempt: number; maxRetries: number;
};
export type ToolUseSummaryMessage = MessageIdentity & {
  type: 'tool_use_summary'; summary: string; precedingToolUseIds: string[];
};
/** Only constructor-backed variants. Not a replacement for upstream SystemMessage. */
export type ObservedSystemMessage<Level, HookInfo, APIError = Error> =
  | SystemInformationalMessage<Level> | SystemPermissionRetryMessage | SystemBridgeStatusMessage
  | SystemScheduledTaskFireMessage | SystemStopHookSummaryMessage<HookInfo, Level>
  | SystemTurnDurationMessage | SystemAwaySummaryMessage | SystemMemorySavedMessage
  | SystemAgentsKilledMessage | SystemApiMetricsMessage | SystemLocalCommandMessage
  | SystemCompactBoundaryMessage | SystemMicrocompactBoundaryMessage | SystemAPIErrorMessage<APIError>;
