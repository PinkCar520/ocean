import React, { useEffect, useState } from 'react';
import { Command } from 'cmdk';
import { 
  LayoutDashboard, 
  MessageSquare, 
  Activity, 
  Cpu, 
  Database,
  Search,
  Settings,
  HelpCircle,
  Bug,
  PlusCircle,
  History
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { cn } from '../lib/utils';
import { Dialog, DialogContent, DialogTitle } from './ui/dialog';

interface CommandMenuProps {
  onSelectTab: (id: string) => void;
  onOpenSettings: () => void;
  onNewChat: () => void;
}

export function CommandMenu({ onSelectTab, onOpenSettings, onNewChat }: CommandMenuProps) {
  const [open, setOpen] = useState(false);
  const { t } = useTranslation();

  // Toggle the menu when ⌘K is pressed
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.key === 'k' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        setOpen((open) => !open);
      }
    };

    document.addEventListener('keydown', down);
    return () => document.removeEventListener('keydown', down);
  }, []);

  const runCommand = (command: () => void) => {
    setOpen(false);
    command();
  };

  return (
    <>
      {/* 触发按钮 */}
      <button 
        onClick={() => setOpen(true)}
        className="group relative flex items-center gap-2 px-3 py-1.5 bg-muted border border-border rounded-lg hover:border-status-info-tint/20 transition-all w-48 text-left"
      >
        <Search className="w-3.5 h-3.5 text-muted-foreground group-hover:text-status-info" />
        <span className="text-xs text-muted-foreground group-hover:text-foreground truncate flex-1">
          {t('common.search_placeholder')}
        </span>
        <kbd className="hidden sm:inline-flex h-4 select-none items-center gap-1 rounded border border-border bg-card px-1.5 font-mono text-[10px] font-medium text-muted-foreground opacity-100">
          <span className="text-[8px]">⌘</span>K
        </kbd>
      </button>

      {/* 命令菜单浮层 */}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-[calc(100%_-_2rem)] sm:max-w-[640px] p-0 gap-0 overflow-hidden" showCloseButton={false} aria-describedby={undefined}>
          <DialogTitle className="sr-only">Global Command Menu</DialogTitle>
          <Command label="Global Command Menu">
          <div className="flex items-center border-b border-border px-4">
            <Search className="w-4 h-4 text-muted-foreground shrink-0" />
            <Command.Input 
              autoFocus
              placeholder={t('chat.placeholder')} 
              className="flex h-12 w-full bg-transparent py-3 text-sm outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50 px-3 font-medium"
            />
          </div>
          
          <Command.List className="max-h-[400px] overflow-y-auto p-2 scrollbar-none">
            <Command.Empty className="py-12 text-center">
              <div className="flex flex-col items-center gap-3">
                <Search className="w-8 h-8 text-muted-foreground/50" />
                <p className="text-sm text-muted-foreground font-medium">没有找到相关指令...</p>
              </div>
            </Command.Empty>
            
            <Command.Group heading={t('sidebar.workspace_context')} className="px-2 py-1.5 text-[10px] font-bold text-muted-foreground uppercase tracking-widest">
              <Item icon={PlusCircle} onSelect={() => runCommand(onNewChat)} color="text-status-info bg-status-info-tint/10">
                {t('chat.new_chat')}
              </Item>
              <Item icon={LayoutDashboard} onSelect={() => runCommand(() => onSelectTab('dashboard'))}>
                {t('nav.dashboard')}
              </Item>
              <Item icon={MessageSquare} onSelect={() => runCommand(() => onSelectTab('chat'))}>
                {t('nav.chat')}
              </Item>
              <Item icon={Cpu} onSelect={() => runCommand(() => onSelectTab('skill_library'))}>
                {t('nav.skill_library')}
              </Item>
              <Item icon={Database} onSelect={() => runCommand(() => onSelectTab('database'))}>
                {t('nav.database')}
              </Item>
            </Command.Group>

            <Command.Separator className="h-px bg-muted my-2" />

            <Command.Group heading={t('sidebar.recent_activity')} className="px-2 py-1.5 text-[10px] font-bold text-muted-foreground uppercase tracking-widest">
              <Item icon={History} onSelect={() => runCommand(() => onSelectTab('chat'))}>
                {t('sidebar.recent_activity')}
              </Item>
            </Command.Group>

            <Command.Separator className="h-px bg-muted my-2" />

            <Command.Group heading={t('nav.settings')} className="px-2 py-1.5 text-[10px] font-bold text-muted-foreground uppercase tracking-widest">
              <Item icon={Settings} onSelect={() => runCommand(onOpenSettings)}>
                {t('nav.settings')}
              </Item>
              <Item icon={HelpCircle}>
                使用帮助 (FAQ)
              </Item>
            </Command.Group>
          </Command.List>

          <div className="flex items-center justify-between border-t border-border px-4 py-2.5 bg-muted/50">
            <div className="flex items-center gap-4">
              <div className="flex items-center gap-1.5 text-[10px] text-muted-foreground font-medium">
                <kbd className="px-1.5 py-0.5 bg-card border border-border rounded text-[9px]">↑↓</kbd> 导航
              </div>
              <div className="flex items-center gap-1.5 text-[10px] text-muted-foreground font-medium">
                <kbd className="px-1.5 py-0.5 bg-card border border-border rounded text-[9px]">↵</kbd> 选择
              </div>
            </div>
            <div className="flex items-center gap-1.5 text-[10px] text-muted-foreground font-medium">
              <kbd className="px-1.5 py-0.5 bg-card border border-border rounded text-[9px]">ESC</kbd> 关闭
            </div>
          </div>
          </Command>
        </DialogContent>
      </Dialog>
    </>
  );
}

function Item({ children, icon: Icon, onSelect, color }: { children: React.ReactNode, icon: any, onSelect?: () => void, color?: string }) {
  return (
    <Command.Item 
      onSelect={onSelect}
      className="flex items-center gap-3 px-3 py-2.5 rounded-xl cursor-pointer text-sm font-semibold text-foreground aria-selected:bg-status-info-tint/10 aria-selected:text-status-info transition-all duration-200"
    >
      <div className={cn(
        "w-8 h-8 rounded-lg flex items-center justify-center shrink-0 transition-colors",
        color || "bg-muted text-muted-foreground aria-selected:bg-card"
      )}>
        <Icon className="w-4 h-4" />
      </div>
      <span className="flex-1">{children}</span>
    </Command.Item>
  );
}
