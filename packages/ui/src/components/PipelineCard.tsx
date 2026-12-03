import { Play, CheckCircle2, CircleDot, XCircle, Clock, ExternalLink, Terminal, GitBranch } from 'lucide-react';
import { cn } from '../lib/utils';
import { useTranslation } from 'react-i18next';
import type { UIPipelineCardProps, UIStep } from '../types/ui-protocol';

export type { UIPipelineCardProps };

export interface PipelineCardProps extends UIPipelineCardProps {
  onViewLogs?: (pipelineId: string) => void;
  onRetry?: (pipelineId: string) => void;
}

interface StatusStyle {
  text: string;
  bg: string;
  border: string;
  icon: React.ComponentType<{ className?: string }>;
}

export function PipelineCard({
  id,
  name,
  branch,
  status,
  steps,
  startTime,
  onViewLogs,
  onRetry,
}: PipelineCardProps) {
  const { t } = useTranslation();

  const statusStyles: Record<string, StatusStyle> = {
    success: { text: 'text-status-success', bg: 'bg-status-success-tint/5', border: 'border-status-success-tint/20', icon: CheckCircle2 },
    running: { text: 'text-status-info', bg: 'bg-status-info-tint/5', border: 'border-status-info-tint/20', icon: CircleDot },
    failed: { text: 'text-status-danger', bg: 'bg-status-danger-tint/5', border: 'border-status-danger-tint/20', icon: XCircle },
    paused: { text: 'text-muted-foreground', bg: 'bg-muted-foreground/5', border: 'border-muted-foreground/20', icon: Clock },
  };

  const currentStatus = statusStyles[status];

  return (
    <div className="bg-card border border-border rounded-[20px] overflow-hidden shadow-[0_8px_30px_rgba(0,0,0,0.04)] mt-4 max-w-[520px]">
      {/* Header */}
      <div className="px-6 pt-6 pb-5 border-b border-border/60">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className={cn("p-2 rounded-xl", currentStatus.bg, currentStatus.border, "border")}>
              <currentStatus.icon className={cn("w-4 h-4", currentStatus.text)} />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h4 className="text-[15px] font-bold text-foreground">{name}</h4>
                <span className="text-[10px] font-mono bg-muted px-2 py-0.5 rounded-md text-muted-foreground">#{id}</span>
              </div>
              <p className="text-[11px] text-muted-foreground mt-0.5 flex items-center gap-1">
                <GitBranch className="w-3 h-3" />
                {branch} • {startTime}
              </p>
            </div>
          </div>
          {onViewLogs && (
            <button
              onClick={() => onViewLogs(id)}
              className="p-2 hover:bg-muted rounded-xl transition-colors text-muted-foreground hover:text-primary"
            >
              <ExternalLink className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {/* Steps */}
      <div className="px-6 py-5 space-y-4 relative">
        {steps.map((step: UIStep, i: number) => (
          <div key={i} className="flex items-center gap-4">
            {/* Step indicator */}
            <div className={cn(
              "w-8 h-8 rounded-full flex items-center justify-center shrink-0 border-2",
              step.status === 'success' && "border-status-success-tint bg-status-success-tint/5",
              step.status === 'running' && "border-status-info-tint bg-status-info-tint/5 animate-pulse",
              step.status === 'failed' && "border-status-danger-tint bg-status-danger-tint/5",
              step.status === 'waiting' && "border-border bg-card"
            )}>
              {step.status === 'success' && <CheckCircle2 className="w-4 h-4 text-status-success" />}
              {step.status === 'running' && <CircleDot className="w-4 h-4 text-status-info" />}
              {step.status === 'failed' && <XCircle className="w-4 h-4 text-status-danger" />}
              {step.status === 'waiting' && <div className="w-2 h-2 rounded-full bg-border" />}
            </div>
            {/* Step name */}
            <span className={cn(
              "flex-1 text-[13px] font-semibold",
              step.status === 'running' ? "text-status-info" : "text-foreground"
            )}>
              {step.name}
            </span>
            {/* Duration */}
            {step.duration && (
              <span className="text-[11px] font-mono text-muted-foreground bg-muted px-2.5 py-1 rounded-lg">
                {step.duration}
              </span>
            )}
          </div>
        ))}
      </div>

      {/* Footer */}
      {(onViewLogs || status === 'failed') && (
        <div className="px-6 pb-6 pt-4 border-t border-border/60 flex gap-3">
          <button
            onClick={() => onViewLogs?.(id)}
            disabled={!onViewLogs}
            className={cn(
              "flex-1 py-3 rounded-[12px] border text-[12px] font-bold transition-all uppercase tracking-wider",
              onViewLogs
                ? "bg-muted border-border text-muted-foreground hover:bg-muted/80"
                : "bg-muted border-border text-muted-foreground/40 cursor-not-allowed"
            )}
          >
            {t('pipeline.view_logs', 'View Logs')}
          </button>
          {status === 'failed' && (
            <button
              onClick={() => onRetry?.(id)}
              disabled={!onRetry}
              className={cn(
                "flex-1 py-3 rounded-[12px] text-[12px] font-bold transition-all uppercase tracking-wider text-white",
                onRetry ? "bg-gradient-to-br from-brand-gradient-start to-brand-gradient-end hover:from-brand-gradient-hover-start hover:to-brand-gradient-hover-end" : "bg-muted text-muted-foreground cursor-not-allowed"
              )}
            >
              {t('pipeline.retry_build', 'Retry Build')}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
