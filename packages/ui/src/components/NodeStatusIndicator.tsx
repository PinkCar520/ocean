import { api } from '../lib/api-client';
import { useState, useEffect } from 'react';
import { Monitor } from 'lucide-react';
import { cn } from '../lib/utils';
import { useTranslation } from 'react-i18next';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from './ui/tooltip';

/**
 * The badge reports one thing: whether the CLI daemon on the user's
 * machine is connected to the server, which is what lets cloud sessions
 * reach that machine. It says nothing about local execution in the
 * desktop app, and the copy must not imply otherwise
 * (docs/specs/session-reliability.md §6).
 */
export type NodeConnectionState = 'online' | 'offline' | 'unknown';

export function nodeStatusKeys(
  state: NodeConnectionState, isDesktopApp: boolean,
): { label: string; full: string; hint: string } {
  if (state === 'online') {
    return {
      label: 'node.online', full: 'node.online_full', hint: 'node.online_hint',
    };
  }
  if (state === 'unknown') {
    return {
      label: 'node.unknown', full: 'node.unknown_full', hint: 'node.unknown_hint',
    };
  }
  return {
    label: 'node.offline',
    full: 'node.offline_full',
    hint: isDesktopApp ? 'node.offline_hint_desktop' : 'node.offline_hint',
  };
}

interface NodeStatusIndicatorProps {
  token: string | null;
  isCollapsed?: boolean;
  /** Desktop host: local execution runs in the app itself, so a
   *  disconnected daemon must not read as "local execution unavailable". */
  isDesktopApp?: boolean;
}

export function NodeStatusIndicator({
  token, isCollapsed, isDesktopApp = false,
}: NodeStatusIndicatorProps) {
  const { t } = useTranslation();
  // Null until the first answer: unknown is not offline, and the badge
  // must not flash a disconnection that was never reported.
  const [state, setState] = useState<NodeConnectionState | null>(null);

  useEffect(() => {
    if (!token) return;

    const checkStatus = async () => {
      try {
        const data = await api.get<any>('/api/user/node-status');
        setState(data.isOnline ? 'online' : 'offline');
      } catch (err) {
        console.error('[NodeStatus] Failed to fetch status:', err);
        setState(previous => previous ?? 'unknown');
      }
    };

    checkStatus();
    const interval = setInterval(checkStatus, 10000); // Poll every 10s
    return () => clearInterval(interval);
  }, [token]);

  if (!state) return null;
  const keys = nodeStatusKeys(state, isDesktopApp);

  if (isCollapsed) {
    return (
      <Tooltip delayDuration={300}>
        <TooltipTrigger asChild>
          <div className="absolute bottom-0 right-0 w-3 h-3 rounded-full border-2 border-muted flex items-center justify-center">
            <div className={cn(
              'w-full h-full rounded-full',
              state === 'online'
                ? 'bg-status-success-tint shadow-[0_0_8px_rgba(16,185,129,0.6)]'
                : 'bg-muted-foreground/40',
            )} />
          </div>
        </TooltipTrigger>
        <TooltipContent side="right">
          <p className="text-xs font-bold">{t(keys.full)}</p>
          <p className="text-xs">{t(keys.hint)}</p>
        </TooltipContent>
      </Tooltip>
    );
  }

  return (
    <Tooltip delayDuration={300}>
      <TooltipTrigger asChild>
        <div className={cn(
          'flex items-center gap-1.5 px-2 py-0.5 rounded-full border text-[9px] font-bold tracking-wider transition-all',
          state === 'online'
            ? 'bg-status-success-tint/10 border-status-success-tint/20 text-status-success'
            : 'bg-muted border-border text-muted-foreground',
        )}>
          <Monitor className="w-2.5 h-2.5" />
          <span>{t(keys.label)}</span>
        </div>
      </TooltipTrigger>
      <TooltipContent side="top">
        <p className="text-xs font-medium">{t(keys.hint)}</p>
      </TooltipContent>
    </Tooltip>
  );
}
