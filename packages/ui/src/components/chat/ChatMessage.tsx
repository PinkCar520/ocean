import React from 'react';
import { 
  Sparkles, RotateCcw, Check, Copy, Pencil, ThumbsUp, ThumbsDown, FileText, Square,
  ChevronLeft, ChevronRight, Volume2, History
} from 'lucide-react';
import { motion } from 'framer-motion';
import { ChatMarkdown } from './ChatMarkdown';
import { cn } from '../../lib/utils';
import { OVERLAY_TITLE } from '../ui/overlay-styles';
import { ReasoningBlock, ThinkingIndicator, isActiveReasoningPart } from './ReasoningBlock';
import { ToolActivity } from './ToolActivity';
import { ChangeSummaryCard } from './ChangeSummaryCard';
import { groupToolParts, mergeToolRuns, turnHasVisibleContent } from '../../lib/tool-activity';
import { diffCardFromToolResult } from '../../lib/diff-card';
import { CapsuleAnchor } from '../CapsuleAnchor';
import { TypingCursor } from './ChatHelpers';
import { ToolInvocationRenderer } from './ToolInvocationRenderer';
import { 
  Tooltip, 
  TooltipTrigger, 
  TooltipContent,
  TooltipProvider
} from '../ui/tooltip';
import { 
  Dialog,
  DialogTrigger,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '../ui/dialog';
import { api } from '../../lib/api-client';
import { useInstalledSkills } from '../../lib/useInstalledSkills';
import { editableTextOf } from '../../lib/useMessageActions';

interface ChatMessageProps {
  client?: typeof api;
  speakingId?: string | null;
  onToggleSpeech?: (message: any) => void;
  message: any;
  idx: number;
  isLast: boolean;
  isLoading: boolean;
  reducedMotion: boolean;
  t: any;
  getLocalizedName: any;
  copyToClipboard: (m: any) => void;
  copiedId: string | null;
  messageFeedback: Record<string, 'up' | 'down'>;
  setMessageFeedback: React.Dispatch<React.SetStateAction<Record<string, 'up' | 'down'>>>;
  handleRegenerate: (id: string) => void;
  startEditing: (id: string, content: string) => void;
  editingMessageId: string | null;
  editText: string;
  setEditText: (val: string) => void;
  submitEdit: (id: string) => void;
  cancelEdit: () => void;
  /** 'empty' | 'failed' for the open editor; shown in place. */
  editError?: string | null;
  /** Retry the last user turn after a failed assistant turn
   *  (local error surface; cloud uses the error banner). */
  handleRetry?: () => void;
  /** Cloud edit-resend carries the original attachments; local
   *  resend cannot (bytes are not retained), and says so. */
  editCarriesAttachments?: boolean;
  setPreviewAttachment: (attachment: any) => void;
  previewAttachment: any;
  activeCapsule: any;
  setActiveCapsule: (capsule: any) => void;
  sendMessage: (msg: any) => Promise<void>;
  branchIndex: Record<string, number>;
  totalBranches?: Record<string, number>;
  onBranchChange?: (id: string, index: number) => void;
  isStopped: boolean;
  onExtract?: (data: { title: string; content: string; language: string }) => void;
  /** Local turn rewind entry (#5); absent in cloud sessions. */
  onRewindMessage?: (message: any) => void;
  onRevertCheckpoint?: (checkpointId: string) => void;
  revertUnavailable?: boolean;
  /** Opens the changed-file pane; the turn summary card's click target. */
  onOpenChanges?: () => void;
  /** An approval or inquiry is on screen: the wait indicator must yield
   *  to it, never sit above a card that is asking the user something. */
  approvalPending?: boolean;
}

export const ChatMessage = React.memo(({
  client = api,
  speakingId,
  onToggleSpeech,
  message: m,
  idx,
  isLast,
  isLoading,
  approvalPending,
  reducedMotion,
  t,
  getLocalizedName,
  copyToClipboard,
  copiedId,
  messageFeedback,
  setMessageFeedback,
  handleRegenerate,
  startEditing,
  editingMessageId,
  editText,
  setEditText,
  submitEdit,
  cancelEdit,
  editError,
  handleRetry,
  editCarriesAttachments = true,
  setPreviewAttachment,
  previewAttachment,
  activeCapsule,
  setActiveCapsule,
  sendMessage,
  branchIndex,
  totalBranches = {},
  onBranchChange,
  isStopped,
  onExtract,
  onRewindMessage,
  onRevertCheckpoint,
  revertUnavailable,
  onOpenChanges,
}: ChatMessageProps) => {
  const installedSkills = useInstalledSkills(client);

  const formatDateTime = (dateStr: string) => {
    const d = new Date(dateStr);
    const now = new Date();
    const isToday = d.toDateString() === now.toDateString();
    if (isToday) {
      return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    }
    // Claude style date: 4月14日
    return `${d.getMonth() + 1}月${d.getDate()}日`;
  };

  const isAssistant = m.role === 'assistant';
  const isUser = m.role === 'user';
  const isStreaming = isLast && isLoading && isAssistant;
  const hasReplyText = Array.isArray(m.parts)
    ? m.parts.some((part: any) => part.type === 'text' && part.text?.trim())
    : Boolean(m.content?.trim());
  const hasContent = m.content || m.reasoning || (Array.isArray(m.parts) && m.parts.some((p: any) => p.text || p.type === 'reasoning'));

  const messageAnimation = reducedMotion
    ? { initial: false, animate: { opacity: 1 } }
    : { initial: { opacity: 0, y: 10 }, animate: { opacity: 1, y: 0 } };


  if (m.forkMarker) {
    return (
      <div key={m.id || idx} role="note" data-fork-marker
        className="flex w-full items-center gap-3 py-1 text-xs text-muted-foreground">
        <span className="h-px flex-1 bg-border" />
        <span className="inline-flex items-center gap-1.5">
          <History className="size-3.5" />
          {t('chat.rewind.fork_marker', { turn: m.forkMarker.turnIndex + 1 })}
        </span>
        <span className="h-px flex-1 bg-border" />
      </div>
    );
  }

  const attachmentCount = (m.experimental_attachments || m.attachments)?.length ?? 0;
  // Edit editor renders for every user message shape — composer
  // messages carry parts, and gating the editor on the no-parts
  // branch made Edit a dead button on exactly those messages.
  const editEditor = (
    <div className="space-y-3" data-message-edit>
      <textarea
        value={editText}
        onChange={(e) => setEditText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            submitEdit(m.id);
          }
          if (e.key === 'Escape') {
            cancelEdit();
          }
        }}
        autoFocus
        rows={Math.min(6, editText.split('\n').length + 1)}
        className="w-full bg-card border border-border rounded-xl px-4 py-3 text-sm text-foreground focus:ring-2 focus:ring-primary/30 focus:border-primary/30 outline-none resize-none"
      />
      {attachmentCount > 0 && !editCarriesAttachments && (
        <p role="note" className="text-[11px] text-status-warning">
          {t('chat.edit.attachments_not_carried')}
        </p>
      )}
      {editError && (
        <p role="alert" className="text-[11px] font-medium text-status-danger">
          {t(editError === 'empty' ? 'chat.edit.empty' : 'chat.edit.failed')}
        </p>
      )}
      <div className="flex items-center gap-2 justify-end">
        <span className="text-[10px] text-muted-foreground/60 mr-auto hidden sm:inline">
          {t('chat.edit.hint', '⌘Enter to save, Esc to cancel')}
        </span>
        <button onClick={cancelEdit} className="px-4 py-1.5 rounded-lg text-xs font-medium text-muted-foreground hover:bg-muted transition-colors">{t('common.cancel')}</button>
        <button onClick={() => submitEdit(m.id)} className="px-4 py-1.5 rounded-lg text-xs font-medium bg-primary text-primary-foreground hover:bg-brand-primary-hover transition-colors">{t('chat.edit.save', 'Save & Send')}</button>
      </div>
    </div>
  );

  return (
      <motion.div {...messageAnimation} data-conversation-turn={isUser ? idx : undefined} key={m.id || idx} className={cn("flex flex-col group group/message", isUser ? "items-end" : "items-start w-full")}>
        <div key="message-content" className={cn("flex w-full", isUser ? "justify-end" : "justify-start")}>
          {/* No assistant avatar column: it reserved a 32px gutter plus the gap
              while thinking, so the answer jumped left the moment it started
              streaming. Transcript text now always sits on the composer's
              left edge. */}
          <div className={cn(
            "py-3 rounded-[24px] text-[15px] leading-relaxed",
            isUser
              ? "bg-muted/80 backdrop-blur-sm border border-border/50 text-foreground max-w-[85%] px-5"
              : "bg-transparent text-foreground flex-1 min-w-0"
          )}>
          {(m.experimental_attachments || m.attachments) && (m.experimental_attachments || m.attachments).length > 0 && (
            <div className="flex flex-wrap gap-2 mb-3 pb-3 border-b border-border/40">
              {(m.experimental_attachments || m.attachments).map((at: any, aidx: number) => {
                const isImage = at.contentType?.startsWith('image/') || at.type?.startsWith('image/');
                const displayUrl = at.url || (at.data ? `data:${at.contentType || at.type};base64,${at.data}` : '');
                const isActive = previewAttachment?.name === at.name && previewAttachment?.url === displayUrl;
                return (
                  <button
                    key={aidx}
                    onClick={() => setPreviewAttachment(isActive ? null : { name: at.name, contentType: at.contentType || at.type || '', url: displayUrl })}
                    className={cn("flex items-center gap-2 px-3 py-1.5 rounded-xl border max-w-[200px] transition-all", isActive ? 'bg-primary/10 border-primary/40 text-primary' : 'bg-muted border-border/60 hover:bg-muted')}
                  >
                    {isImage && displayUrl ? <div className="w-6 h-6 rounded-md bg-card border border-border overflow-hidden flex items-center justify-center shrink-0"><img src={displayUrl} alt={at.name} className="w-full h-full object-cover" /></div> : <FileText className="w-4 h-4 shrink-0" />}
                    <span className="text-[11px] font-bold truncate" title={at.name}>{at.name}</span>
                  </button>
                );
              })}
            </div>
          )}

          {editingMessageId === m.id ? editEditor
          : !hasContent && isAssistant && isLoading ? (
            <ThinkingIndicator t={t} />
          ) : Array.isArray(m.parts) ? (
            <div className="flex flex-col gap-1">
              {(() => {
                const reasoning = m.parts
                  .filter((part: any) => part.type === 'reasoning'
                    && String(part.text ?? '').trim())
                  .map((part: any) => String(part.text).trim())
                  .join('\n\n')
                  || String(m.reasoning ?? '').trim();
                const completedTools: any[] = [];
                const textParts: any[] = [];

                m.parts.forEach((part: any) => {
                  const isTool = part.type === 'tool-invocation' || part.toolName || part.type?.startsWith('tool-');

                  if (isTool) {
                    const isCompleted = part.state === 'output-available' ||
                      part.state === 'output-error' ||
                      part.state === 'output-denied' ||
                      part.output !== undefined ||
                      part.result !== undefined;
                    if (isCompleted) {
                      completedTools.push(part);
                    }
                  }
                });

                const hasAnySteps = turnHasVisibleContent(m.parts, {
                  reasoning, approvalPending,
                });

                return (
                  <>
                    {!hasAnySteps && isStreaming && (
                      <ThinkingIndicator t={t} />
                    )}
                    <div className="relative clear-both overflow-hidden flex flex-col gap-1">
                      {mergeToolRuns(
                        groupToolParts(m.parts, (part: any) => part.type === 'tool-invocation' || part.toolName || part.type?.startsWith('tool-')),
                        // Only blank text is transparent: reasoning now has a
                        // row of its own, so it must part the tool runs it
                        // sits between instead of being folded away.
                        (part: any) => part?.type === 'text'
                          && !String(part.text ?? '').trim(),
                      ).map((group) => {
                        const part = group.kind === 'part' ? group.part : null;
                        const i = group.start;

                        // Each reasoning stretch stays where it happened: a
                        // turn that thinks, acts, then thinks again shows two
                        // folded lines, not one block moved to the top.
                        if (part?.type === 'reasoning') {
                          const text = String(part.text ?? '').trim();
                          return text ? (
                            <ReasoningBlock key={i} text={text} isStreaming={isActiveReasoningPart(m.parts, i, isStreaming)} t={t} />
                          ) : null;
                        }

                        if (group.kind === 'tools') {
                          return (
                            <ToolActivity
                              key={i}
                              parts={group.parts}
                              t={t}
                              getLocalizedName={getLocalizedName}
                              isStreaming={isStreaming}
                              client={client}
                              sendMessage={sendMessage}
                              setPreviewAttachment={setPreviewAttachment}
                              onExtract={onExtract}
                              onRevertCheckpoint={onRevertCheckpoint}
                              revertUnavailable={revertUnavailable}
                              onOpenSidebar={(content, fileName) => {
                                const b64 = btoa(unescape(encodeURIComponent(content)));
                                setPreviewAttachment({
                                  name: fileName,
                                  contentType: 'text/markdown',
                                  url: `data:text/markdown;base64,${b64}`
                                });
                              }}
                            />
                          );
                        }

                        if (part?.type === 'skill') {
                          const SYSTEM_SKILLS: Record<string, { name: string, description: string }> = {
                            'clear': { name: 'clear', description: 'Clear conversation context' },
                            'prompt': { name: 'prompt', description: 'Insert prompt template' },
                          };
                          const installedSkill = Array.isArray(installedSkills) ? installedSkills.find((s: any) => s.name === part.name) : null;
                          const resolvedSkill = installedSkill || SYSTEM_SKILLS[part.name] || { name: part.name, description: 'Ocean Command' };
                          
                          return (
                            <React.Fragment key={i}>
                                  <Tooltip delayDuration={0}>
                                    <TooltipTrigger asChild>
                                      <div className="inline-flex items-center px-2 py-[3px] rounded-md bg-status-info-tint/10 text-status-info font-mono text-[13px] font-medium hover:bg-muted transition-colors select-none outline-none mr-2 cursor-pointer shrink-0 pointer-events-auto">
                                        /{resolvedSkill.name}
                                      </div>
                                    </TooltipTrigger>
                                    <TooltipContent 
                                      sideOffset={8} 
                                      side="bottom" 
                                      variant="detail"
                                      className="max-w-[280px] cursor-pointer hover:bg-muted transition-colors pointer-events-auto"
                                    >
                                      <div className={cn(OVERLAY_TITLE, "mb-1.5 flex items-center gap-2")}>
                                        <Sparkles className="size-4 text-status-info" />
                                        /{resolvedSkill.name}
                                      </div>
                                      <div className="text-xs text-muted-foreground leading-relaxed font-normal">{resolvedSkill.description}</div>
                                    </TooltipContent>
                                  </Tooltip>
                            </React.Fragment>
                          );
                        }
                        
                        if (part?.type === 'text') {
                          return (
                            <div key={i} data-conversation-text
                              {...(isUser ? {} : { 'data-conversation-prose': '' })}
                              className={cn(
                              "max-w-none",
                              isUser 
                                ? "prose prose-slate prose-sm [&>p]:my-0 leading-snug text-[14px] font-medium" 
                                : "prose prose-slate prose-sm [&>p:first-child]:mt-0 [&>p:first-child]:mb-1"
                            )}>
                              <ChatMarkdown text={part.text} onExtract={onExtract} />
                            </div>
                          );
                        }
                        return null;
                      })}
                    </div>
                    {isStreaming && <TypingCursor />}
                    {completedTools.map((part: any, index: number) => {
                      const result = part.output || part.result;
                      // Diff cards live inside the expanded tool activity.
                      if (diffCardFromToolResult(
                        part.toolName || part.type?.replace('tool-', '') || '', result)) return null;
                      if (result?.mcpApp) {
                        return (
                          <CapsuleAnchor
                            key={part.toolCallId ?? `completed-tool:${index}`}
                            uiType="mcp_app"
                            isActive={activeCapsule?.toolCallId === part.toolCallId}
                            onClick={() => setActiveCapsule({ toolCallId: part.toolCallId, mcpApp: result.mcpApp, toolInput: part.input ?? part.args, toolResult: result })}
                          />
                        );
                      }
                      if (result?.ui && result.ui.uiType !== 'inquiry_card') {
                        return (
                          <CapsuleAnchor
                            key={part.toolCallId ?? `completed-tool:${index}`}
                            uiType={result.ui.uiType}
                            isActive={activeCapsule?.toolCallId === part.toolCallId}
                            onClick={() => setActiveCapsule({ toolCallId: part.toolCallId, uiKit: result.ui })}
                          />
                        );
                      }
                      return (
                        <ToolInvocationRenderer
                          key={part.toolCallId ?? `completed-tool:${index}`}
                          part={part}
                          client={client}
                          t={t}
                          getLocalizedName={getLocalizedName}
                          sendMessage={sendMessage}
                          setPreviewAttachment={setPreviewAttachment}
                          onExtract={onExtract}
                          onRevertCheckpoint={onRevertCheckpoint}
                          revertUnavailable={revertUnavailable}
                        />
                      );
                    })}
                    {/* The turn's changed files, once, after the answer: the
                        per-call diff cards stay folded inside the tool rows. */}
                    {!isStreaming && (
                      <ChangeSummaryCard
                        parts={m.parts ?? []}
                        t={t}
                        onOpenChanges={onOpenChanges}
                      />
                    )}
                  </>
                );
              })()}
            </div>
          ) : (
              <div data-conversation-prose="" className="prose prose-slate prose-sm max-w-none relative">
                {m.reasoning && (
                  <div className="mb-3">
                    <ReasoningBlock
                      text={String(m.reasoning).trim()}
                      isStreaming={isStreaming
                        && !String(m.content ?? '').trim()}
                      t={t}
                    />
                  </div>
                )}
                <div data-conversation-text>
                  <ChatMarkdown text={m.content} onExtract={onExtract} />
                </div>
                {isStreaming && <TypingCursor />}
                {isStreaming && !m.reasoning && !approvalPending
                  && !String(m.content ?? '').trim() && (
                  <div className="mt-1">
                    <ThinkingIndicator t={t} />
                  </div>
                )}
              </div>
          )}
        </div>
      </div>
      <div key="message-actions" className={cn(
        "flex items-center gap-3 mt-2 transition-opacity duration-300 w-full",
        isUser ? "px-5 flex-row-reverse" : "pr-12 flex-row",
        isAssistant && isLoading && isLast && speakingId !== m.id && "invisible",
        !isLast && speakingId !== m.id && "pointer-events-none opacity-0 group-hover/message:pointer-events-auto group-hover/message:opacity-100 group-focus-within/message:pointer-events-auto group-focus-within/message:opacity-100"
      )}>
        {isUser && m.createdAt && (
          <span className="ml-1 shrink-0 font-mono text-[10px] tracking-tighter text-muted-foreground/40">
            {formatDateTime(m.createdAt)}
          </span>
        )}

        <div className="flex items-center gap-1 transition-opacity">
          {isAssistant && (
            <Tooltip delayDuration={0}>
              <TooltipTrigger asChild>
                <button onClick={() => copyToClipboard(m)} className="-ml-1.5 p-1.5 hover:bg-muted rounded-md text-muted-foreground transition-colors" aria-label={t('common.copy')}>{copiedId === m.id ? <Check className="w-3.5 h-3.5 text-status-success" /> : <Copy className="w-3.5 h-3.5" />}</button>
              </TooltipTrigger>
              <TooltipContent side="bottom" variant="inverse">{copiedId === m.id ? t('common.copied') : t('common.copy')}</TooltipContent>
            </Tooltip>
          )}

          {isAssistant && hasReplyText && (!isStreaming || speakingId === m.id) && onToggleSpeech && (
            <Tooltip delayDuration={0}>
              <TooltipTrigger asChild>
                <button type="button" onClick={() => onToggleSpeech(m)}
                  className="p-1.5 hover:bg-muted rounded-md text-muted-foreground transition-colors"
                  aria-pressed={speakingId === m.id}
                  aria-label={speakingId === m.id ? t('chat.stop_read_aloud', 'Stop reading') : t('chat.read_aloud', 'Read aloud')}>
                  {speakingId === m.id ? <Square className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
                </button>
              </TooltipTrigger>
              <TooltipContent side="bottom" variant="inverse">{speakingId === m.id ? t('chat.stop_read_aloud', 'Stop reading') : t('chat.read_aloud', 'Read aloud')}</TooltipContent>
            </Tooltip>
          )}

          {/* Regenerate (Assistant) */}
          {isAssistant && (
            <Tooltip delayDuration={0}>
              <TooltipTrigger asChild>
                <button onClick={() => handleRegenerate(m.id)} className="p-1.5 hover:bg-muted rounded-md text-muted-foreground transition-colors" aria-label={t('common.regenerate')}><RotateCcw className="w-3.5 h-3.5" /></button>
              </TooltipTrigger>
              <TooltipContent side="bottom" variant="inverse">{t('common.regenerate')}</TooltipContent>
            </Tooltip>
          )}

          {/* Retry after a failed turn (local error surface) */}
          {isAssistant && isLast && m.error && handleRetry && (
            <button onClick={() => handleRetry()} data-message-retry
              className="inline-flex items-center gap-1.5 rounded-md px-2 py-1.5 text-xs font-semibold text-status-danger hover:bg-status-danger-tint/10 transition-colors">
              <RotateCcw className="w-3.5 h-3.5" />
              {t('common.retry')}
            </button>
          )}

          {/* Edit (User) */}
          {isUser && (
            <Tooltip delayDuration={0}>
              <TooltipTrigger asChild>
                <button onClick={() => startEditing(m.id, editableTextOf(m))} className="p-1.5 hover:bg-muted rounded-md text-muted-foreground transition-colors" aria-label={t('common.edit')}><Pencil className="w-3.5 h-3.5" /></button>
              </TooltipTrigger>
              <TooltipContent side="bottom" variant="inverse" className="max-w-[200px] leading-relaxed">
                {t('chat.edit.branch_hint', 'Editing this message will create a new conversation branch. You can switch between branches using the arrows.')}
              </TooltipContent>
            </Tooltip>
          )}

          {/* Rewind to before this turn (local sessions only, #5) */}
          {isUser && onRewindMessage && (
            <Tooltip delayDuration={0}>
              <TooltipTrigger asChild>
                <button onClick={() => onRewindMessage(m)} className="p-1.5 hover:bg-muted rounded-md text-muted-foreground transition-colors" aria-label={t('chat.rewind.entry')}><History className="w-3.5 h-3.5" /></button>
              </TooltipTrigger>
              <TooltipContent side="bottom" variant="inverse">{t('chat.rewind.entry')}</TooltipContent>
            </Tooltip>
          )}

          {/* Feedback (Assistant) */}
          {isAssistant && (
            <div className="flex items-center gap-0.5">
              <Tooltip delayDuration={0}>
                <TooltipTrigger asChild>
                  <button onClick={() => setMessageFeedback(prev => ({ ...prev, [m.id]: prev[m.id] === 'up' ? undefined : 'up' }))} className={cn("p-1.5 rounded-md transition-colors", messageFeedback[m.id] === 'up' ? "bg-primary/10 text-primary" : "hover:bg-muted text-muted-foreground")} aria-label={t('common.good_response', 'Good response')}><ThumbsUp className="w-3.5 h-3.5" /></button>
                </TooltipTrigger>
                <TooltipContent side="bottom" variant="inverse">{t('common.good_response', 'Good response')}</TooltipContent>
              </Tooltip>
              <Tooltip delayDuration={0}>
                <TooltipTrigger asChild>
                  <button onClick={() => setMessageFeedback(prev => ({ ...prev, [m.id]: prev[m.id] === 'down' ? undefined : 'down' }))} className={cn("p-1.5 rounded-md transition-colors", messageFeedback[m.id] === 'down' ? "bg-status-danger-tint/10 text-status-danger" : "hover:bg-muted text-muted-foreground")} aria-label={t('common.bad_response', 'Bad response')}><ThumbsDown className="w-3.5 h-3.5" /></button>
                </TooltipTrigger>
                <TooltipContent side="bottom" variant="inverse">{t('common.bad_response', 'Bad response')}</TooltipContent>
              </Tooltip>
              {m.createdAt && (
                <span className="invisible ml-1 shrink-0 font-mono text-[10px] tracking-tighter text-muted-foreground/40 group-hover/message:visible">
                  {formatDateTime(m.createdAt)}
                </span>
              )}
            </div>
          )}



          {/* Branch Navigation Switcher */}
          {(totalBranches[m.id] || 0) > 1 && (
            <div className={cn(
              "flex items-center gap-1 border-l border-border ml-1 pl-1 transition-all",
              isUser ? "flex-row-reverse" : "flex-row"
            )}>
              <button 
                onClick={() => onBranchChange?.(m.id, Math.max(0, (branchIndex[m.id] || 0) - 1))}
                disabled={(branchIndex[m.id] || 0) === 0}
                className="p-1 rounded-md text-muted-foreground hover:bg-muted disabled:opacity-30 disabled:hover:bg-transparent transition-colors"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
              <span className="text-[10px] text-muted-foreground/80 font-mono tracking-tight min-w-[30px] text-center">
                {(branchIndex[m.id] || 0) + 1} / {totalBranches[m.id] || 1}
              </span>
              <button 
                onClick={() => onBranchChange?.(m.id, Math.min((totalBranches[m.id] || 1) - 1, (branchIndex[m.id] || 0) + 1))}
                disabled={(branchIndex[m.id] || 0) === (totalBranches[m.id] || 1) - 1}
                className="p-1 rounded-md text-muted-foreground hover:bg-muted disabled:opacity-30 disabled:hover:bg-transparent transition-colors"
              >
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* Copy (User) */}
          {isUser && (
            <Tooltip delayDuration={0}>
              <TooltipTrigger asChild>
                <button onClick={() => copyToClipboard(m)} className="p-1.5 hover:bg-muted rounded-md text-muted-foreground transition-colors" aria-label={t('common.copy')}>{copiedId === m.id ? <Check className="w-3.5 h-3.5 text-status-success" /> : <Copy className="w-3.5 h-3.5" />}</button>
              </TooltipTrigger>
              <TooltipContent side="bottom" variant="inverse">{copiedId === m.id ? t('common.copied') : t('common.copy')}</TooltipContent>
            </Tooltip>
          )}
        </div>
        {isAssistant && isStopped && isLast && (
          <span className="text-[10px] text-muted-foreground font-medium flex items-center gap-1 ml-auto">
            <Square className="w-2.5 h-2.5 fill-current" />
            {t('chat.stopped', '已停止')}
          </span>
        )}
      </div>
    </motion.div>
  );
});
