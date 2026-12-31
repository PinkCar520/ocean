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

/** Editable text of a user message: the text parts (the skill pick
 *  is not text), falling back to the plain content field. Composer
 *  messages always carry parts, so reading content alone would
 *  edit a stale copy. */
export function editableTextOf(message: any): string {
  if (Array.isArray(message?.parts)) {
    const text = message.parts
      .filter((part: any) => part?.type === 'text'
        && typeof part.text === 'string')
      .map((part: any) => part.text)
      .join('\n');
    if (text) return text;
  }
  return typeof message?.content === 'string' ? message.content : '';
}

/** The user message a retry resends: the latest one, wherever it
 *  sits — after a failed turn the last message is the assistant
 *  error, and retry must still find the question. */
export function retrySourceOf(messages: readonly any[]): any | undefined {
  return [...messages].reverse().find(m => m?.role === 'user');
}

export function useMessageActions({ host, messages, fullTree, sendMessage, isLoading, localSend, enqueueResend }: Pick<ReturnType<typeof useChatSession>, 'messages' | 'fullTree' | 'sendMessage' | 'isLoading'> & {
  host: ChatHost;
  /** Desktop-local resend (issue 12): local turns have no Gateway
   * branch, so regenerate/retry/edit resend as a new local turn
   * carrying the original skillName. Absent on cloud sessions. */
  localSend?: (text: string, skillName?: string) => Promise<boolean>;
  /** Queue a resend behind the running turn instead of refusing
   *  it; returns false when the queue is full. */
  enqueueResend?: (
    label: string, run: () => Promise<boolean>,
  ) => boolean;
}) {
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [messageFeedback, setMessageFeedback] = useState<Record<string, 'up' | 'down'>>({});
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  const [editText, setEditText] = useState('');
  const [editError, setEditError] = useState<string | null>(null);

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
  const resend = useCallback(async (
    source: any, text: string,
  ): Promise<boolean> => {
    if (localSend) {
      return localSend(text, skillNameOf(source));
    }
    await sendMessage({
      content: text,
      role: 'user',
      parts: resendParts(source, text),
      experimental_attachments: source.experimental_attachments,
    } as any, {
      body: { parentId: source.parentId }
    });
    return true;
  }, [localSend, sendMessage]);

  /** Run a resend now, or queue it behind the running turn. The
   *  queue entry carries the same snapshot semantics as a queued
   *  composer send: visible, cancellable, failed stays visible. */
  const dispatchResend = useCallback(async (
    source: any, text: string,
  ): Promise<boolean> => {
    if (isLoading && enqueueResend) {
      return enqueueResend(text, () => resend(source, text));
    }
    if (isLoading) return false;
    return resend(source, text);
  }, [enqueueResend, isLoading, resend]);

  const handleRegenerate = useCallback(async (msgId: string) => {
    if (localSend) {
      const index = messages.findIndex(m => m.id === msgId);
      const userMsg = index > 0
        ? [...messages.slice(0, index)].reverse().find(m => m.role === 'user')
        : undefined;
      if (!userMsg) return;
      try {
        await dispatchResend(userMsg, editableTextOf(userMsg));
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
      await dispatchResend(userMsg, editableTextOf(userMsg));
    } catch (err) {
      console.error('Regenerate failed:', err);
    }
  }, [fullTree, messages, localSend, dispatchResend]);

  const handleRetry = useCallback(async () => {
    const source = retrySourceOf(messages);
    if (!source) return;
    try {
      await dispatchResend(source, editableTextOf(source));
    } catch (err) {
      console.error('Retry failed:', err);
    }
  }, [messages, dispatchResend]);

  const startEditing = useCallback((msgId: string, content: string) => {
    setEditingMessageId(msgId);
    setEditText(content);
    setEditError(null);
  }, []);

  const cancelEdit = useCallback(() => {
    setEditingMessageId(null);
    setEditText('');
    setEditError(null);
  }, []);

  const submitEdit = useCallback(async (msgId: string) => {
    const trimmed = editText.trim();
    if (!trimmed) {
      // Empty edit is refused in place, never a silent cancel.
      setEditError('empty');
      return;
    }
    const currentMsg = localSend
      ? messages.find(m => m.id === msgId)
      : fullTree.find(m => m.id === msgId);
    if (!currentMsg) return;

    try {
      const sent = await dispatchResend(currentMsg, trimmed);
      if (!sent) {
        setEditError('failed');
        return;
      }
    } catch (err) {
      console.error('Edit submit failed:', err);
      // The editor stays open with the edited text; closing it
      // would eat the edit on a transient failure.
      setEditError('failed');
      return;
    }
    cancelEdit();
  }, [editText, fullTree, messages, localSend, dispatchResend, cancelEdit]);

  return { copiedId, copyToClipboard, messageFeedback, setMessageFeedback, editingMessageId, editText, setEditText, editError, startEditing, cancelEdit, submitEdit, handleRegenerate, handleRetry };
}
