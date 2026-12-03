'use client';

import React from 'react';
import { motion } from 'framer-motion';
import { AlertCircle, RotateCcw, Sparkles } from 'lucide-react';
import { ThinkingList } from '../ThinkingList';
import { ChatMessage } from './ChatMessage';

type MessageProps = Omit<React.ComponentProps<typeof ChatMessage>, 'message' | 'idx' | 'isLast' | 'isLoading'>;
export function ChatMessageList({ messages, visibleMessages, pendingApproval, pendingInquiry, isLoading, isLocalThinking, error, handleRetry, messageProps }: {
  messages: any[]; visibleMessages: any[]; pendingApproval: unknown; pendingInquiry: unknown;
  isLoading: boolean; isLocalThinking: boolean; error?: Error | null; handleRetry: () => void; messageProps: MessageProps;
}) {
  const { reducedMotion, t } = messageProps;
  return (
                <div key="chat-messages" className="flex flex-col w-full">
                  {visibleMessages.map((m, idx, arr) => (
                      <ChatMessage
                        key={m.id || idx}
                        message={m}
                        idx={idx}
                        isLast={idx === arr.length - 1}
                        isLoading={isLoading && !pendingApproval && !pendingInquiry}
                        {...messageProps}
                      />
                    ))}

                  {/* Error Banner */}
                  {error && (
                    <motion.div
                      {...(reducedMotion ? { initial: false, animate: { opacity: 1 } } : { initial: { opacity: 0, y: 10 }, animate: { opacity: 1, y: 0 } })}
                      className="flex w-full gap-4 items-start mb-8"
                    >
                      <div className="w-8 h-8 rounded-[10px] bg-status-danger-tint/10 flex items-center justify-center shrink-0 mt-1">
                        <AlertCircle className="w-4 h-4 text-status-danger" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="bg-status-danger-tint/10 border border-status-danger-tint/20 rounded-[20px] px-5 py-4">
                          <p className="text-sm font-semibold text-status-danger mb-1">
                            {t('chat.error.title', 'Request failed')}
                          </p>
                          <p className="text-xs text-status-danger/80 break-words">
                            {error.message || t('chat.error.message', 'Something went wrong while generating the response. Please try again.')}
                          </p>
                          <button
                            onClick={() => handleRetry()}
                            className="mt-3 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-destructive text-destructive-foreground text-xs font-semibold hover:bg-destructive/90 active:scale-[0.98] transition-all"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                            {t('chat.error.retry', 'Retry')}
                          </button>
                        </div>
                      </div>
                    </motion.div>
                  )}

                  {/* 当正在提交但 messages 列表还没更新出 assistant 回复时的"先行占位" */}
                  {!pendingApproval && !pendingInquiry && (isLoading || isLocalThinking) && (messages.length === 0 || messages[messages.length - 1]?.role === 'user') && (
                    <motion.div {...(reducedMotion ? { initial: false, animate: { opacity: 1 } } : { initial: { opacity: 0, y: 10 }, animate: { opacity: 1, y: 0 } })} className="flex w-full gap-4 items-start mb-8">
                      <div aria-hidden="true" className="w-8 h-8 flex items-center justify-center text-primary shrink-0 mt-1">
                        <Sparkles className="w-4 h-4" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <ThinkingList steps={[{ label: t('chat.thinking'), status: 'active' }]} />
                      </div>
                    </motion.div>
                  )}
                  <div className="h-px w-full mt-4" />
                </div>
  );
}
