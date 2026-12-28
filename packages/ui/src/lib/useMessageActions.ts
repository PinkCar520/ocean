'use client';

import { useCallback, useState } from 'react';
import type { ChatHost } from './chat-host';
import type { useChatSession } from './useChatSession';

/** Skill parts of a user message (issue 12): the composer pick rides
 * the message as a {type:'skill'} part in both environments, so a
 * resend can carry it and the retry turn restores skill activation
 * (cloud: Gateway skillIds from parts; local: skillName option). */
export function skillPartsOf(message: any): Array<{ type: 'skill'; name: string; provider: string }> {
  if (!Array.isArray(message?.parts)) return [];
  return message.parts.flatMap((part: any) =>
    part?.type === 'skill' && typeof part.name === 'string' && part.name
      ? [{ type: 'skill' as const, name: part.name, provider: part.provider ?? 'ocean' }]
      : []);
}

export function skillNameOf(message: any): string | undefined {
  return skillPartsOf(message)[0]?.name;
}

/** Parts for a resent user message: original skill pick first, then
 * the (possibly edited) text — the same shape the composer sends. */
export function resendParts(message: any, text: string) {
  return [
    ...skillPartsOf(message),
    ...(text ? [{ type: 'text' as const, text }] : []),
  ];
}

export function useMessageActions({ host, messages, fullTree, sendMessage, isLoading, localSend }: Pick<ReturnType<typeof useChatSession>, 'messages' | 'fullTree' | 'sendMessage' | 'isLoading'> & {
  host: ChatHost;
  /** Desktop-local resend (issue 12): local turns have no Gateway
   * branch, so regenerate/retry/edit resend as a new local turn
   * carrying the original skillName. Absent on cloud sessions. */
  localSend?: (text: string, skillName?: string) => Promise<boolean>;
}) {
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

  // One resend shape for regenerate/retry/edit (issue 12): the
  // original skill pick always rides along, in either environment.
  const resend = useCallback(async (source: any, text: string) => {
    if (localSend) {
      await localSend(text, skillNameOf(source));
      return;
    }
    await sendMessage({
      content: text,
      role: 'user',
      parts: resendParts(source, text),
      experimental_attachments: source.experimental_attachments,
    } as any, {
      body: { parentId: source.parentId }
    });
  }, [localSend, sendMessage]);

  const handleRegenerate = useCallback(async (msgId: string) => {
    if (isLoading) return;
    if (localSend) {
      const index = messages.findIndex(m => m.id === msgId);
      const userMsg = index > 0
        ? [...messages.slice(0, index)].reverse().find(m => m.role === 'user')
        : undefined;
      if (!userMsg) return;
      try {
        await resend(userMsg, userMsg.content);
      } catch (err) {
        console.error('Regenerate failed:', err);
      }
      return;
    }
    const currentMsg = fullTree.find(m => m.id === msgId);
    if (!currentMsg) return;

    const userMsgId = currentMsg.parentId;
    if (!userMsgId) return;

    const userMsg = fullTree.find(m => m.id === userMsgId);
    if (!userMsg) return;

    try {
      await resend(userMsg, userMsg.content);
    } catch (err) {
      console.error('Regenerate failed:', err);
    }
  }, [isLoading, fullTree, messages, localSend, resend]);

  const handleRetry = useCallback(async () => {
    if (messages.length === 0) return;
    const lastMsg = messages[messages.length - 1];
    if (lastMsg.role !== 'user') return;

    try {
      await resend(lastMsg, lastMsg.content);
    } catch (err) {
      console.error('Retry failed:', err);
    }
  }, [messages, resend]);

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
    const currentMsg = localSend
      ? messages.find(m => m.id === msgId)
      : fullTree.find(m => m.id === msgId);
    if (!currentMsg) return;

    try {
      await resend(currentMsg, trimmed);
    } catch (err) {
      console.error('Edit submit failed:', err);
    }
    cancelEdit();
  }, [editText, fullTree, messages, localSend, resend, cancelEdit]);

  return { copiedId, copyToClipboard, messageFeedback, setMessageFeedback, editingMessageId, editText, setEditText, startEditing, cancelEdit, submitEdit, handleRegenerate, handleRetry };
}
