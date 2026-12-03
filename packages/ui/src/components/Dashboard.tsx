import React, { useState } from 'react';
import { 
  BarChart3, Users, CheckCircle2, AlertCircle, 
  GitBranch, Terminal, Activity, Zap,
  Briefcase, Target, ShieldCheck, Code2,
  TrendingUp, Clock, FileText, Layout
} from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { cn } from '../lib/utils';
import { CARD_SURFACE } from './ui/overlay-styles';
import { Card } from './ui/card';

const MotionCard = motion.create(Card);

type Persona = 'manager' | 'product' | 'developer' | 'qa';

export function Dashboard() {
  const { t } = useTranslation();
  const [activePersona, setActivePersona] = useState<Persona>('developer');
  
  // 1. 定义不同职位的核心统计数据
  const personaStats = {
    manager: [
      { label: 'Project Progress', value: '76%', change: '+2.4%', icon: TrendingUp, color: 'text-plan-premium', bg: 'bg-space-work/10' },
      { label: 'Resource Load', value: '82%', change: 'Stable', icon: Users, color: 'text-status-info', bg: 'bg-status-info-tint/10' },
      { label: 'Budget Usage', value: '¥1.2M', change: '-5%', icon: Briefcase, color: 'text-status-success', bg: 'bg-status-success-tint/10' },
      { label: 'Risk Alerts', value: '2', change: 'Urgent', icon: AlertCircle, color: 'text-status-danger', bg: 'bg-status-danger-tint/10' },
    ],
    product: [
      { label: 'Feature Completion', value: '14/20', change: '+2', icon: Target, color: 'text-thinking-active', bg: 'bg-primary/10' },
      { label: 'Backlog Depth', value: '45', change: '+5', icon: FileText, color: 'text-status-info', bg: 'bg-status-info-tint/10' },
      { label: 'User Satisfaction', value: '4.8', change: 'Stable', icon: Zap, color: 'text-status-warning', bg: 'bg-status-warning-tint/10' },
      { label: 'Release Readiness', value: '92%', change: 'High', icon: CheckCircle2, color: 'text-status-success', bg: 'bg-status-success-tint/10' },
    ],
    developer: [
      { label: t('dashboard.stats.total_bugs'), value: '12', change: '-2', icon: AlertCircle, color: 'text-status-warning', bg: 'bg-status-warning-tint/10' },
      { label: t('dashboard.stats.active_prs'), value: '5', change: '+1', icon: GitBranch, color: 'text-status-info', bg: 'bg-status-info-tint/10' },
      { label: t('dashboard.stats.sys_health'), value: '98%', change: 'Stable', icon: Zap, color: 'text-status-success', bg: 'bg-status-success-tint/10' },
      { label: t('dashboard.stats.team_velocity'), value: '42', change: '+12%', icon: Activity, color: 'text-plan-premium', bg: 'bg-space-work/10' },
    ],
    qa: [
      { label: 'Test Coverage', value: '88.5%', change: '+1.2%', icon: ShieldCheck, color: 'text-status-success', bg: 'bg-status-success-tint/10' },
      { label: 'Active Defects', value: '24', change: '-4', icon: AlertCircle, color: 'text-status-danger', bg: 'bg-status-danger-tint/10' },
      { label: 'Automation Rate', value: '65%', change: 'Stable', icon: Zap, color: 'text-plan-premium', bg: 'bg-space-work/10' },
      { label: 'Build Success', value: '94%', change: '+3%', icon: CheckCircle2, color: 'text-status-info', bg: 'bg-status-info-tint/10' },
    ]
  };

  const currentStats = personaStats[activePersona];

  return (
    <div className="p-8 space-y-10 overflow-y-auto h-full bg-muted">
      <header className="flex flex-col sm:flex-row sm:items-end justify-between gap-6">
        <div className="flex flex-col gap-1">
          <h2 className="text-2xl font-bold text-foreground tracking-tight">{t('nav.dashboard')}</h2>
          <p className="text-sm text-muted-foreground">{t('dashboard.desc')}</p>
        </div>

        {/* 2. 职位切换器 (Persona Switcher) */}
        <div className="flex p-1 bg-muted rounded-2xl border border-border w-fit">
          {[
            { id: 'manager', label: 'Manager', icon: Briefcase },
            { id: 'product', label: 'Product', icon: Target },
            { id: 'developer', label: 'Developer', icon: Code2 },
            { id: 'qa', label: 'QA', icon: ShieldCheck },
          ].map((persona) => (
            <button
              key={persona.id}
              onClick={() => setActivePersona(persona.id as Persona)}
              className={cn(
                "flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition-all",
                activePersona === persona.id 
                  ? "bg-card text-foreground border border-border shadow-sm" 
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              <persona.icon className="w-3.5 h-3.5" />
              {persona.label}
            </button>
          ))}
        </div>
      </header>

      {/* Stats Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
        <AnimatePresence mode="wait">
          {currentStats.map((stat, i) => (
            <MotionCard
              key={`${activePersona}-${stat.label}`}
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -10 }}
              transition={{ delay: i * 0.05 }}
              className="p-6"
            >
              <div className="flex items-center justify-between mb-4">
                <div className={cn("p-2.5 rounded-2xl", stat.bg)}>
                  <stat.icon className={cn("w-5 h-5", stat.color)} />
                </div>
                <span className={cn(
                  "text-[10px] font-bold px-2 py-0.5 rounded-full border",
                  stat.change.startsWith('+') ? "bg-status-success-tint/10 text-status-success border-status-success-tint/20" : 
                  stat.change.startsWith('-') ? "bg-status-danger-tint/10 text-status-danger border-status-danger-tint/20" : "bg-muted text-muted-foreground border-border"
                )}>
                  {stat.change}
                </span>
              </div>
              <div className="text-2xl font-bold text-foreground tracking-tight">{stat.value}</div>
              <div className="text-[10px] font-bold text-muted-foreground mt-1 uppercase tracking-wider">{stat.label}</div>
            </MotionCard>
          ))}
        </AnimatePresence>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-8">
        {/* 动态内容区 (根据职位展示不同的大卡片) */}
        <div className={cn(CARD_SURFACE, "xl:col-span-2 p-8 min-h-[400px]")}>
          <div className="flex items-center justify-between mb-8">
            <h3 className="text-sm font-bold text-foreground uppercase tracking-widest flex items-center gap-2">
               <BarChart3 className="w-4 h-4 text-status-info" />
               {activePersona === 'manager' ? 'Delivery Timeline' : 
                activePersona === 'product' ? 'Requirement Heatmap' : 
                activePersona === 'qa' ? 'Defect Convergence' : t('dashboard.throughput')}
            </h3>
          </div>
          
          <div className="flex flex-col items-center justify-center h-64 text-center">
             {/* 占位图表 */}
             <div className="w-full h-full flex items-end justify-around gap-4 px-4">
                {[45, 60, 40, 80, 55, 90, 70, 85, 50, 65, 75, 95].map((h, i) => (
                  <motion.div 
                    key={i}
                    initial={{ height: 0 }}
                    animate={{ height: `${h}%` }}
                    transition={{ delay: 0.2 + i * 0.05, duration: 1 }}
                    className="w-full max-w-[20px] bg-status-info-tint/20 rounded-t-lg relative group"
                  >
                    <div className="absolute inset-0 bg-status-info-tint/100 rounded-t-lg scale-y-0 group-hover:scale-y-100 transition-transform origin-bottom duration-300 opacity-20" />
                  </motion.div>
                ))}
             </div>
             <p className="text-xs text-muted-foreground mt-6 font-medium">
               {activePersona === 'manager' ? 'Cumulative project deliverables over time' : 
                activePersona === 'product' ? 'Feature priority and stakeholder interest' : 
                activePersona === 'qa' ? 'Stability trend across active builds' : t('dashboard.chart_desc')}
             </p>
          </div>
        </div>

        {/* 右侧小面板 */}
        <div className={cn(CARD_SURFACE, "p-8")}>
          <h3 className="text-sm font-bold text-foreground uppercase tracking-widest mb-8 flex items-center gap-2">
             {activePersona === 'manager' ? <Users className="w-4 h-4 text-plan-premium" /> : <Terminal className="w-4 h-4 text-status-success" />}
             {activePersona === 'manager' ? 'Team Distribution' : t('dashboard.nodes')}
          </h3>
          <div className="space-y-6">
            {activePersona === 'manager' ? (
              ['Frontend Team', 'Backend Team', 'Cloud Infra'].map(team => (
                <div key={team} className="p-4 rounded-2xl bg-muted border border-border">
                  <div className="flex justify-between items-center mb-2">
                    <span className="text-xs font-bold text-foreground">{team}</span>
                    <span className="text-[10px] font-mono text-status-info">85% Utilization</span>
                  </div>
                  <div className="w-full h-1.5 bg-muted rounded-full overflow-hidden">
                    <div className="h-full bg-status-info-tint/100 w-[85%]" />
                  </div>
                </div>
              ))
            ) : (
              [
                { name: 'PinkCar', status: 'Online', load: '12%', color: 'bg-status-success-tint/100' },
                { name: 'BlueDragon', status: 'Standby', load: '2%', color: 'bg-status-info-tint' },
                { name: 'RedHawk', status: 'Offline', load: '0%', color: 'bg-muted-foreground/40' }
              ].map(node => (
                <div key={node.name} className="flex flex-col gap-3 p-4 rounded-2xl bg-muted border border-border transition-all hover:bg-card hover:border-status-info-tint/20">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <div className={cn("w-2 h-2 rounded-full", node.color)} />
                      <span className="text-sm font-bold text-foreground">{node.name}</span>
                    </div>
                    <span className="text-[10px] font-bold text-muted-foreground uppercase tracking-tight">{node.status}</span>
                  </div>
                  <div className="w-full h-1 bg-muted rounded-full overflow-hidden">
                    <div className={cn("h-full", node.color)} style={{ width: node.load }} />
                  </div>
                </div>
              ))
            )}
          </div>
          <button className="w-full mt-8 py-3 rounded-xl border border-border text-[11px] font-bold uppercase tracking-widest text-muted-foreground hover:bg-muted transition-colors">
            {activePersona === 'manager' ? 'Export Report' : t('dashboard.manage_nodes')}
          </button>
        </div>
      </div>
    </div>
  );
}
