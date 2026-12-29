import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowUp, FolderPlus, Mic, Paperclip, Plus, Puzzle, Slash, Square,
} from 'lucide-react';
import { cn } from '../../lib/utils';
import { UI_LAYER } from '../ui/layers';
import {
  CHAT_OVERLAY_ROW, CHAT_OVERLAY_SURFACE, OVERLAY_MENU_ROW,
} from '../ui/overlay-styles';
import { ChatMarkdown } from './ChatMarkdown';
import {
  parseSideChatChunk, sideChatTitle,
  type SideChat, type SideChatMessage,
} from '../../lib/activity-data';
import { wireModelId } from '../../lib/model-selection';
import { useInstalledSkills } from '../../lib/useInstalledSkills';
import { useVoiceInput } from '../../lib/useVoiceInput';
import type { LocalSessionBridge } from '../../lib/local-session';
import type { ChatTransport } from '../../lib/chat-host';

type Translate = (key: string, options?: any) => string;

export interface SideChatPaneProps {
  chats: SideChat[];
  activeId: string | null;
  onChatsChange: React.Dispatch<React.SetStateAction<SideChat[]>>;
  onActiveChange: (id: string | null) => void;
  isLocal: boolean;
  bridge?: LocalSessionBridge;
  workspacePath?: string;
  permissionMode: 'manual' | 'auto' | 'bypass';
  selectedModelId: string;
  reasoningEffort?: string;
  token: string | null;
  transport: ChatTransport;
  spaceId?: string;
  search: boolean;
  knowledge: boolean;
  /** Host-discovered skills for local sessions; cloud lists installed. */
  localSkills?: Array<{ name: string; description: string }>;
  onManagePlugins?: () => void;
  readOnly?: boolean;
  t: Translate;
}

async function fileToBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

/**
 * Side chat (DESIGN.md §5.2): quick questions that never enter the
 * main session. Cloud turns ride the existing chat chain as an
 * incognito, session-less request (no session row, no memory);
 * local turns ride the Desktop bridge with their own request id and
 * history, without a session id. The "+" menu mirrors the composer:
 * files/photos and (local) folders and slash-command skills are real,
 * plugins stay visibly unavailable, same as the main composer.
 */
export function SideChatPane({
  chats, activeId, onChatsChange, onActiveChange, isLocal, bridge,
  workspacePath, permissionMode, selectedModelId, reasoningEffort,
  token, transport, spaceId, search, knowledge, localSkills,
  onManagePlugins, readOnly = false, t,
}: SideChatPaneProps) {
  const { installedSkills } = useInstalledSkills(transport.api);
  const skills = isLocal
    ? (localSkills ?? []).map((skill) => ({
        id: skill.name, name: skill.name, description: skill.description,
      }))
    : installedSkills;
  const [input, setInput] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [skillName, setSkillName] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [slashOpen, setSlashOpen] = useState(false);
  const [pluginsOpen, setPluginsOpen] = useState(false);
  const [pluginSearch, setPluginSearch] = useState(search);
  const [pluginKnowledge, setPluginKnowledge] = useState(knowledge);
  const voice = useVoiceInput({
    onResult: (text) => setInput((prev) =>
      prev ? `${prev} ${text}` : text),
    onError: () => setError(t('chat.side_chat.failed', {
      message: t('chat.side_chat.voice'),
    })),
  });
  const [running, setRunning] = useState(false);
  const [toolName, setToolName] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [approval, setApproval] = useState<{
    requestId: string; approvalId: string; toolName: string;
  } | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const localRequestRef = useRef<string | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const active = chats.find((chat) => chat.id === activeId) ?? chats[0]
    ?? null;

  useEffect(() => {
    if (!menuOpen) return;
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node
        && !menuRef.current?.contains(event.target)) setMenuOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [menuOpen]);

  useEffect(() => {
    const list = listRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [active?.messages]);

  const patchChat = (id: string, patch: (chat: SideChat) => SideChat) =>
    onChatsChange((prev) => prev.map(
      (chat) => (chat.id === id ? patch(chat) : chat)));

  const appendAssistant = (id: string, delta: string) =>
    patchChat(id, (chat) => {
      const messages = [...chat.messages];
      const last = messages[messages.length - 1];
      if (last?.role === 'assistant') {
        messages[messages.length - 1] = {
          ...last, content: last.content + delta,
        };
      } else {
        messages.push({ role: 'assistant', content: delta });
      }
      return { ...chat, messages };
    });

  const newChat = () => {
    const chat: SideChat = {
      id: `side-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      title: '', messages: [], additionalDirectories: [],
    };
    onChatsChange((prev) => [...prev, chat]);
    onActiveChange(chat.id);
    setInput('');
    setFiles([]);
    setSkillName(null);
    setError(null);
  };

  const ensureChat = (): SideChat => {
    if (active) return active;
    const chat: SideChat = {
      id: `side-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      title: '', messages: [], additionalDirectories: [],
    };
    onChatsChange((prev) => [...prev, chat]);
    onActiveChange(chat.id);
    return chat;
  };

  const addFolder = async () => {
    setMenuOpen(false);
    if (!isLocal || !bridge?.pickLocalFolder) return;
    const path = await bridge.pickLocalFolder().catch(() => null);
    if (!path) return;
    if (bridge.checkLocalWorkspaceTrust) {
      const trust = await bridge.checkLocalWorkspaceTrust(path, true)
        .catch(() => null);
      if (!trust?.trusted) {
        setError(t('chat.side_chat.failed', { message: path }));
        return;
      }
    }
    const chat = ensureChat();
    patchChat(chat.id, (prev) => ({
      ...prev,
      additionalDirectories: prev.additionalDirectories.includes(path)
        ? prev.additionalDirectories
        : [...prev.additionalDirectories, path],
    }));
  };

  const stop = () => {
    abortRef.current?.abort();
    if (localRequestRef.current) {
      void bridge?.cancelLocalChat(localRequestRef.current)
        .catch(() => undefined);
    }
  };

  const sendCloud = async (
    chat: SideChat, history: SideChatMessage[], prompt: string,
    pendingFiles: File[],
  ) => {
    const attachments: Array<{
      id: string; name: string; contentType: string; url: string;
    }> = [];
    for (const file of pendingFiles) {
      const formData = new FormData();
      formData.append('file', file);
      const data = await transport.api.post<any>('/api/upload', formData);
      attachments.push({
        id: data.id,
        name: data.originalName || file.name,
        contentType: data.mimetype || file.type
          || 'application/octet-stream',
        url: data.url,
      });
    }
    const messages = [
      ...history.map((message, index) => ({
        id: `${chat.id}-${index}`,
        role: message.role,
        parts: [{ type: 'text', text: message.content }],
      })),
      {
        id: `${chat.id}-${history.length}`,
        role: 'user',
        parts: [
          ...(skillName
            ? [{ type: 'skill', name: skillName, provider: 'ocean' }]
            : []),
          { type: 'text', text: prompt },
        ],
        ...(attachments.length
          ? { experimental_attachments: attachments } : {}),
      },
    ];
    const controller = new AbortController();
    abortRef.current = controller;
    const response = await transport.fetch('/api/chat', {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        ...(token && token !== 'cookie'
          ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({
        messages,
        modelId: wireModelId(selectedModelId),
        reasoningEffort,
        // Incognito chain: no session row, no memory, no parent —
        // the main conversation is untouched.
        sessionId: null,
        incognito: true,
        parentId: null,
        spaceId,
        search: pluginSearch,
        knowledge: pluginKnowledge,
        interactionMode: permissionMode,
      }),
    });
    if (!response.ok || !response.body) {
      throw new Error(`HTTP ${response.status}`);
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        const chunk = parseSideChatChunk(line);
        if (chunk.textDelta) appendAssistant(chat.id, chunk.textDelta);
        if (chunk.toolName) setToolName(chunk.toolName);
        if (chunk.error) throw new Error(chunk.error);
      }
    }
    if (buffer) {
      const chunk = parseSideChatChunk(buffer);
      if (chunk.textDelta) appendAssistant(chat.id, chunk.textDelta);
    }
  };

  const sendLocal = async (
    chat: SideChat, history: SideChatMessage[], prompt: string,
    pendingFiles: File[],
  ) => {
    if (!bridge) throw new Error('Local bridge unavailable');
    const attachments = await Promise.all(pendingFiles.map(async (file) => ({
      name: file.name,
      mediaType: file.type || 'application/octet-stream',
      dataBase64: await fileToBase64(file),
    })));
    const requestId = `side-${crypto.randomUUID()}`;
    localRequestRef.current = requestId;
    const unsubscribe = bridge.onLocalChatEvent(({ requestId: id, event }) => {
      if (id !== requestId) return;
      if (event.type === 'text') appendAssistant(chat.id, event.delta);
      else if (event.type === 'tool' && event.phase === 'call') {
        setToolName(event.name);
      } else if (event.type === 'approval-request') {
        setApproval({
          requestId, approvalId: event.approvalId, toolName: event.toolName,
        });
      } else if (event.type === 'error') {
        setError(t('chat.side_chat.failed', { message: event.message }));
      }
    });
    try {
      await bridge.localChat({
        requestId,
        prompt,
        history: history.map(({ role, content }) => ({ role, content })),
        // No sessionId: the turn is not persisted into the main
        // session or its local history.
        workspace: workspacePath,
        permissionMode,
        modelId: wireModelId(selectedModelId),
        reasoningEffort: reasoningEffort as
          'low' | 'high' | 'max' | undefined,
        attachments: attachments.length ? attachments : undefined,
        additionalDirectories: chat.additionalDirectories.length
          ? chat.additionalDirectories : undefined,
        skillName: skillName ?? undefined,
        webSearch: pluginSearch,
        knowledge: pluginKnowledge,
      });
    } finally {
      unsubscribe();
      localRequestRef.current = null;
      setApproval(null);
    }
  };

  const send = async () => {
    const prompt = input.trim();
    if ((!prompt && files.length === 0) || running || readOnly) return;
    const chat = ensureChat();
    const history = chat.messages;
    const pendingFiles = files;
    setInput('');
    setFiles([]);
    setError(null);
    setToolName(null);
    patchChat(chat.id, (prev) => ({
      ...prev,
      title: prev.title || sideChatTitle(prompt),
      messages: [...prev.messages, {
        role: 'user',
        content: prompt,
        attachmentNames: pendingFiles.map((file) => file.name),
      }],
    }));
    setRunning(true);
    try {
      if (isLocal) await sendLocal(chat, history, prompt, pendingFiles);
      else await sendCloud(chat, history, prompt, pendingFiles);
    } catch (err) {
      if (!(err instanceof Error && err.name === 'AbortError')) {
        setError(t('chat.side_chat.failed', {
          message: err instanceof Error ? err.message : String(err),
        }));
      }
    } finally {
      setRunning(false);
      setToolName(null);
      abortRef.current = null;
    }
  };

  const menuRow = (
    id: string, icon: React.ReactNode, label: string,
    onSelect?: () => void, disabledReason?: string,
  ) => (
    <button key={id} type="button" role="menuitem"
      data-side-chat-menu={id} disabled={Boolean(disabledReason)}
      onClick={onSelect}
      className={cn(CHAT_OVERLAY_ROW, OVERLAY_MENU_ROW,
        'flex w-full items-center text-left text-foreground disabled:opacity-50')}>
      {icon}
      <span className="min-w-0 flex-1">
        <span className="block truncate">{label}</span>
        {disabledReason && (
          <span className="block text-xs text-muted-foreground">
            {disabledReason}
          </span>
        )}
      </span>
    </button>
  );

  return (
    <div data-side-chat-pane className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-1 px-3 pb-2 pt-2">
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
          {chats.map((chat) => (
            <button key={chat.id} type="button" data-side-chat-item={chat.id}
              onClick={() => onActiveChange(chat.id)}
              className={cn(
                'max-w-36 shrink-0 truncate rounded-full px-2.5 py-1 text-xs',
                active?.id === chat.id
                  ? 'bg-muted text-foreground'
                  : 'text-muted-foreground hover:bg-muted/60')}>
              {chat.title || t('chat.side_chat.untitled')}
            </button>
          ))}
        </div>
        <button type="button" onClick={newChat}
          aria-label={t('chat.side_chat.new')} title={t('chat.side_chat.new')}
          className="shrink-0 rounded-lg p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground">
          <Plus className="size-4" />
        </button>
      </div>

      <div ref={listRef} data-side-chat-messages
        className="min-h-0 flex-1 space-y-3 overflow-y-auto p-[18px]">
        {(!active || active.messages.length === 0) && (
          <p className="px-2 pt-6 text-center text-sm text-muted-foreground">
            {t('chat.side_chat.empty')}
          </p>
        )}
        {active?.messages.map((message, index) => (
          <div key={index}
            className={message.role === 'user'
              ? 'ml-8 rounded-2xl bg-muted px-3 py-2 text-sm'
              : 'mr-2 px-1 text-sm'}>
            {message.role === 'assistant'
              ? <ChatMarkdown text={message.content} />
              : <p className="whitespace-pre-wrap">{message.content}</p>}
            {message.attachmentNames && message.attachmentNames.length > 0 && (
              <p className="mt-1 text-xs text-muted-foreground">
                {message.attachmentNames.join(', ')}
              </p>
            )}
          </div>
        ))}
        {toolName && running && (
          <p className="px-1 text-xs text-muted-foreground">
            {t('chat.side_chat.tool_running', { name: toolName })}
          </p>
        )}
        {approval && (
          <div data-side-chat-approval
            className="rounded-xl border border-border px-3 py-2 text-sm">
            <p>{t('chat.side_chat.approval_title', {
              name: approval.toolName,
            })}</p>
            <div className="mt-2 flex gap-2">
              <button type="button"
                onClick={() => {
                  void bridge?.respondLocalApproval(
                    approval.requestId, approval.approvalId, true);
                  setApproval(null);
                }}
                className="rounded-lg bg-muted px-3 py-1 text-sm hover:bg-muted/70">
                {t('chat.side_chat.approve')}
              </button>
              <button type="button"
                onClick={() => {
                  void bridge?.respondLocalApproval(
                    approval.requestId, approval.approvalId, false);
                  setApproval(null);
                }}
                className="rounded-lg border border-border px-3 py-1 text-sm hover:bg-muted">
                {t('chat.side_chat.deny')}
              </button>
            </div>
          </div>
        )}
        {error && (
          <p role="alert" className="px-1 text-xs text-status-warning">
            {error}
          </p>
        )}
      </div>

      {(skillName || files.length > 0
        || (active && active.additionalDirectories.length > 0)) && (
        <div className="flex shrink-0 flex-wrap gap-1 px-3.5 pb-1 text-xs text-muted-foreground">
          {skillName && (
            <button type="button" onClick={() => setSkillName(null)}
              className="rounded-full bg-muted px-2 py-0.5">
              {t('chat.side_chat.skill_selected', { name: skillName })} ×
            </button>
          )}
          {files.map((file) => (
            <button key={file.name} type="button"
              onClick={() => setFiles((prev) =>
                prev.filter((entry) => entry !== file))}
              className="rounded-full bg-muted px-2 py-0.5">
              {file.name} ×
            </button>
          ))}
          {active && active.additionalDirectories.length > 0 && (
            <span className="rounded-full bg-muted px-2 py-0.5">
              {t('chat.side_chat.folders', {
                count: active.additionalDirectories.length,
              })}
            </span>
          )}
        </div>
      )}

      {readOnly && (
        <p className="shrink-0 px-1 pb-1 text-xs text-muted-foreground">
          {t('chat.side_chat.read_only')}
        </p>
      )}
      <div className="mx-3.5 mb-3.5 flex shrink-0 items-end gap-1 rounded-2xl border border-border bg-card px-2 py-1.5 shadow-sm">
        <div ref={menuRef} className="relative shrink-0">
          <button type="button" aria-haspopup="menu" aria-expanded={menuOpen}
            aria-label={t('chat.side_chat.add_context')}
            onClick={() => setMenuOpen((open) => !open)}
            className="rounded-full p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground">
            <Plus className="size-4" />
          </button>
          {menuOpen && (
            <div role="menu" data-side-chat-plus-menu
              className={cn(UI_LAYER.popover, CHAT_OVERLAY_SURFACE,
                'absolute bottom-full left-0 mb-1 w-72 border p-1.5')}>
              {menuRow('files',
                <Paperclip className="size-4 shrink-0 text-muted-foreground" />,
                t('chat.side_chat.add_files'),
                () => {
                  setMenuOpen(false);
                  const picker = document.createElement('input');
                  picker.type = 'file';
                  picker.multiple = true;
                  picker.onchange = () => {
                    if (picker.files) {
                      setFiles((prev) => [...prev, ...picker.files!]
                        .slice(0, 10));
                    }
                  };
                  picker.click();
                })}
              {menuRow('folder',
                <FolderPlus className="size-4 shrink-0 text-muted-foreground" />,
                t('chat.side_chat.add_folder'),
                () => void addFolder(),
                isLocal && bridge?.pickLocalFolder
                  ? undefined
                  : t('chat.side_chat.add_folder_cloud_unavailable'))}
              {menuRow('slash',
                <Slash className="size-4 shrink-0 text-muted-foreground" />,
                t('chat.side_chat.slash_commands'),
                () => setSlashOpen((open) => !open))}
              {slashOpen && (
                <div className="max-h-48 overflow-y-auto pl-4">
                  {menuRow('slash-clear', null,
                    `/clear · ${t('chat.side_chat.slash_clear')}`,
                    () => {
                      setMenuOpen(false);
                      setSlashOpen(false);
                      if (active) {
                        patchChat(active.id, (prev) => ({
                          ...prev, title: '', messages: [],
                        }));
                      }
                    })}
                  {skills.length === 0 && (
                    <p className="px-2.5 py-1.5 text-xs text-muted-foreground">
                      {t('chat.side_chat.slash_none')}
                    </p>
                  )}
                  {skills.map((skill) => menuRow(
                    `slash-${skill.id}`, null, `/${skill.name}`,
                    () => {
                      setSkillName(skill.name);
                      setMenuOpen(false);
                      setSlashOpen(false);
                    }))}
                </div>
              )}
              {menuRow('plugins',
                <Puzzle className="size-4 shrink-0 text-muted-foreground" />,
                t('chat.side_chat.plugins'),
                () => setPluginsOpen((value) => !value))}
              {pluginsOpen && (
                <div className="pl-4">
                  {menuRow('plugin-search', null,
                    `${pluginSearch ? '✓ ' : ''}${t('chat.side_chat.plugin_search')}`,
                    () => setPluginSearch((value) => !value))}
                  {menuRow('plugin-knowledge', null,
                    `${pluginKnowledge ? '✓ ' : ''}${t('chat.side_chat.plugin_knowledge')}`,
                    () => setPluginKnowledge((value) => !value))}
                  {menuRow('plugin-manage', null,
                    t('chat.side_chat.manage_plugins'),
                    onManagePlugins
                      ? () => { setMenuOpen(false); onManagePlugins(); }
                      : undefined,
                    onManagePlugins
                      ? undefined
                      : t('chat.side_chat.plugins_unavailable'))}
                </div>
              )}
            </div>
          )}
        </div>
        <textarea value={input} rows={1}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey
                && !event.nativeEvent.isComposing) {
              event.preventDefault();
              void send();
            }
          }}
          placeholder={t('chat.side_chat.placeholder')}
          aria-label={t('chat.side_chat.placeholder')}
          disabled={readOnly}
          className="max-h-32 min-w-0 flex-1 resize-none bg-transparent px-1 py-1 text-sm outline-none" />
        <button type="button" data-side-chat-voice
          disabled={!voice.isSupported || readOnly}
          onClick={() => voice.toggle()}
          aria-label={t('chat.side_chat.voice')}
          title={t('chat.side_chat.voice')}
          className={`shrink-0 rounded-full p-2 hover:bg-muted disabled:opacity-40 ${voice.isRecording ? 'bg-muted text-status-danger' : 'text-muted-foreground'}`}>
          <Mic className="size-4" />
        </button>
        {running ? (
          <button type="button" onClick={stop}
            aria-label={t('chat.side_chat.stop')}
            className="shrink-0 rounded-full bg-muted p-2 text-foreground hover:bg-muted/70">
            <Square className="size-4" />
          </button>
        ) : (
          <button type="button" onClick={() => void send()}
            disabled={readOnly || (!input.trim() && files.length === 0)}
            aria-label={t('chat.side_chat.send')}
            className="shrink-0 rounded-full bg-muted p-2 text-foreground hover:bg-muted/70 disabled:opacity-40">
            <ArrowUp className="size-4" />
          </button>
        )}
      </div>
    </div>
  );
}
