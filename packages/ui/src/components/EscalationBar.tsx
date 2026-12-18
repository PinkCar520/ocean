import React from 'react';
import { MessageCircle, Wrench } from 'lucide-react';
import { cn } from '../lib/utils';
import type { ConversationScene, EscalationEvent } from '../lib/conversation-escalation';

/**
 * Unified entry scene bar: shows whether this conversation is currently
 * chat or a work task, the master switch for model auto-escalation, and
 * the correction actions. Pulling back or prompting to run as a task is
 * recorded server-side for shadow observation.
 */
export function EscalationBarView({ scene, autoEscalation, escalation, t, onToggle, onPullback, onPrompt, bindingChip }: {
  scene: ConversationScene;
  /** Workspace binding chip, rendered beside the scene chip. */
  bindingChip?: React.ReactNode;
  autoEscalation: boolean;
  escalation: EscalationEvent | null;
  t: (key: string) => string;
  onToggle: (enabled: boolean) => void;
  onPullback: () => void;
  onPrompt: () => void;
}) {
  const Icon = scene === 'work' ? Wrench : MessageCircle;
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-wrap items-center gap-2 px-4 pb-2">
      <span className={cn(
        'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium',
        scene === 'work' ? 'text-status-warning' : 'text-muted-foreground',
      )}>
        <Icon className="size-3.5" />
        {t(`chat.escalation.scene.${scene}`)}
      </span>
      {bindingChip}
      {scene === 'work' && escalation?.toolName && (
        <span className="text-xs text-muted-foreground">
          {t('chat.escalation.escalated_with')} <span className="font-mono">{escalation.toolName}</span>
        </span>
      )}
      <span className="ml-auto inline-flex items-center gap-2">
        {scene === 'work' ? (
          <button type="button" onClick={onPullback}
            className="rounded-md border px-2.5 py-1 text-xs hover:bg-muted">
            {t('chat.escalation.pullback')}
          </button>
        ) : !autoEscalation ? (
          <button type="button" onClick={onPrompt}
            className="rounded-md border px-2.5 py-1 text-xs hover:bg-muted">
            {t('chat.escalation.prompt')}
          </button>
        ) : null}
        <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
          <input type="checkbox" checked={autoEscalation}
            onChange={(event) => onToggle(event.target.checked)} />
          {t('chat.escalation.auto')}
        </label>
      </span>
    </div>
  );
}
