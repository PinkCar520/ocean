import React, { useState, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Search, MessageSquare, Calendar, Trash2, X, CheckSquare, Square, ListChecks, ListX, ChevronRight } from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from './ui/dialog';
import type { ConversationSummary } from '../lib/useConversations';

interface AllChatsManagerProps {
  conversations: ConversationSummary[];
  onLoadConversation: (id: string) => void;
  onDeleteConversations: (ids: string[]) => void;
}

export function AllChatsManager({
  conversations,
  onLoadConversation,
  onDeleteConversations,
}: AllChatsManagerProps) {
  const { t } = useTranslation();
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [isConfirmOpen, setIsConfirmOpen] = useState(false);

  const filteredChats = useMemo(() => {
    if (!searchQuery.trim()) return conversations;
    const lowerQ = searchQuery.toLowerCase();
    return conversations.filter(c => c.title.toLowerCase().includes(lowerQ));
  }, [conversations, searchQuery]);

  const handleToggleSelect = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const next = new Set(selectedIds);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelectedIds(next);
  };

  const handleSelectAll = () => {
    if (selectedIds.size === filteredChats.length) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(filteredChats.map(c => c.id)));
    }
  };

  const handleDeleteConfirm = () => {
    onDeleteConversations(Array.from(selectedIds));
    setSelectedIds(new Set());
    setIsConfirmOpen(false);
  };

  const formatDate = (timestamp: number) => {
    const d = new Date(timestamp);
    if (Date.now() - timestamp < 86400000) return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    return d.toLocaleDateString();
  };

  return (
    <div className="flex-1 flex flex-col items-center bg-muted overflow-y-auto px-4 sm:px-8 pt-12 pb-24 relative">
      <div className="w-full max-w-5xl">
        <h1 className="text-3xl font-display font-bold text-foreground leading-tight">
          {t('all_chats.title', '历史对话管理')}
        </h1>
        <p className="mt-2 text-[15px] text-muted-foreground max-w-2xl">
          {t('all_chats.subtitle', '管理并且清理您所有的历史探索、代码生成与分析会话。')}
        </p>

        {/* Search & Actions Bar */}
        <div className="mt-8 flex flex-col gap-4 lg:flex-row lg:items-center">
          <div className="relative w-full min-w-0 lg:w-auto lg:flex-1">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
            <input
              type="text"
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              placeholder={t('all_chats.search_placeholder', '搜索会话标题...')}
              className="h-10 w-full pl-9 pr-4 py-2.5 bg-card border border-border rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-primary/20 transition-all text-foreground"
            />
            {searchQuery && (
              <button onClick={() => setSearchQuery('')} className="absolute right-3 top-1/2 -translate-y-1/2">
                <X className="w-4 h-4 text-muted-foreground hover:text-foreground" />
              </button>
            )}
          </div>
          
          <div className="flex flex-wrap items-center gap-3 lg:shrink-0 lg:justify-end">
            {selectedIds.size > 0 && (
              <span className="text-foreground text-sm font-medium ml-1">
                {selectedIds.size} {t('all_chats.selected_label', '条已选中')}
              </span>
            )}
             <button
                onClick={handleSelectAll}
                aria-label={selectedIds.size > 0 && selectedIds.size === filteredChats.length ? t('all_chats.deselect_all', '取消全选') : t('all_chats.select_all', '全选')}
                title={selectedIds.size > 0 && selectedIds.size === filteredChats.length ? t('all_chats.deselect_all', '取消全选') : t('all_chats.select_all', '全选')}
                className="flex size-10 items-center justify-center border border-border bg-card rounded-lg text-sm font-medium text-muted-foreground hover:bg-muted transition-colors"
                disabled={filteredChats.length === 0}
              >
                {selectedIds.size > 0 && selectedIds.size === filteredChats.length ? (
                  <ListX className="w-4 h-4 text-primary" aria-hidden="true" />
                ) : (
                  <ListChecks className="w-4 h-4" aria-hidden="true" />
                )}
                
              </button>

              {selectedIds.size > 0 && (
                <>

                  
                  <button
                    onClick={() => setIsConfirmOpen(true)}
                    aria-label={t('common.delete')}
                    title={t('common.delete')}
                    className="flex items-center justify-center size-10 rounded-lg bg-[#EF4444]/10 text-[#EF4444] text-sm font-bold hover:bg-[#EF4444]/20 transition-all ml-2"
                  >
                    <Trash2 className="w-4 h-4" aria-hidden="true" />
                  </button>

                  <button 
                    onClick={() => setSelectedIds(new Set())}
                    aria-label={t('all_chats.cancel', '取消')}
                    title={t('all_chats.cancel', '取消')}
                    className="flex items-center justify-center size-10 rounded-lg text-sm font-medium text-muted-foreground hover:bg-border/50 transition-colors"
                  >
                    <X className="w-4 h-4" aria-hidden="true" />
                  </button>
                </>
              )}
          </div>
        </div>

        {/* List Body */}
        <div className="mt-4 bg-card border border-border rounded-2xl overflow-hidden">
          {filteredChats.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-24 text-muted-foreground">
              <MessageSquare className="w-12 h-12 mb-4 opacity-20" />
              <p>{t('all_chats.no_results', '暂未找到包含该关键词的对话')}</p>
            </div>
          ) : (
            <div className="divide-y divide-border/50">
              {filteredChats.map(chat => (
                <div
                  key={chat.id}
                  onClick={() => onLoadConversation(chat.id)}
                  className="flex items-center group cursor-pointer hover:bg-muted/50 transition-colors"
                >
                  <div 
                    className="p-4 pr-2 cursor-pointer"
                    onClick={(e) => handleToggleSelect(chat.id, e)}
                  >
                    {selectedIds.has(chat.id) ? (
                      <CheckSquare className="w-5 h-5 text-primary" />
                    ) : (
                      <Square className="w-5 h-5 text-[#C4C0BE] group-hover:text-muted-foreground transition-colors" />
                    )}
                  </div>
                  <div className="flex-1 py-4 px-2 min-w-0">
                    <h3 className="text-[15px] font-semibold text-foreground truncate pr-4">
                      {chat.title}
                    </h3>
                    <div className="flex items-center gap-4 mt-1 text-xs text-muted-foreground">
                      <div className="flex items-center gap-1.5">
                        <Calendar className="w-3.5 h-3.5" />
                        {formatDate(new Date(chat.updatedAt).getTime())}
                      </div>
                      <div className="flex items-center gap-1.5">
                        <MessageSquare className="w-3.5 h-3.5" />
                        {chat.messageCount} {t('all_chats.table.messages', '消息数')}
                      </div>
                    </div>
                  </div>
                  <div className="p-4 pl-2 opacity-0 group-hover:opacity-100 transition-opacity">
                    <ChevronRight className="w-5 h-5 text-muted-foreground/60" />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Dialog for deletion confirmation */}

      <Dialog open={isConfirmOpen} onOpenChange={setIsConfirmOpen}>
        <DialogContent className="sm:max-w-[460px] sm:rounded-[16px] gap-0 p-6">
          <DialogHeader>
            <DialogTitle className="text-2xl font-bold text-foreground">{t('all_chats.confirm_delete_title', '确认清除历史记录')}</DialogTitle>
            <DialogDescription className="pt-3 text-base text-muted-foreground leading-relaxed">
              {t('all_chats.confirm_delete_desc', { count: selectedIds.size })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="mt-10 flex sm:justify-end gap-3">
            <button
              onClick={() => setIsConfirmOpen(false)}
              className="px-8 py-2.5 rounded-[12px] border border-border text-sm font-bold text-muted-foreground hover:bg-muted transition-colors min-w-[100px]"
            >
              {t('common.cancel')}
            </button>
            <button
              onClick={handleDeleteConfirm}
              className="px-8 py-2.5 rounded-[12px] bg-[#EF4444] text-sm font-bold text-white hover:bg-[#D93636] transition-all shadow-[0_4px_12px_rgba(239,68,68,0.05)] min-w-[100px]"
            >
              {t('common.delete')}
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
