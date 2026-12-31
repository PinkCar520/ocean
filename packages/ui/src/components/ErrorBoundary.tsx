'use client';

import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';
import { useTranslation } from 'react-i18next';

/**
 * Per-surface error boundary (docs/specs/notification-reliability.md
 * §4): a render crash replaces only its own surface with a retryable
 * fallback; sibling surfaces keep working. `resetKeys` (session id,
 * tab) auto-reset the boundary so one session's crash never follows
 * the user into the next. Drafts survive via draft persistence.
 */

interface Props {
  children: ReactNode;
  /** Changing any key resets a tripped boundary. */
  resetKeys?: readonly unknown[];
  /** Compact fallback for narrow surfaces (sidebar). */
  compact?: boolean;
}

interface State {
  error: Error | null;
  resetKeys: readonly unknown[];
}

function Fallback({ compact, onRetry }: {
  compact?: boolean;
  onRetry: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div
      role="alert"
      className="flex h-full min-h-40 w-full items-center justify-center p-4"
    >
      <div className="flex max-w-sm flex-col items-center gap-3 rounded-2xl border border-border bg-card p-5 text-center shadow-[0_10px_30px_rgba(0,0,0,0.1)]">
        <span className="flex h-10 w-10 items-center justify-center rounded-[10px] bg-status-danger-tint/10">
          <AlertTriangle className="h-5 w-5 text-status-danger" />
        </span>
        <p className="text-sm font-semibold text-foreground">
          {t('app_status.surface_crashed')}
        </p>
        {!compact && (
          <p className="text-xs leading-relaxed text-muted-foreground">
            {t('app_status.surface_crashed_description')}
          </p>
        )}
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onRetry}
            className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground transition-all hover:bg-primary/90 active:scale-[0.98]"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            {t('app_status.retry')}
          </button>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="text-xs font-medium text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
          >
            {t('app_status.reload_page')}
          </button>
        </div>
      </div>
    </div>
  );
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null, resetKeys: this.props.resetKeys ?? [] };

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error };
  }

  static getDerivedStateFromProps(
    props: Props, state: State,
  ): Partial<State> | null {
    const nextKeys = props.resetKeys ?? [];
    const changed = nextKeys.length !== state.resetKeys.length
      || nextKeys.some((key, index) => key !== state.resetKeys[index]);
    if (!changed) return null;
    return { error: null, resetKeys: nextKeys };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    // Diagnosis only; the fallback never shows stack or paths.
    console.error('[Ocean] surface crashed:', error, info.componentStack);
  }

  private retry = (): void => {
    this.setState({ error: null });
  };

  render(): ReactNode {
    if (this.state.error) {
      return <Fallback compact={this.props.compact} onRetry={this.retry} />;
    }
    return this.props.children;
  }
}
