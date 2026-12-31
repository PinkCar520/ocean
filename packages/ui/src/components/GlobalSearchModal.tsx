import React, { useState, useEffect, useRef } from 'react';
import { Search, MessageSquare, CornerDownLeft, FolderRoot } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Dialog, DialogContent, DialogTitle } from './ui/dialog';
import { cn } from '../lib/utils';
import { CHAT_OVERLAY_ROW, CHAT_OVERLAY_HIGHLIGHT } from './ui/overlay-styles';
import type { ConversationSearchResult } from '../lib/useConversations';

interface GlobalSearchModalProps {
  isOpen: boolean;
  onClose: () => void;
  conversations: any[];
  projects?: any[];
  onSelectChat: (id: string) => void;
  onSelectProject?: (id: string) => void;
  /** docs/architecture/session-reliability.md title + body search, server + local merged. */
  onSearchConversations?: (
    query: string,
  ) => Promise<ConversationSearchResult>;
}

export function GlobalSearchModal({
  isOpen,
  onClose,
  conversations,
  projects = [],
  onSelectChat,
  onSelectProject,
  onSearchConversations
}: GlobalSearchModalProps) {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const [searchResult, setSearchResult] =
    useState<ConversationSearchResult | null>(null);
  const [searching, setSearching] = useState(false);
  const searchSeqRef = useRef(0);

  // Non-empty query searches title + body on both sides (docs/architecture/session-reliability.md);
  // the empty query keeps the recent list below.
  useEffect(() => {
    const needle = query.trim();
    if (!isOpen || !needle || !onSearchConversations) {
      setSearchResult(null);
      setSearching(false);
      return;
    }
    const seq = ++searchSeqRef.current;
    setSearching(true);
    const timer = setTimeout(() => {
      void onSearchConversations(needle)
        .then((result) => {
          if (searchSeqRef.current !== seq) return;
          setSearchResult(result);
          setSearching(false);
        })
        .catch(() => {
          if (searchSeqRef.current !== seq) return;
          setSearchResult({
            hits: [], serverFailed: true, localFailed: true,
            localUnreadableCount: 0, sideUnreadableCount: 0,
            truncated: false,
          });
          setSearching(false);
        });
    }, 250);
    return () => clearTimeout(timer);
  }, [isOpen, onSearchConversations, query]);

  // Filter and Combine Results
  const filtered = React.useMemo(() => {
    const lowerQ = query.toLowerCase().trim();
    
    const filteredProjects = projects
      .filter(p => !lowerQ || p.name.toLowerCase().includes(lowerQ))
      .map(p => ({ ...p, type: 'project' as const }));

    const filteredChats = lowerQ && onSearchConversations
      ? (searchResult?.hits ?? []).map(c => ({ ...c, type: 'chat' as const }))
      : conversations
          .filter(c => !lowerQ || c.title.toLowerCase().includes(lowerQ))
          .map(c => ({ ...c, type: 'chat' as const }));

    // Limit and Combine: Projects first, then Chats
    return [
      ...filteredProjects.slice(0, 5),
      ...filteredChats.slice(0, lowerQ && onSearchConversations ? 20 : 10)
    ];
  }, [conversations, onSearchConversations, projects, query, searchResult]);

  // Reset state when opened
  useEffect(() => {
    if (isOpen) {
      setQuery('');
      setSelectedIndex(0);
      setTimeout(() => inputRef.current?.focus(), 100);
    }
  }, [isOpen]);

  // Handle keyboard navigation
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!isOpen) return;

      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSelectedIndex(prev => Math.min(prev + 1, filtered.length - 1));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSelectedIndex(prev => Math.max(prev - 1, 0));
      } else if (e.key === 'Enter' && filtered.length > 0) {
        e.preventDefault();
        const item = filtered[selectedIndex];
        if (item.type === 'project') {
          onSelectProject?.(item.id);
        } else {
          onSelectChat(item.id);
        }
        onClose();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, filtered, selectedIndex, onSelectChat, onSelectProject, onClose]);

  // Reset selected index when query changes
  useEffect(() => {
    setSelectedIndex(0);
  }, [query]);

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        aria-describedby={undefined}
        showCloseButton={false}
        className="w-[calc(100%_-_2rem)] max-w-[640px] p-0 gap-0 overflow-hidden top-[15%] translate-y-0"
      >
        <DialogTitle className="sr-only">Command Center</DialogTitle>
        <div className="flex min-h-0 flex-col max-h-[80vh]">
          {/* Search Input Area */}
          <div className="flex items-center px-4 py-4 border-b border-border/70 gap-3">
            <Search className="size-4 text-muted-foreground" />
            <input
              ref={inputRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('search_modal.placeholder', '搜索项目、任务或对话...')}
              className="min-w-0 flex-1 bg-transparent border-none outline-none text-[15px] font-medium text-foreground placeholder:text-muted-foreground/80 placeholder:font-normal"
            />
            <div className="hidden sm:flex px-2 py-1 rounded-lg text-[11px] font-medium text-muted-foreground bg-muted/60">
              ESC
            </div>
          </div>

          {/* Results Area */}
          <div className="min-h-0 flex-1 overflow-y-auto p-2">
            {searchResult && (searchResult.serverFailed
              || searchResult.localFailed
              || searchResult.localUnreadableCount > 0
              || searchResult.truncated
              || searchResult.hits.length > 20) && (
              <div role="alert" className="mb-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                {searchResult.serverFailed && searchResult.localFailed
                  && searchResult.hits.length === 0
                  ? t('sidebar.search_failed')
                  : (searchResult.truncated
                      || searchResult.hits.length > 20)
                    && !searchResult.serverFailed
                    && !searchResult.localFailed
                    && searchResult.localUnreadableCount === 0
                    ? t('sidebar.search_truncated')
                    : t('sidebar.search_incomplete', {
                      sides: [
                        ...(searchResult.serverFailed
                          ? [t('sidebar.side_server')] : []),
                        ...(searchResult.localFailed
                          || searchResult.localUnreadableCount > 0
                          ? [t('sidebar.side_local')] : []),
                      ].join(' / '),
                    })}
              </div>
            )}
            {filtered.length === 0 ? (
              <div className="py-16 text-center text-muted-foreground/80 text-[15px]">
                {searching
                  ? t('sidebar.searching')
                  : query.trim() && onSearchConversations
                    ? (searchResult?.serverFailed
                        && searchResult?.localFailed
                        ? t('sidebar.search_failed')
                        : t('sidebar.search_no_results'))
                    : '没有找到相关内容'}
              </div>
            ) : (
              <div className="flex flex-col space-y-1">
                {filtered.map((item, index) => {
                  const isSelected = index === selectedIndex;
                  const isProject = item.type === 'project';
                  
                  // Show Header
                  const showHeader = index === 0 || (item.type !== filtered[index - 1].type);
                  
                  return (
                    <React.Fragment key={`${item.type}-${item.id}`}>
                      {showHeader && (
                        <div className="px-3 py-2 text-[11px] font-medium text-muted-foreground mt-1">
                          {isProject ? '企业工作空间 (Projects)' : '历史会话 (Chats)'}
                        </div>
                      )}
                      <div
                        onClick={() => {
                          if (isProject) onSelectProject?.(item.id);
                          else onSelectChat(item.id);
                          onClose();
                        }}
                        onMouseEnter={() => setSelectedIndex(index)}
                        className={cn(CHAT_OVERLAY_ROW, 'flex min-h-9 items-center justify-between gap-2 px-3 py-2 cursor-pointer', isSelected && CHAT_OVERLAY_HIGHLIGHT)}
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          {isProject ? (
                            <FolderRoot className={`w-4 h-4 shrink-0 ${isSelected ? 'text-primary' : 'text-muted-foreground/80'}`} />
                          ) : (
                            <MessageSquare className={`w-4 h-4 shrink-0 ${isSelected ? 'text-foreground' : 'text-muted-foreground/80'}`} />
                          )}
                          <div className="flex flex-col min-w-0">
                            <span className="text-sm truncate text-foreground font-medium">
                              {isProject ? item.name : item.title}
                            </span>
                            {isProject && (
                              <span className="text-[11px] text-muted-foreground">
                                {item.category} • 激活此空间开始编排
                              </span>
                            )}
                            {!isProject && item.snippet && (
                              <span className="text-[11px] text-muted-foreground truncate">
                                {item.snippet}
                              </span>
                            )}
                            {!isProject && item.status === 'archived' && (
                              <span className="text-[10px] font-medium text-muted-foreground">
                                {t('sidebar.archived')}
                              </span>
                            )}
                          </div>
                        </div>

                        {isSelected && (
                          <div className="flex shrink-0 items-center gap-2">
                            <span className="text-[10px] font-bold text-primary uppercase tracking-tighter">
                              {isProject ? '立即激活' : '查看对话'}
                            </span>
                            <CornerDownLeft className="w-3.5 h-3.5 text-primary" />
                          </div>
                        )}
                      </div>
                    </React.Fragment>
                  );
                })}
              </div>
            )}
          </div>

          <div className="px-4 py-3 border-t border-border/70 flex items-center justify-between">
            <span className="text-[12px] font-medium text-muted-foreground/80">
              使用 ↑↓ 导航, Enter 选择, Esc 关闭
            </span>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
