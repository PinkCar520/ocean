import React from 'react';
import { Terminal } from 'lucide-react';
import { cn } from '../../lib/utils';
import { getFriendlyToolName } from '../../lib/chat-utils';
import { TaskPlan } from '../TaskPlan';
import { DiffViewer } from '../DiffViewer';
import { InquiryWizardCard } from '../InquiryWizardCard';
import { DiffCard } from './DiffCard';
import { diffCardFromToolResult } from '../../lib/diff-card';
import type { api } from '../../lib/api-client';

interface ToolInvocationRendererProps {
  part: any;
  t: any;
  getLocalizedName: any;
  sendMessage: (msg: any) => Promise<void>;
  setPreviewAttachment: (attachment: any) => void;
  onExtract?: (data: { title: string; content: string; language: string }) => void;
  client?: typeof api;
  /** Local checkpoint revert by checkpoint id (#5). */
  onRevertCheckpoint?: (checkpointId: string) => void;
  /** Cloud session: diff cards state rewind is unavailable. */
  revertUnavailable?: boolean;
}

export function ToolInvocationRenderer({
  part,
  t,
  getLocalizedName,
  sendMessage,
  setPreviewAttachment,
  onExtract,
  client,
  onRevertCheckpoint,
  revertUnavailable
}: ToolInvocationRendererProps) {
  const result = part.output ?? part.result;
  const toolName = part.toolName || part.type?.replace('tool-', '') || '';

  // Diff 卡片：code.diff 结果即卡片数据，带 diff 字段的写工具结果同构。
  const diffCard = diffCardFromToolResult(toolName, result);
  if (diffCard) {
    const checkpointId = typeof result?.checkpointId === 'string'
      ? result.checkpointId : undefined;
    return (
      <DiffCard
        key={part.toolCallId}
        card={diffCard}
        t={t}
        client={client}
        onRevert={checkpointId && onRevertCheckpoint
          ? () => onRevertCheckpoint(checkpointId)
          : undefined}
        revertUnavailable={revertUnavailable}
      />
    );
  }

  // ── Gen 2: UI Protocol (ui 字段) → CapsuleAnchor handles this inline
  if (result?.ui && result.ui.uiType !== 'inquiry_card') {
    return null; 
  }

  if (result?.ui?.uiType === 'inquiry_card') {
    return null; // 迁移至 ChatSession 中全局渲染在 ChatInput 上方
  }

  // ── Gen 1: Backwards Compatibility ──

  if (toolName === 'proposePlan' || toolName === 'tool-proposePlan') {
    if (result) return (
      <TaskPlan
        key={part.toolCallId}
        {...result}
        onConfirm={() => sendMessage({ content: 'Y', role: 'user' })}
        onCancel={() => sendMessage({ content: 'N', role: 'user' })}
        onExtract={onExtract}
      />
    );
  }

  return null;
}

interface ToolInvocationBadgeProps {
  part: any;
  t: any;
  getLocalizedName: any;
  setPreviewAttachment: (attachment: any) => void;
}

export function ToolInvocationBadge({
  part,
  t,
  getLocalizedName,
  setPreviewAttachment
}: ToolInvocationBadgeProps) {
  const inner = part.toolInvocation || part.invocation || part;
  const rawToolName = inner.toolName || part.toolName || part.type?.replace('tool-', '') || 'unknown';
  const args = inner.input ?? inner.args ?? part.input ?? part.args;
  
  const toolDisplayName = getFriendlyToolName(part, t, getLocalizedName);
  const isCompleted = part.state === 'output-available' ||
    part.state === 'output-error' ||
    part.state === 'output-denied' ||
    part.output !== undefined ||
    part.result !== undefined;
  const isSkillActivation = rawToolName === 'activate_skill';
  const result = part.output ?? part.result;

  const handleToolClick = () => {
    if (isSkillActivation && isCompleted && result?.skill_content) {
      try {
        const content = result.skill_content;
        const fileName = `${args?.skill_name || 'Skill'}.md`;
        const b64 = btoa(unescape(encodeURIComponent(content)));
        setPreviewAttachment({
          name: fileName,
          contentType: 'text/markdown',
          url: `data:text/markdown;base64,${b64}`
        });
      } catch (err) {
        console.error('Failed to preview skill:', err);
      }
    }
  };

  return (
    <div key={part.toolCallId} className="flex flex-col gap-2 my-2">
      <div
        onClick={handleToolClick}
        className={cn(
          "flex items-center gap-2 px-3 py-1.5 rounded-lg border transition-all w-fit group/invocation",
          isCompleted
            ? "bg-muted/40 border-border/40 text-muted-foreground opacity-80"
            : "bg-primary/5 border-primary/15 text-primary shadow-sm shadow-primary/5",
          isSkillActivation && isCompleted && "cursor-pointer hover:bg-muted/60 hover:border-primary/30 hover:opacity-100"
        )}
      >
        <div className={cn(
          "w-4 h-4 rounded-full flex items-center justify-center shrink-0",
          isCompleted ? "bg-muted-foreground/10" : "bg-primary/10 animate-pulse"
        )}>
          {isCompleted ? (
            <div className="w-1.5 h-1.5 rounded-full bg-muted-foreground" />
          ) : (
            <div className="w-1.5 h-1.5 rounded-full bg-primary" />
          )}
        </div>
        <span className="text-[11px] font-bold tracking-tight">{toolDisplayName}</span>
        {isSkillActivation && isCompleted && result?.skill_content && (
          <Terminal className="w-3 h-3 ml-1 opacity-0 group-hover/invocation:opacity-100 transition-opacity" />
        )}
      </div>
    </div>
  );
}
