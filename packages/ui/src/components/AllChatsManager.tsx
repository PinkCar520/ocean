import React, { useState, useMemo, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Search, MessageSquare, Calendar, Trash2, X, CheckSquare, Square, ListChecks, ChevronRight } from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { ConfirmDialog } from './ui/confirm-dialog';
import type {
  ConversationSearchResult, ConversationSummary,
} from '../lib/useConversations';
import {
  pruneSearchHits, type SessionActionError,
} from '../lib/session-reliability';
import { isLifeConversation } from '../lib/space-filter';

interface AllChatsManagerProps {
  conversations: ConversationSummary[];
  onLoadConversation: (id: string) => void;
  onDeleteConversations: (
    ids: string[],
  ) => Promise<{ deleted: string[]; failed: string[] }> | void;
  /** docs/architecture/session-reliability.md title + body search, server + local merged. */
  onSearchConversations?: (
    query: string,
  ) => Promise<ConversationSearchResult>;
  actionError?: SessionActionError | null;
  onRetryAction?: () => void;
}

export function AllChatsManager({
  conversations,
  onLoadConversation,
  onDeleteConversations,
  onSearchConversations,
  actionError,
  onRetryAction,
}: AllChatsManagerProps) {
  const { t } = useTranslation();
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [isConfirmOpen, setIsConfirmOpen] = useState(false);

  const [searchResult, setSearchResult] =
    useState<ConversationSearchResult | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchNonce, setSearchNonce] = useState(0);
  const searchSeqRef = useRef(0);
  useEffect(() => {
    const needle = searchQuery.trim();
    if (!needle || !onSearchConversations) {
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
  }, [onSearchConversations, searchNonce, searchQuery]);

  const filteredChats = useMemo(() => {
    if (!searchQuery.trim()) return conversations;
    if (onSearchConversations) return searchResult?.hits ?? [];
    const lowerQ = searchQuery.toLowerCase();
    return conversations.filter(c => c.title.toLowerCase().includes(lowerQ));
  }, [conversations, onSearchConversations, searchQuery, searchResult]);

  const handleToggleSelect = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const next = new Set(selectedIds);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelectedIds(next);
  };

  const allVisibleSelected = filteredChats.length > 0 && filteredChats.every(chat => selectedIds.has(chat.id));

  const handleSelectAll = () => {
    setSelectedIds(new Set(filteredChats.map(c => c.id)));
  };

  const handleDeleteConfirm = async () => {
    const result = await onDeleteConversations(Array.from(selectedIds));
    // Failed items rolled back in the list and stay selected (docs/architecture/session-reliability.md).
    setSelectedIds(new Set(result?.failed ?? []));
    setIsConfirmOpen(false);
    // Search hits are held state: prune deleted rows at once and
    // re-run the search so results never resurrect them (docs/architecture/session-reliability.md).
    if (result?.deleted.length) {
      const deleted = new Set(result.deleted);
      setSearchResult((previous) => previous
        ? { ...previous, hits: pruneSearchHits(previous.hits, deleted) }
        : previous);
      setSearchNonce((nonce) => nonce + 1);
    }
  };

  const formatDate = (timestamp: number) => {
    const d = new Date(timestamp);
    if (Date.now() - timestamp < 86400000) return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    return d.toLocaleDateString();
  };

  return (
    <div className="flex-1 flex flex-col items-center bg-muted overflow-y-auto px-4 sm:px-8 pt-12 pb-24 relative">
      <div className="w-full max-w-5xl">
        <h1 className="text-2xl font-sans font-medium tracking-tight text-foreground leading-tight">
          {t('all_chats.title', '历史会话')}
        </h1>
        <p className="mt-1.5 font-sans text-sm font-normal text-muted-foreground max-w-2xl">
          {t('all_chats.subtitle', '查看、搜索和管理您的历史会话。')}
        </p>

        {/* Search & Actions Bar */}
        <div className="mt-8 flex flex-col gap-4 lg:flex-row lg:items-center">
          <div className="flex flex-wrap items-center gap-3 lg:shrink-0 lg:justify-start">
            {!allVisibleSelected && (
              <button
                onClick={handleSelectAll}
                aria-label={t('all_chats.select_all', '全选')}
                title={t('all_chats.select_all', '全选')}
                className="flex size-9 shrink-0 items-center justify-center border border-border bg-card rounded-lg text-sm font-medium text-muted-foreground hover:bg-muted transition-colors"
                disabled={filteredChats.length === 0}
              >
                <ListChecks className="size-4 shrink-0" aria-hidden="true" />
              </button>
            )}

              {selectedIds.size > 0 && (
                <>
                  <button 
                    onClick={() => setSelectedIds(new Set())}
                    aria-label={t('all_chats.cancel', '取消')}
                    title={t('all_chats.cancel', '取消')}
                    className="flex items-center justify-center size-9 shrink-0 rounded-lg text-sm font-medium text-muted-foreground hover:bg-border/50 transition-colors"
                  >
                    <X className="size-4 shrink-0" aria-hidden="true" />
                  </button>

                  <button
                    onClick={() => setIsConfirmOpen(true)}
                    aria-label={t('common.delete')}
                    title={t('common.delete')}
                    className="flex items-center justify-center size-9 shrink-0 rounded-lg bg-status-danger-tint/10 text-status-danger text-sm font-bold hover:bg-status-danger-tint/20 transition-all"
                  >
                    <Trash2 className="size-4 shrink-0" aria-hidden="true" />
                  </button>
                </>
              )}
            {selectedIds.size > 0 && (
              <span className="text-foreground text-sm font-medium">
                {selectedIds.size} {t('all_chats.selected_label', '条已选中')}
              </span>
            )}
          </div>
          <div className="relative w-full min-w-0 lg:ml-auto lg:max-w-sm lg:flex-1">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-4 shrink-0 text-muted-foreground" />
            <input
              type="text"
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              placeholder={t('all_chats.search_placeholder', '搜索会话标题...')}
              className="h-9 w-full pl-9 pr-4 py-0 bg-card border border-border rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-primary/20 transition-all text-foreground"
            />
            {searchQuery && (
              <button onClick={() => setSearchQuery('')} className="absolute right-3 top-1/2 -translate-y-1/2">
                <X className="size-4 shrink-0 text-muted-foreground hover:text-foreground" />
              </button>
            )}
          </div>
        </div>

        {actionError && (
          <div role="alert" className="mt-4 flex items-start justify-between gap-3 rounded-xl border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">
            <span>{t('sidebar.action_failed', {
              action: t(`sidebar.action_${actionError.kind}`),
              sides: actionError.failedSides
                .map((side) => t(`sidebar.side_${side}`)).join(' / '),
            })}</span>
            {onRetryAction && (
              <button type="button" onClick={onRetryAction} className="shrink-0 font-medium underline">
                {t('common.retry')}
              </button>
            )}
          </div>
        )}
        {searchResult && (searchResult.serverFailed
          || searchResult.localFailed
          || searchResult.localUnreadableCount > 0
          || searchResult.truncated) && (
          <div role="alert" className="mt-4 rounded-xl border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">
            {searchResult.serverFailed && searchResult.localFailed
              && searchResult.hits.length === 0
              ? t('sidebar.search_failed')
              : searchResult.truncated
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

        {/* List Body */}
        <div className="mt-4 bg-card border border-border rounded-2xl overflow-hidden">
          {filteredChats.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-24 text-muted-foreground">
              <MessageSquare className="w-12 h-12 mb-4 opacity-20" />
              <p>{searching
                ? t('sidebar.searching')
                : searchQuery.trim() && onSearchConversations
                  ? (searchResult?.serverFailed && searchResult?.localFailed
                      ? t('sidebar.search_failed')
                      : t('sidebar.search_no_results'))
                  : t('all_chats.no_results', '暂未找到包含该关键词的对话')}</p>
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
                      <CheckSquare className="size-4 shrink-0 text-primary" />
                    ) : (
                      <Square className="size-4 shrink-0 text-muted-foreground/50 group-hover:text-muted-foreground transition-colors" />
                    )}
                  </div>
                  <div className="flex-1 py-4 px-2 min-w-0">
                    <h3 className="text-sm font-medium text-foreground truncate pr-4 flex items-center gap-2">
                      <span className="truncate">{chat.title}</span>
                      {chat.status === 'archived' && (
                        <span className="shrink-0 inline-flex items-center rounded-full border border-border/60 px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                          {t('sidebar.archived')}
                        </span>
                      )}
                      {isLifeConversation(chat) && (
                        <span className="shrink-0 inline-flex items-center rounded-full border border-border/60 px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                          {t('space.life', '生活')}
                        </span>
                      )}
                    </h3>
                    {(chat as { snippet?: string }).snippet && (
                      <p className="mt-1 text-xs text-muted-foreground truncate">
                        {(chat as { snippet?: string }).snippet}
                      </p>
                    )}
                    <div className="flex items-center gap-4 mt-1 text-xs text-muted-foreground">
                      <div className="flex items-center gap-1.5">
                        <Calendar className="size-4 shrink-0" />
                        {formatDate(new Date(chat.updatedAt).getTime())}
                      </div>
                      <div className="flex items-center gap-1.5">
                        <MessageSquare className="size-4 shrink-0" />
                        {chat.messageCount} {t('all_chats.table.messages', '消息数')}
                      </div>
                    </div>
                  </div>
                  <div className="p-4 pl-2 opacity-0 group-hover:opacity-100 transition-opacity">
                    <ChevronRight className="size-4 shrink-0 text-muted-foreground/60" />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Dialog for deletion confirmation */}

      <ConfirmDialog
        open={isConfirmOpen}
        onOpenChange={setIsConfirmOpen}
        title={t('all_chats.confirm_delete_title', '确认清除历史记录')}
        description={t('all_chats.confirm_delete_desc', { count: selectedIds.size })}
        cancelLabel={t('common.cancel')}
        confirmLabel={t('common.delete')}
        onConfirm={handleDeleteConfirm}
      />
    </div>
  );
}
