import React, { useState, useEffect } from 'react';
import { 
  Activity, Cpu, HardDrive, Database, 
  Terminal as TerminalIcon, Search, Maximize2, 
  Play, StopCircle, RefreshCw, ChevronRight, Clock
} from 'lucide-react';
import { motion } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { cn } from '../lib/utils';
import { CARD_SURFACE } from './ui/overlay-styles';
import { Card } from './ui/card';

const MotionCard = motion.create(Card);

export function NodeMonitor() {
  const { t } = useTranslation();
  const [terminalLines, setTerminalLines] = useState<string[]>([
    'Initializing Ocean CLI Node...',
    'Connection established with PinkCar (192.168.1.105)',
    'Ready for commands.'
  ]);

  const metrics = [
    { label: t('node.metrics.cpu'), value: '12%', icon: Cpu, color: 'text-status-info' },
    { label: t('node.metrics.ram'), value: '4.2GB / 16GB', icon: Database, color: 'text-status-success' },
    { label: t('node.metrics.disk'), value: '128GB / 512GB', icon: HardDrive, color: 'text-status-warning' },
    { label: t('node.metrics.uptime'), value: '12d 4h 32m', icon: Clock, color: 'text-plan-premium' },
  ];

  const processes = [
    { pid: 1204, name: 'node ocean-daemon.js', cpu: '1.2%', mem: '142MB' },
    { pid: 842, name: 'git status', cpu: '0.1%', mem: '12MB' },
    { pid: 2105, name: 'npm run watch', cpu: '4.5%', mem: '320MB' },
  ];

  return (
    <div className="p-8 space-y-8 overflow-y-auto h-full bg-muted">
      <header className="flex items-center justify-between">
        <div className="flex flex-col gap-1">
          <div className="flex items-center gap-2">
            <h2 className="text-2xl font-bold text-foreground tracking-tight">{t('node.title')}</h2>
            <span className="px-2 py-0.5 rounded-full bg-status-success-tint/10 text-status-success text-[10px] font-bold uppercase tracking-wider">Online</span>
          </div>
          <p className="text-sm text-muted-foreground">PinkCar • Darwin ARM64 • Node.js v20.11.0</p>
        </div>
        <div className="flex gap-3">
          <button className="p-2.5 rounded-xl border border-border bg-card text-muted-foreground hover:text-status-info hover:border-status-info-tint/20 transition-all">
            <RefreshCw className="w-4 h-4" />
          </button>
          <button className="px-4 py-2 rounded-xl bg-status-danger-tint/10 text-status-danger border border-status-danger-tint/20 text-[11px] font-bold uppercase tracking-widest hover:bg-status-danger-tint/20 transition-all flex items-center gap-2">
            <StopCircle className="w-4 h-4" />
            Terminate Node
          </button>
        </div>
      </header>

      {/* Metrics Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
        {metrics.map((m, i) => (
          <MotionCard
            key={m.label}
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: i * 0.1 }}
            className="p-6"
          >
            <div className="flex items-center gap-3 mb-4">
              <div className="p-2 rounded-xl bg-muted border border-border">
                <m.icon className={cn("w-4 h-4", m.color)} />
              </div>
              <span className="text-[10px] font-bold text-muted-foreground uppercase tracking-widest">{m.label}</span>
            </div>
            <div className="text-xl font-bold text-foreground">{m.value}</div>
          </MotionCard>
        ))}
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-8">
        {/* Terminal Area */}
        <div className="xl:col-span-2 flex flex-col h-[500px]">
          <div className="bg-terminal-header rounded-t-2xl border-x border-t border-terminal-border p-4 flex items-center justify-between">
            <div className="flex items-center gap-2 ml-2">
              <TerminalIcon className="w-4 h-4 text-terminal-info" />
              <span className="text-[11px] font-bold text-terminal-muted uppercase tracking-widest">{t('node.terminal')}</span>
            </div>
            <div className="flex gap-1.5 mr-2">
              <div className="w-2.5 h-2.5 rounded-full bg-terminal-control" />
              <div className="w-2.5 h-2.5 rounded-full bg-terminal-control" />
              <div className="w-2.5 h-2.5 rounded-full bg-terminal-control" />
            </div>
          </div>
          <div className="flex-1 bg-terminal-surface border-x border-terminal-border p-6 font-mono text-[13px] leading-relaxed overflow-y-auto scrollbar-thin scrollbar-thumb-terminal-border">
            {terminalLines.map((line, i) => (
              <div key={i} className="flex gap-3 text-code-foreground">
                <span className="text-terminal-subtle select-none">$</span>
                <span>{line}</span>
              </div>
            ))}
            <div className="flex gap-3 items-center text-terminal-info mt-2">
              <span className="text-terminal-subtle select-none">$</span>
              <motion.div 
                animate={{ opacity: [1, 0] }} 
                transition={{ duration: 0.8, repeat: Infinity }} 
                className="w-2 h-5 bg-status-info-tint rounded-sm"
              />
              <span className="text-terminal-muted italic text-xs">{t('node.terminal_placeholder')}</span>
            </div>
          </div>
          <div className="bg-terminal-header rounded-b-2xl border-x border-b border-terminal-border p-3 flex items-center gap-4">
             <div className="flex-1 bg-card/5 rounded-xl border border-white/10 px-4 py-1.5 flex items-center gap-3 group focus-within:border-status-info-tint/50 transition-all">
                <ChevronRight className="w-3.5 h-3.5 text-terminal-subtle" />
                <input 
                  placeholder="Type a command..." 
                  className="bg-transparent border-none text-[13px] text-terminal-foreground w-full focus:outline-none focus:ring-0 placeholder:text-terminal-subtle"
                />
             </div>
             <button className="p-2 rounded-xl bg-status-info-action text-white hover:bg-status-info-tint transition-all">
                <Play className="w-4 h-4 fill-current" />
             </button>
          </div>
        </div>

        {/* Process List */}
        <div className={cn(CARD_SURFACE, "p-8 flex flex-col h-[500px]")}>
          <h3 className="text-sm font-bold text-foreground uppercase tracking-widest mb-8 flex items-center gap-2">
             <Activity className="w-4 h-4 text-status-info" />
             {t('node.processes')}
          </h3>
          <div className="space-y-4 flex-1 overflow-y-auto pr-2">
            {processes.map(proc => (
              <div key={proc.pid} className="p-4 rounded-2xl bg-muted border border-border group hover:border-status-info-tint/20 hover:bg-card transition-all cursor-default">
                <div className="flex items-center justify-between mb-2">
                  <span className="text-xs font-bold text-foreground truncate max-w-[140px]">{proc.name}</span>
                  <span className="text-[10px] font-mono text-muted-foreground bg-muted px-1.5 py-0.5 rounded">PID {proc.pid}</span>
                </div>
                <div className="flex items-center gap-4 text-[10px] font-bold text-muted-foreground uppercase tracking-tighter">
                  <span className="flex items-center gap-1">
                    <div className="w-1.5 h-1.5 rounded-full bg-status-info-tint" />
                    CPU {proc.cpu}
                  </span>
                  <span className="flex items-center gap-1">
                    <div className="w-1.5 h-1.5 rounded-full bg-status-success-tint" />
                    MEM {proc.mem}
                  </span>
                </div>
              </div>
            ))}
          </div>
          <button className="w-full mt-8 py-3 rounded-xl border border-border text-[11px] font-bold uppercase tracking-widest text-muted-foreground hover:bg-muted transition-colors">
            {t('node.logs')}
          </button>
        </div>
      </div>
    </div>
  );
}
