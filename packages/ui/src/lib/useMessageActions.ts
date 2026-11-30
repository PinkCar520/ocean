'use client';

import { useCallback, useState } from 'react';
import type { ChatHost } from './chat-host';
import type { useChatSession } from './useChatSession';

export function useMessageActions({ host, messages, fullTree, sendMessage, isLoading }: Pick<ReturnType<typeof useChatSession>, 'messages' | 'fullTree' | 'sendMessage' | 'isLoading'> & { host: ChatHost }) {
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [messageFeedback, setMessageFeedback] = useState<Record<string, 'up' | 'down'>>({});
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  const [editText, setEditText] = useState('');

  const copyToClipboard = useCallback(async (m: any) => {
    const text = Array.isArray(m.parts)
      ? m.parts.map((p: any) => {
        if (p.type === 'text') return p.text;
        if (p.type === 'skill') return `/${p.name} `;
        return '';
      }).join('')
      : m.content || '';
    try {
      await host.copyText(text);
      setCopiedId(m.id);
      setTimeout(() => setCopiedId(null), 2000);
    } catch {
      setCopiedId(null);
    }
  }, [host]);

  const handleRegenerate = useCallback(async (msgId: string) => {
    if (isLoading) return;
    const currentMsg = fullTree.find(m => m.id === msgId);
    if (!currentMsg) return;

    const userMsgId = currentMsg.parentId;
    if (!userMsgId) return;

    const userMsg = fullTree.find(m => m.id === userMsgId);
    if (!userMsg) return;

    try {
      await sendMessage({
        content: userMsg.content,
        role: 'user',
        experimental_attachments: userMsg.experimental_attachments
      } as any, {
        body: { parentId: userMsg.parentId }
      });
    } catch (err) {
      console.error('Regenerate failed:', err);
    }
  }, [isLoading, fullTree, sendMessage]);

  const handleRetry = useCallback(async () => {
    if (messages.length === 0) return;
    const lastMsg = messages[messages.length - 1];
    if (lastMsg.role !== 'user') return;

    try {
      await sendMessage({
        content: lastMsg.content,
        role: 'user',
        experimental_attachments: lastMsg.experimental_attachments,
      } as any, {
        body: { parentId: lastMsg.parentId }
      });
    } catch (err) {
      console.error('Retry failed:', err);
    }
  }, [messages, sendMessage]);

  const startEditing = useCallback((msgId: string, content: string) => {
    setEditingMessageId(msgId);
    setEditText(content);
  }, []);

  const cancelEdit = useCallback(() => {
    setEditingMessageId(null);
    setEditText('');
  }, []);

  const submitEdit = useCallback(async (msgId: string) => {
    const trimmed = editText.trim();
    if (!trimmed) {
      cancelEdit();
      return;
    }
    const currentMsg = fullTree.find(m => m.id === msgId);
    if (!currentMsg) return;

    try {
      await sendMessage({
        content: trimmed,
        role: 'user',
        experimental_attachments: currentMsg.experimental_attachments,
      } as any, {
        body: { parentId: currentMsg.parentId },
      });
    } catch (err) {
      console.error('Edit submit failed:', err);
    }
    cancelEdit();
  }, [editText, fullTree, sendMessage, cancelEdit]);

  return { copiedId, copyToClipboard, messageFeedback, setMessageFeedback, editingMessageId, editText, setEditText, startEditing, cancelEdit, submitEdit, handleRegenerate, handleRetry };
}
