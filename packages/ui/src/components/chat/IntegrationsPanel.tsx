import React from 'react';
import { Cpu, Database, GitBranch, RefreshCw } from 'lucide-react';
import { useWorkspace } from '../../contexts/WorkspaceContext';
import { cn } from '../../lib/utils';

const ICON_MAP = {
  git: GitBranch,
  cpu: Cpu,
  database: Database,
};

export function IntegrationsPanel({ t }: { t: any }) {
  const { mcpMetrics, refresh, isLoading } = useWorkspace();

  return (
    <div className="p-6 flex flex-col overflow-y-auto flex-1">
      {/* ── Layer 3: Capabilities (Active MCPs) ── */}
      <div>
        <div className="flex items-center justify-between mb-4">
          <h4 className="font-bold text-sm text-foreground">{t('chat.integrations.active_title')}</h4>
          <button 
            onClick={() => refresh()}
            disabled={isLoading}
            className="p-1.5 hover:bg-muted rounded-lg transition-colors text-primary"
          >
            <RefreshCw className={cn("w-3.5 h-3.5", isLoading && "animate-spin")} />
          </button>
        </div>
        
        <div className="bg-card rounded-[16px] flex flex-col border border-border/50 overflow-hidden divide-y divide-border/50">
          {mcpMetrics.length > 0 ? (
            mcpMetrics.map((mcp) => {
              const Icon = ICON_MAP[mcp.iconType as keyof typeof ICON_MAP] || Database;
              return (
                <div key={mcp.id} className="p-3.5 flex items-center justify-between group cursor-pointer hover:bg-muted/50 transition-all">
                  <div className="flex items-center gap-3">
                    <div className={cn(
                      "w-8 h-8 rounded-lg flex items-center justify-center text-white shadow-sm",
                      mcp.id === 'gitlab' ? 'bg-[#1C1B1B] text-white dark:bg-white dark:text-[#1C1B1B]' : mcp.id === 'jenkins' ? 'bg-[#0E1529]' : 'bg-primary'
                    )}>
                      <Icon className="w-4 h-4" />
                    </div>
                    <div className="flex flex-col">
                      <p className="text-[13px] font-semibold text-foreground">{mcp.name}</p>
                      <p className="text-[11px] font-medium text-muted-foreground">{mcp.count} {mcp.label}</p>
                    </div>
                  </div>
                  <div className={cn(
                    "w-2 h-2 rounded-full",
                    mcp.status === 'online' ? "bg-status-success-tint" : "bg-status-danger-tint"
                  )}></div>
                </div>
              );
            })
          ) : (
            <div className="py-8 text-center border border-dashed border-border rounded-xl">
              <p className="text-xs text-muted-foreground font-medium">无活跃集成</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
