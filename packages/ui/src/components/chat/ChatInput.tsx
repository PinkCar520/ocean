'use client';

import { contextTriggerClass } from './contextTriggerStyles';
import { observeContextBar } from './contextBarFit';

import { TokenUsageIndicators, type SessionTokenUsage } from './TokenUsageIndicators';
import type { ReasoningEffort } from '@ocean/contracts';
import React, { useEffect, useRef, useState } from 'react';
import {
  Box, Brain, Plus, FileText, X as CloseIcon, Search,
  ChevronDown, Paperclip, ArrowUp, Square, Globe, Database, Check, Sparkles, FolderPlus, Folder, Laptop, Wand2, Plug, BookOpen, Wrench, Briefcase, Archive, Settings2, Bug, Puzzle, Mic, AudioLines, LoaderCircle, Lock
} from 'lucide-react';
import { Command } from 'cmdk';
import { motion, AnimatePresence } from 'framer-motion';
import { cn } from '../../lib/utils';
import { PopoverSurface } from '../ui/popover';
import { CHAT_OVERLAY_SURFACE, CHAT_OVERLAY_ROW, OVERLAY_TITLE, OVERLAY_MENU_ROW } from '../ui/overlay-styles';

import { ApprovalCenter, PERMISSION_TIERS } from '../ApprovalCenter';
import { BypassPermissionDialog } from '../BypassPermissionDialog';
import { EnvironmentMenuSubmenu, EnvironmentSelector, type EnvironmentOption } from './EnvironmentSelector';
import { BranchSelector, type BranchControl } from './BranchSelector';
import { beautifyModelName } from '../../lib/chat-utils';
import { openOverlay, registerOverlay } from '../../lib/overlay-mutex';
import { AUTO_MODEL_ID, isAutoModelId } from '../../lib/model-selection';
import { useProjects } from '../../lib/useProjects';
import { useInstalledSkills } from '../../lib/useInstalledSkills';
import { ProjectCreateModal } from '../ProjectCreateModal';
import { useWorkspace } from '../../contexts/WorkspaceContext';
import { globalToast } from '../GlobalToast';
import { api } from '../../lib/api-client';
import { useVoiceInput } from '../../lib/useVoiceInput';
import {
  buildMentionOptions, isFileMentionId, isSystemSlashCommand,
  planPaste, type MentionFileOption, type SystemSlashCommand,
} from '../../lib/composer';
import { useEditor, EditorContent, type Editor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Placeholder from '@tiptap/extension-placeholder';
import Mention from '@tiptap/extension-mention';
import { getMentionSuggestion } from './extensions/mentionSuggestion';
import { getSlashSuggestion } from './extensions/slashSuggestion';
import { SlashCommand } from './extensions/SlashCommandExtension';
import { GhostTextExtension } from './extensions/GhostTextExtension';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuSubContent,
  DropdownMenuPortal,
} from '../ui/dropdown-menu';
import {
  Tooltip,
  TooltipTrigger,
  TooltipContent,
  TooltipProvider
} from '../ui/tooltip';

const CHAT_OVERLAY_COMMAND_ROW = "flex cursor-pointer items-center aria-selected:bg-muted";

interface ChatInputProps {
  client?: typeof api;
  localInput: string;
  setLocalInput: (val: string) => void;
  selectedSkill?: { name: string; provider: string; desc?: string; icon?: any } | null;
  setSelectedSkill?: (skill: { name: string; provider: string; desc?: string; icon?: any } | null) => void;
  attachments: any[];
  addFiles: (files: File[]) => void;
  removeFile: (id: string) => void;
  /** Retry one failed attachment card (same card, both surfaces). */
  retryFile?: (id: string) => void;
  /** Slash system command execution (/clear): the host clears its
   *  own conversation — main or side, local or cloud. /prompt is
   *  composer-local (template insert) and needs no host. */
  onSystemCommand?: (command: SystemSlashCommand) => void;
  /** Sends queued behind the running turn, in order. */
  queuedMessages?: Array<{
    id: string; label: string; status: 'waiting' | 'failed';
  }>;
  /** Queue is paused for network recovery: waiting rows say so. */
  queuedWaitingNetwork?: boolean;
  onCancelQueued?: (id: string) => void;
  onRetryQueued?: (id: string) => void;
  isModelDropdownOpen: boolean;
  setIsModelDropdownOpen: (val: boolean) => void;
  isSearchMode: boolean;
  setIsSearchMode: (val: boolean) => void;
  isKnowledgeMode: boolean;
  setIsKnowledgeMode: (val: boolean) => void;
  onFormSubmit: (e?: any) => void;
  handleStop: () => void;
  isLoading: boolean;
  models: any[];
  reasoningEffort?: ReasoningEffort;
  onReasoningEffortChange?: (effort: ReasoningEffort | undefined) => void;
  selectedModelId: string;
  setSelectedModelId: (id: string) => void;
  textAreaRef: React.RefObject<HTMLTextAreaElement | null>;
  t: any;
  lastUserMessage?: string;
  setPreviewAttachment?: (attachment: any) => void;
  ghostText?: string;
  setGhostText?: (text: string) => void;
  isPredicting?: boolean;
  isEmpty?: boolean;
  onMainTabChange?: (id: string) => void;
  onOpenProject?: (id: string) => void;
  /** 权限模式初值（父组件传入） */
  initialPermissionMode?: string;
  onPermissionModeChange?: (mode: string) => void;
  tokenUsage?: SessionTokenUsage | null;
  workspacePath?: string;
  workspacePaths?: string[];
  onWorkspacePathChange?: (
    path: string | undefined,
  ) => void | Promise<unknown>;
  workspaceFolderEditable?: boolean;
  /** Read-only conversation (CLI sync mirror / Desktop local): disabled. */
  composerDisabled?: boolean;
  /** Placeholder shown while disabled; defaults to the CLI-sync text. */
  composerDisabledPlaceholder?: string;
  /** Placeholder override for hosts whose empty/reply state differs
   *  from the main conversation's; the disabled placeholder and
   *  ghost text still win. Same composer, same form either way. */
  composerPlaceholder?: string;
  /** Hosted inside a pane (side chat) instead of the conversation
   *  column: the composer box, controls and menus are identical;
   *  only the page-level outer padding/gradient is dropped and the
   *  host owns the surrounding spacing. */
  embedded?: boolean;
  /** Local environment: skills/search/knowledge all run locally
   *  (knowledge via rag_search through the Gateway). */
  localEnvironment?: boolean;
  /** Execution environment (#12): where the session runs. The folder
   *  beside it is the workspace; the two concepts stay separate. */
  environment?: 'cloud' | 'local';
  /** Present only before the first message. */
  onEnvironmentChange?: (env: 'cloud' | 'local') => void;
  /** Selectable environments; Web/Desktop share the option list. */
  environmentOptions?: EnvironmentOption[];
  /** Desktop: environment is a resident single selector at the head
   *  of the bottom context bar. Web (absent): not resident, chosen
   *  from the "+" menu entry instead. */
  environmentInContextBar?: boolean;
  hideContextControls?: boolean;
  /** After the first message (and on reopening a session) the
   * environment / folder / branch pickers hide entirely — no
   * disabled read-only chips, no empty row. Permission (composer
   * bottom row, right of "+") and model (context bar right) stay
   * visible and changeable. Drafts show all three pickers. */
  hideContextPickers?: boolean;
  /** No local host: menu shows the connect-Desktop hint. */
  environmentConnectHint?: boolean;
  /** Cloud folder slot (repository binding chip); local uses the
   *  folder picker instead, so the two never show at once. */
  cloudFolderControl?: React.ReactNode;
  /** Branch pill beside the folder control ("Where to work" pick:
   *  New worktree switch + branch list); present only for a local
   *  session bound to a host-verified git repository. Editable
   *  before the first message, locked identifier afterwards. Cloud
   *  and non-git folders carry no pill. */
  branchControl?: BranchControl;
  /** Local host sandbox status (issue 6): on native Windows shell
   * commands have no OS sandbox, shown as a resident warning bar
   * like the bypass bar, before the first message. */
  localSandbox?: {
    enabled: boolean;
    platform: 'macos' | 'windows' | 'wsl' | 'linux' | 'unknown';
    available: boolean;
    reason?: string;
    warnings?: string[];
  };
  /** Entry 7: @ workspace-file options in local sessions. id is the
   *  host reference "<rootIndex>:<relative path>". */
  localFileMentions?: Array<{ id: string; label: string; desc?: string }>;
  /** @ workspace-file options in either environment: local bound
   *  folders ("<rootIndex>:<path>") or the cloud bound repository
   *  ("repo:<path>"). Same menu shape; only the source differs. */
  fileMentions?: MentionFileOption[];
  /** The @ file source listing hit its count/depth cap: the menu
   *  says so instead of presenting a partial list as complete. */
  fileMentionsTruncated?: boolean;
  /** Locally discovered skills (host catalog) for the skills menu,
   *  slash options and @ mentions in local sessions. Same menu shape
   *  as the cloud installed-skills list; only the source differs. */
  localSkills?: Array<{ name: string; description: string; source?: string }>;
  /** Skill catalog load failure (host discovery error locally); the
   * skills submenu shows it instead of a silent empty list. Same row
   * shape local and cloud. */
  skillsError?: string;
  /** Entry 7: file mentions currently in the editor (sync chips). */
  onMentionFilesChange?: (referencePaths: string[]) => void;
  /** Entry 7: add an additional folder mid-session (local only). */
  onAddFolder?: () => void;
  /** Entry 7: switch the primary folder mid-session (local only). */
  onSwitchFolder?: () => void;
  /** Per-chat memory switch (Anthropic shape): lives in the "+" menu,
   *  changeable only before the first message, locked afterwards.
   *  Absent hides the item (local / read-only composers). */
  memory?: {
    enabled: boolean;
    locked: boolean;
    onChange: (enabled: boolean) => void;
  };
}

/**
 * Model menu entries: "Auto" first (no modelId on the wire, the Gateway
 * routes by peak/off-peak), then the concrete catalog models, picking
 * one of which locks it.
 */
export function ModelSelectionMenuItems({ models, selectedModelId, setSelectedModelId, t }: {
  models: any[];
  selectedModelId: string;
  setSelectedModelId: (id: string) => void;
  t: any;
}) {
  const entries = [
    { id: AUTO_MODEL_ID, name: t('chat.model_auto'), provider: t('chat.model_auto_desc') },
    ...models.map((m: any) => ({ id: m.id, name: beautifyModelName(m.name), provider: m.provider })),
  ];
  return (
    <>
      {entries.map((entry) => (
        <DropdownMenuItem key={entry.id} data-model-id={entry.id} onSelect={() => setSelectedModelId(entry.id)} className="flex items-center justify-between gap-3 min-h-0 px-3 py-3 rounded-xl cursor-pointer transition-all mb-0.5 hover:bg-muted focus:bg-muted">
          <div className="flex flex-col">
            <span className="text-[14px] font-bold text-foreground">{entry.name}</span>
            <span className="text-[11px] text-muted-foreground font-medium">{entry.provider}</span>
          </div>
          {selectedModelId === entry.id && <Check className="w-4 h-4 text-primary shrink-0" />}
        </DropdownMenuItem>
      ))}
    </>
  );
}

/**
 * Reasoning-effort section of the model menu. One control for cloud
 * and local alike: the parent passes onReasoningEffortChange only
 * when the pick can take effect (Auto or a DeepSeek model), and the
 * choice rides both the cloud request and the local turn.
 */
export function ReasoningEffortMenuItems({ reasoningEffort, onReasoningEffortChange, t }: {
  reasoningEffort?: ReasoningEffort;
  onReasoningEffortChange: (effort: ReasoningEffort | undefined) => void;
  t: any;
}) {
  return (
    <>
      {(['default', 'low', 'high', 'max'] as const).map(effort => (
        <DropdownMenuItem
          key={effort}
          data-reasoning-effort={effort}
          className="min-h-0 gap-2 px-3 py-1.5 hover:bg-muted focus:bg-muted"
          onSelect={() => onReasoningEffortChange(effort === 'default' ? undefined : effort)}
        >
          {t(`chat.reasoning_effort_${effort}`)}
          {(reasoningEffort ?? 'default') === effort && <Check className="ml-auto h-4 w-4 text-primary" />}
        </DropdownMenuItem>
      ))}
    </>
  );
}

/**
 * Memory row of the "+" menu: check = memory on for this chat. Locked
 * once the first message is sent (or in incognito, where memory is
 * always off); a locked row is disabled and carries a lock mark.
 */
export function MemoryMenuItem({ memory, t }: {
  memory: NonNullable<ChatInputProps['memory']>;
  t: any;
}) {
  return (
    <DropdownMenuItem
      data-memory-toggle
      disabled={memory.locked}
      title={t('chat.memory_toggle_desc')}
      onClick={() => { if (!memory.locked) memory.onChange(!memory.enabled); }}
      className="flex items-center justify-between px-2.5 py-1.5 cursor-pointer mb-0.5"
    >
      <div className="flex items-center gap-3">
        <Brain className="w-4 h-4 text-muted-foreground" />
        <span className="text-sm font-medium text-foreground">{t('chat.memory_toggle')}</span>
      </div>
      <span className="flex items-center gap-1.5">
        {memory.locked && (
          <Lock className="w-3.5 h-3.5 text-muted-foreground" aria-label={t('chat.memory_locked')} />
        )}
        {memory.enabled && <Check className="w-4 h-4 text-primary" />}
      </span>
    </DropdownMenuItem>
  );
}

/** One skills menu, two sources: cloud lists Gateway-installed
 * skills, local lists host-discovered skills. Row shape is identical. */
export function composerSkillCards(
  localEnvironment: boolean,
  installedSkills: Array<{ id: string; name: string; description: string }>,
  localSkills: Array<{ name: string; description: string }> | undefined,
): Array<{ id: string; name: string; description: string }> {
  if (!localEnvironment) return installedSkills;
  return (localSkills ?? []).map(skill => ({
    id: skill.name, name: skill.name, description: skill.description,
  }));
}

/** One attachment card on the draft: image thumbnail when the file
 *  is an image (from the moment it is attached), name, and — when
 *  the transfer or the cap check failed — the reason on the card
 *  with retry and remove. Identical in the main composer and the
 *  side chat, local and cloud. */
export function AttachmentCard({ file, t, onRemove, onRetry, onPreview }: {
  file: any;
  t: any;
  onRemove: (id: string) => void;
  onRetry?: (id: string) => void;
  onPreview?: (file: any) => void;
}) {
  const failed = file.status === 'failed';
  const uploading = file.status === 'uploading' || file.isUploading;
  const thumbnail = file.previewUrl
    ?? (file.contentType?.startsWith('image/') ? file.url : undefined);
  const previewable = Boolean(onPreview)
    && (file.url || file.previewUrl || file.localDataBase64
      || file.file || file.referencePath);
  const reason = failed
    ? t(`chat.attachment_failed.${file.errorReason ?? 'upload'}`)
    : undefined;
  return (
    <div data-attachment-card data-attachment-status={file.status ?? (uploading ? 'uploading' : 'ready')}
      className={cn(
        "flex items-center gap-2 px-3.5 py-2 rounded-xl border group relative transition-all",
        failed
          ? "bg-status-danger-tint/10 border-status-danger/40"
          : uploading
            ? "bg-card/50 border-border/40"
            : previewable
            ? "bg-muted border-border/60 hover:border-primary/30 cursor-pointer hover:bg-card"
            : "bg-muted border-border/60",
      )}
      onClick={() => {
        if (!uploading && !failed && previewable) onPreview?.(file);
      }}>
      {thumbnail ? (
        <img data-attachment-thumbnail src={thumbnail} alt={file.name}
          className="h-9 w-9 shrink-0 rounded-lg border border-border/60 object-cover" />
      ) : uploading ? (
        <div className="w-4 h-4 rounded-full border-2 border-border border-t-primary animate-spin" />
      ) : (
        <FileText className={cn("w-4 h-4", failed ? "text-status-danger" : "text-primary")} />
      )}
      <span className="flex min-w-0 flex-col">
        <span className={cn(
          "text-[12px] font-bold max-w-[160px] truncate",
          uploading ? "text-muted-foreground animate-pulse" : "text-foreground",
        )} title={file.name}>{file.name}</span>
        {failed && (
          <span role="alert" className="max-w-[220px] text-[11px] font-medium text-status-danger">
            {reason}
            {file.errorMessage && file.errorReason !== 'too-many'
              && file.errorReason !== 'file-too-large'
              && file.errorReason !== 'message-too-large'
              ? `: ${file.errorMessage}` : ''}
          </span>
        )}
      </span>
      {failed && onRetry && (
        <button type="button" data-attachment-retry
          onClick={(e) => { e.stopPropagation(); onRetry(file.id); }}
          className="shrink-0 rounded-md px-2 py-1 text-[11px] font-semibold text-status-danger hover:bg-status-danger-tint/10">
          {t('common.retry')}
        </button>
      )}
      <button type="button"
        aria-label={t('chat.attachment_remove', { name: file.name })}
        onClick={(e) => { e.stopPropagation(); onRemove(file.id); }}
        className="w-5 h-5 flex items-center justify-center rounded-full hover:bg-border text-muted-foreground hover:text-status-danger opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-all ml-1 shrink-0">
        <CloseIcon className="w-3.5 h-3.5" />
      </button>
    </div>
  );
}

/** Sends waiting behind the running turn: visible in order, each
 *  cancellable; a failed entry stays at the head with retry. */
export function QueuedMessagesList({ items, t, onCancel, onRetry, waitingNetwork }: {
  items: NonNullable<ChatInputProps['queuedMessages']>;
  t: any;
  waitingNetwork?: boolean;
  onCancel?: (id: string) => void;
  onRetry?: (id: string) => void;
}) {
  if (items.length === 0) return null;
  return (
    <div data-queued-messages className="mb-2 flex flex-col gap-1.5">
      {items.map((item) => (
        <div key={item.id} data-queued-message data-queued-status={item.status}
          className={cn(
            "flex items-center gap-2 rounded-xl border px-3 py-1.5 text-[12px]",
            item.status === 'failed'
              ? "border-status-danger/40 bg-status-danger-tint/10"
              : "border-border/60 bg-card/70",
          )}>
          <span className={cn(
            "shrink-0 font-semibold",
            item.status === 'failed' ? "text-status-danger" : "text-muted-foreground",
          )}>
            {t(item.status === 'failed'
              ? 'chat.queue.failed'
              : waitingNetwork
                ? 'chat.reliability.queue_waiting_network'
                : 'chat.queue.waiting')}
          </span>
          <span className="min-w-0 flex-1 truncate text-foreground" title={item.label}>
            {item.label}
          </span>
          {item.status === 'failed' && onRetry && (
            <button type="button" data-queued-retry
              onClick={() => onRetry(item.id)}
              className="shrink-0 rounded-md px-2 py-0.5 font-semibold text-status-danger hover:bg-status-danger-tint/10">
              {t('common.retry')}
            </button>
          )}
          {onCancel && (
            <button type="button" data-queued-cancel
              aria-label={t('chat.queue.cancel', { label: item.label })}
              onClick={() => onCancel(item.id)}
              className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-border hover:text-status-danger">
              <CloseIcon className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

export const ChatInput = React.memo(({
  client = api,
  localInput,
  setLocalInput,
  selectedSkill,
  setSelectedSkill,
  attachments,
  addFiles,
  removeFile,
  retryFile,
  onSystemCommand,
  queuedMessages,
  queuedWaitingNetwork,
  onCancelQueued,
  onRetryQueued,
  isModelDropdownOpen,
  setIsModelDropdownOpen,
  isSearchMode,
  setIsSearchMode,
  isKnowledgeMode,
  setIsKnowledgeMode,
  onFormSubmit,
  handleStop,
  isLoading,
  models,
  reasoningEffort,
  onReasoningEffortChange,
  selectedModelId,
  setSelectedModelId,
  textAreaRef,
  t,
  lastUserMessage,
  setPreviewAttachment,
  ghostText = '',
  setGhostText = () => { },
  isPredicting = false,
  isEmpty = false,
  onMainTabChange,
  onOpenProject,
  initialPermissionMode = 'auto',
  onPermissionModeChange,
  tokenUsage,
  workspacePath,
  workspacePaths = [],
  onWorkspacePathChange,
  workspaceFolderEditable = false,
  composerDisabled = false,
  composerDisabledPlaceholder,
  composerPlaceholder,
  embedded = false,
  localEnvironment = false,
  environment = 'cloud',
  onEnvironmentChange,
  environmentOptions,
  environmentInContextBar = false,
  hideContextControls = false,
  hideContextPickers = false,
  environmentConnectHint,
  cloudFolderControl,
  branchControl,
  localSandbox,
  localFileMentions,
  fileMentions,
  fileMentionsTruncated,
  localSkills,
  skillsError,
  onMentionFilesChange,
  onAddFolder,
  onSwitchFolder,
  memory,
}: ChatInputProps) => {
  const activeModel = models.find(m => m.id === selectedModelId) || models[0] || { name: 'Loading...' };
  const activeDisplayName = isAutoModelId(selectedModelId)
    ? t('chat.model_auto')
    : beautifyModelName(activeModel.name);

  const [isFocused, setIsFocused] = useState(false);
  const composerLayoutRef = useRef<HTMLDivElement>(null);
  const composerLeftRef = useRef<HTMLDivElement>(null);
  const composerRightRef = useRef<HTMLDivElement>(null);
  const composerTextMeasureRef = useRef<HTMLSpanElement>(null);
  const [fitsCompact, setFitsCompact] = useState(true);
  const [isProjectCreateModalOpen, setIsProjectCreateModalOpen] = useState(false);
  const [isWorkspacePickerOpen, setIsWorkspacePickerOpen] = useState(false);
  const workspacePickerRef = useRef<HTMLDivElement>(null);
  const workspacePickerTriggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!isWorkspacePickerOpen) return;

    const handlePointerDown = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !workspacePickerRef.current?.contains(event.target) &&
        !workspacePickerTriggerRef.current?.contains(event.target)
      ) {
        setIsWorkspacePickerOpen(false);
      }
    };

    document.addEventListener('pointerdown', handlePointerDown);
    return () => document.removeEventListener('pointerdown', handlePointerDown);
  }, [isWorkspacePickerOpen]);


  const [isPermissionOpen, setIsPermissionOpen] = useState(false);
  useEffect(() => registerOverlay('permission-popover',
    () => setIsPermissionOpen(false)), []);
  const [bypassConfirmationOpen, setBypassConfirmationOpen] = useState(false);
  const permissionMode = initialPermissionMode;
  const permissionTier = PERMISSION_TIERS.find(tier => tier.mode === permissionMode);
  const PermissionIcon = permissionTier?.icon ?? PERMISSION_TIERS[0].icon;
  const handlePermissionModeChange = (mode: string) => {
    if (!PERMISSION_TIERS.some(tier => tier.mode === mode)) return;
    if (mode === 'bypass' && permissionMode !== 'bypass') {
      setBypassConfirmationOpen(true);
      return;
    }
    onPermissionModeChange?.(mode);
  };
  const voiceEditorRef = useRef<Editor | null>(null);
  const voiceAnchor = useRef<{ editor: Editor; doc: Editor['state']['doc']; from: number; to: number } | null>(null);
  const { isStarting, isRecording, isTranscribing, isSupported, audioVolumes, partialTranscript, toggle, stop, cancel } = useVoiceInput({
    onResult: (text) => {
      const anchor = voiceAnchor.current;
      voiceAnchor.current = null;
      const currentEditor = voiceEditorRef.current;
      // Draft ownership: late transcripts cannot restore a submitted or edited draft.
      if (!anchor || !currentEditor || currentEditor !== anchor.editor || currentEditor.isDestroyed || !currentEditor.state.doc.eq(anchor.doc)) return;
      const before = anchor.doc.textBetween(Math.max(0, anchor.from - 1), anchor.from, ' ');
      const after = anchor.doc.textBetween(anchor.to, Math.min(anchor.doc.content.size, anchor.to + 1), ' ');
      const addition = (before && !/\s$/.test(before) ? ' ' : '') + text + (after && !/^\s/.test(after) ? ' ' : '');
      currentEditor.chain().setTextSelection({ from: anchor.from, to: anchor.to })
        .insertContent({ type: 'text', text: addition }).run();
    },
    onError: () => { voiceAnchor.current = null; globalToast(t('chat.voice_transcription_failed', 'Voice input could not be transcribed.')); },
  });


  // Keep one editor and one set of controls mounted when the layout changes.
  // Measure intrinsic text and control widths, not the expanded editor width:
  // the latter would oscillate as text wraps in compact mode.
  const requiresExpanded = attachments.length > 0 || !!selectedSkill ||
    isSearchMode || isKnowledgeMode ||
    /[\r\n]/.test(localInput);
  const compactComposer = !requiresExpanded && fitsCompact;
  const voiceActive = isStarting || isRecording || isTranscribing;
  const compactVoice = compactComposer && voiceActive;

  React.useLayoutEffect(() => {
    if (voiceActive) return;
    const layout = composerLayoutRef.current;
    const left = composerLeftRef.current;
    const right = composerRightRef.current;
    const measure = composerTextMeasureRef.current;
    if (!layout || !left || !right || !measure) return;
    const update = () => {
      // Two 8px grid gaps and 16px editor padding.
      const available = layout.clientWidth - left.offsetWidth - right.offsetWidth - 32;
      const needed = Math.max(140, Math.ceil(measure.getBoundingClientRect().width) + 2);
      setFitsCompact(available >= needed);
    };
    update();
    const observer = new ResizeObserver(update);
    [layout, left, right, measure].forEach(element => observer.observe(element));
    return () => observer.disconnect();
  }, [localInput, ghostText, voiceActive]);

  const { projects, fetchProjects } = useProjects(undefined, client);
  const { installedSkills: cloudSkills } = useInstalledSkills(client);
  const installedSkills = composerSkillCards(
    localEnvironment, cloudSkills, localSkills);
  const { activeProject, setActiveProjectId } = useWorkspace();
  const desktopApi = typeof window === 'undefined'
    ? undefined
    : (window as Window & {
      api?: {
        openFolderPicker?: () => Promise<{
          success: boolean;
          path?: string;
          canceled?: boolean;
          error?: string;
        }>;
      };
    }).api;
  const workspaceFolderName = workspacePath
    ?.split(/[\\/]/)
    .filter(Boolean)
    .pop() || workspacePath;
  const workspaceFolderAction = workspaceFolderEditable && desktopApi?.openFolderPicker
    ? t('chat.workspace_folder_select')
    : workspacePath
      ? t('chat.workspace_folder_bound')
      : t('chat.workspace_folder_none');
  const workspaceFolderDisplayName = workspaceFolderName || t(
    workspaceFolderEditable ? 'chat.workspace_folder_select' : 'chat.workspace_folder_none',
  );

  const selectWorkspacePath = async (path: string | undefined) => {
    try {
      await onWorkspacePathChange?.(path);
    } catch (error) {
      console.error('[ChatInput] Failed to save workspace configuration:', error);
      globalToast(t('chat.workspace_picker_failed'));
    }
  };

  const handleSelectWorkspaceFolder = async () => {
    if (!workspaceFolderEditable || !desktopApi?.openFolderPicker) return;
    try {
      const result = await desktopApi.openFolderPicker();
      if (result.canceled) return;
      if (!result.success || !result.path) {
        globalToast(result.error || t('chat.workspace_picker_failed'));
        return;
      }
      await selectWorkspacePath(result.path);
    } catch (error) {
      console.error('[ChatInput] Failed to select workspace folder:', error);
      globalToast(t('chat.workspace_picker_failed'));
    }
  };


  const SLASH_OPTIONS = React.useMemo(() => {
    const baseOptions = [
      { id: 'clear', label: '/clear', desc: t('chat.slash.clear_desc'), action: 'clear', icon: CloseIcon, type: 'system' },
      { id: 'prompt', label: '/prompt', desc: t('chat.slash.prompt_desc'), action: 'prompt', icon: FileText, type: 'system' },
    ];
    const skillOptions = installedSkills.map(skill => ({
      id: skill.id,
      label: `/${skill.name}`,
      desc: skill.description || `Execute ${skill.name} skill`,
      action: 'tool',
      icon: Wrench,
      type: 'skill'
    }));
    return [...baseOptions, ...skillOptions];
  }, [installedSkills, t]);

  // Keep the ProseMirror document/selection alive across asynchronous Skill
  // catalog, locale and autocomplete updates. Extension callbacks need the
  // current render's values without recreating the editor during input/IME.
  const placeholder = composerDisabled
    ? composerDisabledPlaceholder ?? t('chat.cli_sync_readonly_placeholder')
    : ghostText ? '' : composerPlaceholder ?? (isEmpty
      ? t('chat.placeholder_new', 'Ask Ocean to perform a task...')
      : t('chat.placeholder_reply', 'Write a message...'));
  const liveOptions = {
    placeholder, ghostText, selectedSkill, lastUserMessage, slashOptions: SLASH_OPTIONS,
    setSelectedSkill, setGhostText, setLocalInput, setIsSearchMode, setIsKnowledgeMode, onFormSubmit, localEnvironment,
    localFileMentions, fileMentions, fileMentionsTruncated, onMentionFilesChange, menuSkills: installedSkills,
    addFiles, composerDisabled, onSystemCommand, t,
  };
  const mentionSkillRef = React.useRef<string | undefined>(undefined);
  const mentionSearchRef = React.useRef(false);
  const mentionKnowledgeRef = React.useRef(false);
  const live = React.useRef(liveOptions);
  React.useLayoutEffect(() => {
    live.current = liveOptions;
  });

  const editor = useEditor({
    immediatelyRender: false,
    extensions: [
      StarterKit,
      Placeholder.configure({
        placeholder: () => live.current.placeholder,
      }),
      Mention.configure({
        HTMLAttributes: {
          class: 'mention',
        },
        suggestion: getMentionSuggestion((query) => {
          // One @ shape in both environments and both surfaces:
          // search, knowledge, skills, workspace files. Local
          // files come from the bound folders, cloud files from
          // the bound repository; skills from the host catalog or
          // the installed list. Only the sources differ.
          const current = live.current;
          return buildMentionOptions({
            query,
            searchLabel: current.t('chat.mention.search'),
            searchDesc: current.t('chat.mention.search_desc'),
            knowledgeLabel: current.t('chat.mention.knowledge'),
            knowledgeDesc: current.t('chat.mention.knowledge_desc'),
            skills: current.menuSkills,
            files: current.fileMentions
              ?? current.localFileMentions ?? [],
            filesTruncated: current.fileMentionsTruncated,
            truncatedMatchesLabel: (shown, total) => current.t(
              'chat.mention.truncated_matches', { shown, total }),
            truncatedSourceLabel: current.t(
              'chat.mention.truncated_source'),
          }).map((option) => ({
            ...option,
            icon: option.type === 'search' ? Globe
              : option.type === 'knowledge' ? Database
              : option.type === 'skill' ? Wrench : FileText,
          }));
        }),
      }),
      SlashCommand.configure({
        suggestion: getSlashSuggestion((query) => {
          const options = live.current.slashOptions;
          return options.filter(o => o.label.toLowerCase().includes('/' + query.toLowerCase()) || o.label.toLowerCase().includes(query.toLowerCase()));
        }, (props, ed, range) => {
          const item = props;
          if (!item) return;
          // System commands execute in the host surface itself
          // (main/side, local/cloud — one semantics), never ride
          // the message as a skill pick. /prompt inserts the
          // template into the draft; /clear clears this
          // conversation and keeps the rest of the draft.
          if (isSystemSlashCommand(item.action)) {
            if (item.action === 'prompt') {
              const template = live.current.t('chat.slash.prompt_template');
              ed.chain().focus().deleteRange(range)
                .insertContent(template.split('\n').flatMap(
                  (line: string, index: number) => [
                    ...(index > 0 ? [{ type: 'hardBreak' }] : []),
                    ...(line ? [{ type: 'text', text: line }] : []),
                  ]))
                .run();
            } else {
              ed.chain().focus().deleteRange(range).run();
              live.current.onSystemCommand?.('clear');
            }
            return;
          }
          ed.chain().focus().deleteRange(range).run();
          const skillName = item.label.replace('/', '');
          live.current.setSelectedSkill?.({ name: skillName, provider: 'ocean', desc: item.desc, icon: item.icon });
        }),
      }),
      GhostTextExtension.configure({
        text: ghostText,
      }),
    ],
    content: { type: 'doc', content: [{ type: 'paragraph', content: localInput ? [{ type: 'text', text: localInput }] : [] }] },
    onUpdate: ({ editor }) => {
      const current = live.current;
      current.setLocalInput(editor.getText());
      
      let hasSearch = false;
      let hasKnowledge = false;
      let mentionSkill: string | undefined;
      const fileMentions: string[] = [];
      editor.state.doc.descendants((node) => {
        if (node.type.name === 'mention') {
          if (node.attrs.id === 'search') hasSearch = true;
          if (node.attrs.id === 'internal') hasKnowledge = true;
          if (typeof node.attrs.id === 'string'
              && node.attrs.id.startsWith('skill:')) {
            mentionSkill = node.attrs.id.slice('skill:'.length);
          }
          if (isFileMentionId(node.attrs.id)) fileMentions.push(node.attrs.id);
        }
      });
      current.onMentionFilesChange?.(fileMentions);
      // Web search and knowledge work in both environments.
      // A mention only toggles the state it set: typing must not
      // clear a menu toggle the user switched on.
      if (hasSearch && !mentionSearchRef.current) {
        mentionSearchRef.current = true;
        current.setIsSearchMode(true);
      } else if (!hasSearch && mentionSearchRef.current) {
        mentionSearchRef.current = false;
        current.setIsSearchMode(false);
      }
      if (hasKnowledge && !mentionKnowledgeRef.current) {
        mentionKnowledgeRef.current = true;
        current.setIsKnowledgeMode(true);
      } else if (!hasKnowledge && mentionKnowledgeRef.current) {
        mentionKnowledgeRef.current = false;
        current.setIsKnowledgeMode(false);
      }
      // @ skill mention selects the same chip as the menu/slash pick;
      // removing the mention clears a chip it set.
      if (mentionSkill) {
        if (current.selectedSkill?.name !== mentionSkill) {
          const skill = current.menuSkills.find(
            entry => entry.name === mentionSkill);
          current.setSelectedSkill?.({
            name: mentionSkill, provider: 'ocean',
            desc: skill?.description, icon: Wrench,
          });
        }
        mentionSkillRef.current = mentionSkill;
      } else if (mentionSkillRef.current
          && current.selectedSkill?.name === mentionSkillRef.current) {
        mentionSkillRef.current = undefined;
        current.setSelectedSkill?.(null);
      }
      // Clearing the text does not implicitly clear a selected Skill.
    },
    onSelectionUpdate: ({ editor }) => {
      // Clear ghost text if the user moves the cursor away from the end
      if (live.current.ghostText) {
        const isAtEnd = editor.state.selection.to >= editor.state.doc.content.size - 2;
        if (!isAtEnd) live.current.setGhostText('');
      }
    },
    autofocus: 'end',
    onFocus: () => setIsFocused(true),
    onBlur: () => setIsFocused(false),
    editorProps: {
      attributes: {
        class: "w-full text-[15px] text-foreground outline-none min-h-[22px] max-h-[300px] overflow-y-auto leading-relaxed font-sans cursor-text whitespace-pre-wrap break-words border-none focus:outline-none focus:ring-0",
      },
      handlePaste: (_view, event) => {
        const current = live.current;
        if (current.composerDisabled) return false;
        // Paste: images/files become attachment cards with
        // thumbnails; a mixed paste inserts its text too, so
        // neither half is lost. Text-only paste keeps the
        // editor's default handling.
        const plan = planPaste(event.clipboardData);
        if (plan.files.length === 0) return false;
        event.preventDefault();
        current.addFiles(plan.files);
        if (plan.insertText) {
          const editor = voiceEditorRef.current;
          editor?.chain().focus()
            .insertContent({ type: 'text', text: plan.insertText })
            .run();
        }
        return true;
      },
      handleKeyDown: (view, event) => {
        if (event.isComposing || view.composing || event.keyCode === 229) return false;
        const current = live.current;

        if (event.key === 'Enter' && !event.shiftKey) {
          if (document.querySelector('.tippy-box[data-state="visible"]')) return false;
          event.preventDefault();
          if (event.repeat) return true;
          current.setGhostText('');
          current.onFormSubmit();
          return true;
        }

        if (event.key === 'Tab' && current.ghostText) {
          event.preventDefault();
          view.dispatch(view.state.tr.insertText(current.ghostText, view.state.selection.to));
          current.setGhostText('');
          return true;
        }
        if (event.key === 'Backspace' && view.state.doc.textContent === '' && current.selectedSkill) {
          event.preventDefault();
          current.setSelectedSkill?.(null);
          return true;
        }
        if (event.key === 'ArrowUp' && view.state.doc.textContent.trim() === '' && current.lastUserMessage) {
          event.preventDefault();
          view.dispatch(view.state.tr.insertText(current.lastUserMessage));
          return true;
        }
        return false;
      }
    }
  }, []);

  React.useEffect(() => {
    if (editor && !editor.isDestroyed) editor.setEditable(!composerDisabled);
  }, [editor, composerDisabled]);

  React.useLayoutEffect(() => {
    voiceEditorRef.current = editor;
    return () => { voiceEditorRef.current = null; };
  }, [editor]);

  React.useLayoutEffect(() => {
    if (!editor || editor.isDestroyed || editor.getText() === localInput) return;
    // Session draft restoration, externally supplied prompts and submit reset
    // still work with a stable instance. Use literal text rather than HTML;
    // ordinary typing is already equal and keeps mentions/selection intact.
    if (!localInput) {
      editor.commands.clearContent();
    } else {
      editor.commands.setContent({
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: localInput }] }],
      }, { emitUpdate: false });
    }
  }, [localInput, editor]);

  React.useEffect(() => {
    if (editor && !editor.isDestroyed && editor.extensionManager && ghostText !== undefined) {
      const ext = editor.extensionManager.extensions.find((e: any) => e.name === 'ghostText');
      if (ext) {
        ext.options.text = ghostText;
        editor.view.dispatch(editor.state.tr);
      }
    }
  }, [ghostText, placeholder, editor]);



  return (
    <div data-chat-composer data-composer-embedded={embedded || undefined} className={cn(
      "z-10 w-full font-sans transition-all duration-500",
      embedded
        ? "shrink-0"
        : cn("px-4 md:px-8",
          isEmpty ? "mb-auto shrink-0 pt-6" : "shrink-0 pt-2 pb-2 bg-gradient-to-t from-background via-background to-transparent mt-auto")
    )}>
      <div className="max-w-[800px] mx-auto relative">
        {(localSandbox?.warnings ?? []).map((warning) => (
          <div key={warning} role="alert" data-sandbox-env-warning className="mb-2 flex items-center gap-2 rounded-xl border border-status-warning/40 bg-status-warning/10 px-3 py-1.5 text-[12px] font-bold text-status-warning">
            {warning}
          </div>
        ))}
        {localSandbox?.platform === 'windows' && !localSandbox.available && (
          <div role="alert" data-windows-no-sandbox className="mb-2 flex items-center gap-2 rounded-xl border border-status-warning/40 bg-status-warning/10 px-3 py-1.5 text-[12px] font-bold text-status-warning">
            {t(localSandbox.enabled
              ? 'chat.windows_sandbox_required'
              : 'chat.windows_no_sandbox')}
          </div>
        )}
        <QueuedMessagesList items={queuedMessages ?? []} t={t}
          waitingNetwork={queuedWaitingNetwork}
          onCancel={onCancelQueued} onRetry={onRetryQueued} />
        <div data-composer-layout={compactComposer ? 'compact' : 'expanded'}
          onDragOver={(event) => {
            if (!composerDisabled
                && event.dataTransfer.types.includes('Files')) {
              event.preventDefault();
            }
          }}
          onDrop={(event) => {
            if (composerDisabled || event.dataTransfer.files.length === 0) return;
            event.preventDefault();
            addFiles(Array.from(event.dataTransfer.files));
          }} data-composer-voice={isStarting ? 'starting' : isRecording ? 'recording' : isTranscribing ? 'transcribing' : 'idle'} className={cn(
          "bg-card/70 backdrop-blur-md p-2 flex flex-col shadow-[0_10px_40px_-10px_rgba(0,0,0,0.15)] ring-1 transition-[border-radius,box-shadow] duration-200",
          compactComposer ? "rounded-full" : "rounded-2xl",
          isFocused ? "ring-primary/30 shadow-ocean-focus" : "ring-foreground/5"
        )}>
          <AnimatePresence>
            {(attachments.length > 0) && (
              <motion.div
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: 'auto', opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                className="flex flex-wrap gap-2 px-4 pt-3 pb-1"
              >
                {attachments.map((file) => (
                  <AttachmentCard key={file.id} file={file} t={t}
                    onRemove={(id) => {
                      // Removing a reference card also removes its
                      // @ mention node, so the next keystroke does
                      // not resurrect the card.
                      if (file.referencePath && editor
                          && !editor.isDestroyed) {
                        const ranges: Array<{ from: number; to: number }> = [];
                        editor.state.doc.descendants((node, pos) => {
                          if (node.type.name === 'mention'
                              && node.attrs.id === file.referencePath) {
                            ranges.push({
                              from: pos, to: pos + node.nodeSize,
                            });
                          }
                        });
                        ranges.reverse().forEach(({ from, to }) => {
                          editor.commands.deleteRange({ from, to });
                        });
                      }
                      removeFile(id);
                      if (setPreviewAttachment) {
                        setPreviewAttachment((prev: any) => prev?.name === file.name ? null : prev);
                      }
                    }}
                    onRetry={retryFile}
                    onPreview={(entry) => setPreviewAttachment?.({
                      name: entry.name,
                      contentType: entry.contentType,
                      referencePath: entry.referencePath,
                      url: entry.url ?? entry.previewUrl
                        ?? (entry.localDataBase64
                          ? `data:${entry.contentType};base64,${entry.localDataBase64}`
                          : entry.file
                            && typeof URL.createObjectURL === 'function'
                            ? URL.createObjectURL(entry.file)
                            : undefined),
                    })} />
                ))}
              </motion.div>
            )}
          </AnimatePresence>

          <div ref={composerLayoutRef} className={cn(
            "relative min-w-0",
            compactComposer && !voiceActive ? "grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2" : "flex flex-col"
          )}>
            <div aria-hidden="true" className="pointer-events-none invisible absolute inset-0 overflow-hidden">
              <span ref={composerTextMeasureRef} className="inline-block w-max whitespace-pre text-[15px] leading-relaxed font-sans">
                {localInput}{ghostText}
              </span>
            </div>
          <div data-composer-editor className={cn(
            "relative flex min-w-0 items-baseline",
            compactComposer ? "col-start-2 row-start-1 px-2 py-1" : "w-full px-4",
            !compactComposer && (attachments.length > 0 ? "pt-1 pb-3" : "py-3"),
            compactVoice && "hidden"
          )}>
            {selectedSkill && (
              
                <Tooltip>
                  <TooltipTrigger asChild>
                    <div
                      className="inline-flex items-center px-2 py-[3px] rounded-md bg-status-info-tint/10 text-status-info font-mono text-[13px] font-medium select-none outline-none mr-2 group shrink-0"
                    >
                      /{selectedSkill.name}
                      <button
                        onMouseDown={(e) => { e.preventDefault(); e.stopPropagation(); }}
                        onClick={(e) => { e.preventDefault(); e.stopPropagation(); setSelectedSkill?.(null); }}
                        className="w-4 h-4 ml-0.5 -mr-1 flex items-center justify-center rounded-full opacity-0 group-hover:opacity-100 hover:bg-status-info-tint/20 transition-all cursor-pointer"
                      >
                        <CloseIcon className="w-2.5 h-2.5" />
                      </button>
                    </div>
                  </TooltipTrigger>
                  {selectedSkill.desc && (
                    <TooltipContent
                      sideOffset={8}
                      side="top"
                      variant="detail"
                      className="max-w-[280px] cursor-pointer hover:bg-muted transition-colors pointer-events-auto"
                      onClick={() => {
                        if (selectedSkill.provider === 'ocean' && !['clear', 'prompt'].includes(selectedSkill.name)) {
                          localStorage.setItem('ocean_active_skill_name', selectedSkill.name);
                          onMainTabChange?.('skill_studio');
                        }
                      }}
                    >
                      <div className={cn(OVERLAY_TITLE, "mb-1.5 flex items-center gap-2")}>
                        {selectedSkill.icon ? (
                          <selectedSkill.icon className="w-3.5 h-3.5 text-status-info" />
                        ) : (
                          <Sparkles className="w-3.5 h-3.5 text-status-info" />
                        )}
                        /{selectedSkill.name}
                      </div>
                      <div className="text-xs text-muted-foreground leading-relaxed font-normal">{selectedSkill.desc}</div>
                    </TooltipContent>
                  )}
                </Tooltip>
              
            )}

                        <div className="flex-1 min-w-0 relative overflow-hidden">
              <EditorContent editor={editor} />
            </div>
          </div>
          <div className={cn(
            compactVoice ? "flex h-10 min-w-0 items-center" : compactComposer ? "contents" : "flex min-h-[52px] flex-wrap items-center justify-between gap-y-1 px-2 pb-2 sm:px-4"
          )}>
            {voiceActive ? (
              <div data-voice-controls className="flex h-10 w-full min-w-0 items-center gap-2">
                <button
                  type="button"
                  onClick={() => { voiceAnchor.current = null; cancel(); }}
                  className="flex size-9 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
                  aria-label={t('chat.voice_cancel', 'Cancel voice input')}
                  title={t('chat.voice_cancel', 'Cancel voice input')}
                >
                  <CloseIcon className="size-5" />
                </button>
                <span className="sr-only" aria-live="polite">{partialTranscript}</span>
                {isRecording ? (
                  <div data-voice-waveform className="flex h-8 min-w-0 flex-1 items-center justify-between gap-px px-2" aria-hidden="true">
                    {audioVolumes.map((vol, i) => (
                      <motion.div
                        key={i}
                        animate={{ height: Math.max(3, (vol / 255) * 24) }}
                        transition={{ duration: 0.1, ease: 'linear' }}
                        className="w-0.5 shrink-0 rounded-full bg-primary/70"
                      />
                    ))}
                  </div>
                ) : (
                  <div className="flex min-w-0 flex-1 items-center justify-center gap-2 text-sm text-muted-foreground" role="status">
                    <LoaderCircle className="size-4 shrink-0 animate-spin" aria-hidden="true" />
                    <span className="truncate">{isStarting
                      ? t('chat.voice_starting', 'Starting microphone…')
                      : t('chat.voice_transcribing', 'Transcribing voice…')}</span>
                  </div>
                )}
                <button
                  type="button"
                  onClick={stop}
                  disabled={!isRecording}
                  className="flex size-9 shrink-0 items-center justify-center rounded-full bg-brand-action text-primary-foreground hover:bg-brand-action-hover transition-colors disabled:opacity-40"
                  aria-label={t('chat.voice_finish', 'Finish dictation')}
                  title={t('chat.voice_finish', 'Finish dictation')}
                >
                  <Check className="size-4" />
                </button>
              </div>
            ) : (
              <>
            <div ref={composerLeftRef} data-composer-left className={cn("flex shrink-0 items-center gap-0.5 sm:gap-1.5", compactComposer && "col-start-1 row-start-1")}>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button type="button" aria-label={t('chat.add_context', 'Add context')} className="w-9 h-9 sm:w-10 sm:h-10 flex items-center justify-center rounded-full text-muted-foreground bg-transparent hover:bg-muted hover:text-foreground transition-all shrink-0">
                    <Plus className="w-4 h-4 sm:w-5 sm:h-5" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" side="top" className="w-56 p-1 mb-2">
                  <DropdownMenuItem disabled={composerDisabled} onClick={() => {
                    const input = document.createElement('input');
                    input.type = 'file';
                    input.multiple = true;
                    input.onchange = (e: any) => {
                      if (e.target.files) addFiles(Array.from(e.target.files as FileList));
                    };
                    input.click();
                  }} className="flex items-center justify-between px-2.5 py-1.5 cursor-pointer mb-0.5">
                    <div className="flex items-center gap-3">
                      <Paperclip className="w-4 h-4 text-muted-foreground" />
                      <span className="text-sm font-medium text-foreground">{t('chat.menu_add_files')}</span>
                    </div>
                  </DropdownMenuItem>
                  {localEnvironment && onAddFolder && (
                    <DropdownMenuItem disabled={composerDisabled} onClick={onAddFolder} className="flex items-center gap-3 px-2.5 py-1.5 cursor-pointer mb-0.5">
                      <FolderPlus className="w-4 h-4 text-muted-foreground shrink-0" />
                      <span className="text-sm font-medium text-foreground">{t('chat.local.add_folder')}</span>
                    </DropdownMenuItem>
                  )}
                  {localEnvironment && onSwitchFolder && (
                    <DropdownMenuItem disabled={composerDisabled} onClick={onSwitchFolder} className="flex items-center gap-3 px-2.5 py-1.5 cursor-pointer mb-0.5">
                      <Folder className="w-4 h-4 text-muted-foreground shrink-0" />
                      <span className="text-sm font-medium text-foreground">{t('chat.local.switch_folder')}</span>
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuSub>
                    <DropdownMenuSubTrigger className="flex items-center gap-3 px-2.5 py-1.5 cursor-pointer mb-0.5 data-[state=open]:bg-muted">
                      <FolderPlus className="w-4 h-4 text-muted-foreground shrink-0" />
                      <span className="text-sm font-medium text-foreground flex-1">{t('chat.menu_add_project')}</span>
                    </DropdownMenuSubTrigger>
                    <DropdownMenuPortal>
                      <DropdownMenuSubContent className="w-56 p-1">
                        {projects.map(project => (
                          <DropdownMenuItem
                            key={project.id}
                            onClick={() => {
                              setActiveProjectId(project.id);
                              globalToast(t('chat.menu_moved_project', { name: project.name }));
                            }}
                            className="flex items-center justify-between px-2.5 py-1.5 cursor-pointer"
                          >
                            <div className="flex items-center gap-3 overflow-hidden flex-1">
                              <div className="w-8 h-8 rounded-lg bg-card border border-border flex items-center justify-center shrink-0">
                                <Briefcase className="w-4 h-4 text-muted-foreground" />
                              </div>
                              <div className="flex flex-col overflow-hidden">
                                <span className="text-sm font-medium text-foreground truncate">{project.name}</span>
                                <span className="text-[10px] text-muted-foreground/80 truncate">{t('chat.menu_local_project')}</span>
                              </div>
                            </div>
                            {activeProject?.id === project.id && (
                              <Check className="w-4 h-4 text-primary shrink-0" />
                            )}
                          </DropdownMenuItem>
                        ))}
                        {projects.length > 0 && <DropdownMenuSeparator className="bg-border my-1" />}
                        <DropdownMenuItem onClick={() => setIsProjectCreateModalOpen(true)} className="flex items-center gap-3 px-2.5 py-1.5 cursor-pointer">
                          <Plus className="w-4 h-4 text-muted-foreground" />
                          <span className="text-sm font-medium text-foreground">{t('chat.menu_new_project')}</span>
                        </DropdownMenuItem>
                      </DropdownMenuSubContent>
                    </DropdownMenuPortal>
                  </DropdownMenuSub>

                  <DropdownMenuSeparator className="bg-border my-1" />

                  <DropdownMenuSub>
                    <DropdownMenuSubTrigger disabled={composerDisabled} className="flex items-center gap-3 px-2.5 py-1.5 cursor-pointer mb-0.5 data-[state=open]:bg-muted">
                      <Wrench className="w-4 h-4 text-muted-foreground shrink-0" />
                      <span className="text-sm font-medium text-foreground flex-1">{t('chat.menu_skills')}</span>
                    </DropdownMenuSubTrigger>
                    <DropdownMenuPortal>
                      <DropdownMenuSubContent className="w-60 p-1">
                        {installedSkills.length === 0 && (
                          <DropdownMenuItem disabled className="flex flex-col items-start gap-0.5 px-2.5 py-1.5 cursor-not-allowed opacity-60 mb-0.5">
                            <span className="text-sm font-medium text-foreground">
                              {skillsError ? t('chat.menu_skills_failed') : t('chat.menu_no_skills')}
                            </span>
                            {skillsError && (
                              <span className="text-xs text-muted-foreground break-words">{skillsError}</span>
                            )}
                          </DropdownMenuItem>
                        )}
                        {installedSkills.map(skill => (
                          <DropdownMenuItem
                            key={skill.id}
                            onClick={() => setSelectedSkill?.({ name: skill.name, provider: 'ocean', desc: skill.description, icon: Wrench })}
                            className="flex items-center gap-3 px-2.5 py-1.5 cursor-pointer mb-0.5"
                          >
                            <FileText className="w-4 h-4 text-muted-foreground shrink-0" />
                            <span className="text-sm font-medium text-foreground truncate">{skill.name}</span>
                          </DropdownMenuItem>
                        ))}
                        {installedSkills.length > 0 && <DropdownMenuSeparator className="bg-border my-1" />}
                        <DropdownMenuItem onClick={() => onMainTabChange?.('library')} className="flex items-center gap-3 px-2.5 py-1.5 cursor-pointer mb-0.5">
                          <Archive className="w-4 h-4 text-muted-foreground shrink-0" />
                          <span className="text-sm font-medium text-foreground">{t('chat.menu_manage_skills')}</span>
                        </DropdownMenuItem>
                        <DropdownMenuItem onClick={() => onMainTabChange?.('library')} className="flex items-center gap-3 px-2.5 py-1.5 cursor-pointer">
                          <Plus className="w-4 h-4 text-muted-foreground shrink-0" />
                          <span className="text-sm font-medium text-foreground">{t('chat.menu_add_skill')}</span>
                        </DropdownMenuItem>
                      </DropdownMenuSubContent>
                    </DropdownMenuPortal>
                  </DropdownMenuSub>
                  <DropdownMenuItem disabled className="flex items-center gap-3 px-2.5 py-1.5 cursor-not-allowed opacity-40 mb-0.5">
                    <Puzzle className="w-4 h-4 text-muted-foreground" />
                    <span className="text-sm font-medium text-foreground">{t('chat.menu_add_plugins')}</span>
                  </DropdownMenuItem>

                  <DropdownMenuSeparator className="bg-border my-1" />

                  <DropdownMenuItem disabled={composerDisabled} onClick={() => setIsSearchMode(!isSearchMode)} className="flex items-center justify-between px-2.5 py-1.5 cursor-pointer mb-0.5">
                    <div className="flex items-center gap-3">
                      <Globe className="w-4 h-4 text-muted-foreground" />
                      <span className="text-sm font-medium text-foreground">{t('chat.menu_web_search')}</span>
                    </div>
                    {isSearchMode && <Check className="w-4 h-4 text-primary" />}
                  </DropdownMenuItem>
                  <DropdownMenuItem disabled={composerDisabled} onClick={() => setIsKnowledgeMode(!isKnowledgeMode)} className="flex items-center justify-between px-2.5 py-1.5 cursor-pointer mb-0.5">
                    <div className="flex items-center gap-3">
                      <Database className="w-4 h-4 text-muted-foreground" />
                      <span className="text-sm font-medium text-foreground">{t('chat.menu_knowledge')}</span>
                    </div>
                    {isKnowledgeMode && <Check className="w-4 h-4 text-primary" />}
                  </DropdownMenuItem>
                  {onEnvironmentChange && !environmentInContextBar && (
                    <EnvironmentMenuSubmenu environment={environment}
                      options={environmentOptions}
                      connectHint={environmentConnectHint}
                      onChange={onEnvironmentChange} t={t} />
                  )}
                  {memory && !localEnvironment && (
                    <MemoryMenuItem memory={memory} t={t} />
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
              {/* Permission: composer bottom row, left side, right of "+".
                  Same trigger/popup/tier behavior local and cloud;
                  hidden in incognito like the other context controls. */}
              {!hideContextControls && (
            <DropdownMenu open={isPermissionOpen} onOpenChange={(open) => {
              if (open) openOverlay('permission-popover');
              setIsPermissionOpen(open);
            }}>
    <DropdownMenuTrigger asChild>
      <button
        className={cn(
          contextTriggerClass,
          permissionMode === 'bypass'
            ? "text-permission-warning"
            : "text-muted-foreground",
        )}
        title={t('chat.approval_center')}
      >
        <PermissionIcon
          className={cn(
            'size-3.5',
            permissionMode === 'bypass' && 'text-permission-warning',
            (!permissionTier || (permissionTier.warn && permissionMode !== 'bypass')) && 'text-orange-500',
          )}
        />
        <span className="hidden sm:inline text-[11px] font-medium whitespace-nowrap">
          {t(`chat.permission_mode.${permissionMode}`, t('chat.permission_mode.unknown'))}
        </span>
      </button>
    </DropdownMenuTrigger>
    {/* 样式与位置对齐 + 号按钮：锚定按钮向上弹出，毛玻璃卡片 */}
    <DropdownMenuContent
      align="start"
      side="top"
      className={cn(CHAT_OVERLAY_SURFACE, "w-[340px] p-4 mb-2")}
    >
      <div className="max-h-[70vh] overflow-y-auto">
        <ApprovalCenter
          mode={permissionMode}
          onSelectMode={handlePermissionModeChange}
          onClose={() => setIsPermissionOpen(false)}
        />
      </div>
    </DropdownMenuContent>
  </DropdownMenu>
              )}

            </div>

            <div ref={composerRightRef} data-composer-right className={cn("flex shrink-0 items-center gap-1 sm:gap-1.5", compactComposer && "col-start-3 row-start-1")}>

              <button
                onClick={() => {
                  if (!isSupported) {
                    alert(t('chat.voice_unsupported'));
                    return;
                  }
                  const current = voiceEditorRef.current;
                  if (current && !current.isDestroyed) voiceAnchor.current = { editor: current, doc: current.state.doc, from: current.state.selection.from, to: current.state.selection.to };
                  toggle();
                }}
                className={cn(
                  "w-9 h-9 sm:w-10 sm:h-10 shrink-0 rounded-full flex items-center justify-center transition-all duration-300 relative text-muted-foreground hover:bg-muted hover:text-foreground",
                  !isSupported && "opacity-50 cursor-not-allowed"
                )}
                title={!isSupported ? t('chat.voice_unsupported') : t('chat.voice_dictation', 'Voice dictation')}
                aria-label={t('chat.voice_dictation', 'Voice dictation')}
              >
                <Mic className="w-4 h-4 sm:w-5 sm:h-5" />
              </button>

              {/* Running turn: stop stays its own button and the
                  send button queues the draft behind the turn
                  instead of refusing it. Idle: send as before. */}
              {isLoading && (
                <button type="button" data-composer-stop
                  onClick={handleStop}
                  aria-label={t('chat.stop')}
                  title={t('chat.stop')}
                  className="w-9 h-9 sm:w-10 sm:h-10 shrink-0 rounded-full flex items-center justify-center transition-all duration-300 relative bg-foreground text-background shadow-sm">
                  <Square className="w-4 h-4 fill-current" />
                </button>
              )}
              {(!localInput.trim() && attachments.length === 0 && !selectedSkill) ? (
                !isLoading && (
                <button
                  onClick={() => alert(t('chat.voice_chat_soon'))}
                  className="w-9 h-9 sm:w-10 sm:h-10 shrink-0 rounded-full flex items-center justify-center transition-all duration-300 relative text-muted-foreground hover:bg-muted hover:text-foreground"
                  title={t('chat.voice_chat')}
                >
                  <AudioLines className="w-4 h-4 sm:w-5 sm:h-5" />
                </button>
                )
              ) : (
                <button type="button" data-composer-send
                  disabled={composerDisabled}
                  aria-label={t(isLoading ? 'chat.queue.enqueue' : 'chat.send')}
                  title={t(isLoading ? 'chat.queue.enqueue' : 'chat.send')}
                  onClick={() => {
                    if (composerDisabled) return;
                    if (setGhostText) setGhostText('');
                    onFormSubmit();
                  }}
                  className="w-9 h-9 sm:w-10 sm:h-10 shrink-0 rounded-full flex items-center justify-center transition-all duration-300 relative overflow-hidden bg-brand-action hover:bg-brand-action-hover text-primary-foreground shadow-sm"
                >
                  <ArrowUp className="w-4 h-4 sm:w-5 sm:h-5 stroke-[2.5]" />
                </button>
              )}
            </div>
              </>
            )}
          </div>
          </div>
        </div>

        {/* Context bar (#12): one resident row under the composer.
            Desktop: environment (where it runs) -> folder
            (workspace) -> branch (git folders) on the left, model
            at the right; environment a single selector switchable
            only before the first message; after sending,
            environment/folder/branch hide and only the model
            remains in this row. Web: folder on the left, model at
            the right, environment not resident (defaults to
            cloud, "+" menu entry). Permission is not in this row:
            it sits in the composer bottom row, left side, right
            of "+". */}
        {/* contain: the unwrapped row must never widen the chat column. */}
        <div ref={observeContextBar} data-context-bar
          className="relative mx-2 mt-2 flex items-center gap-x-1 px-1 text-[11px] [contain:inline-size]">
          {!hideContextControls && (
            <>
          {!hideContextPickers && (
            <>
          {environmentInContextBar && (
            <>
              <EnvironmentSelector environment={environment}
                options={environmentOptions}
                onChange={onEnvironmentChange} t={t} />
              <span data-context-separator className="text-muted-foreground/50">/</span>
            </>
          )}
          {environment === 'local' ? (
            <>
              <Tooltip delayDuration={250}>
                <TooltipTrigger asChild>
                  <span className="inline-flex shrink-0">
                    <button
                      type="button"
                      ref={workspacePickerTriggerRef}
                      onClick={() => setIsWorkspacePickerOpen((open) => !open)}
                      disabled={!workspaceFolderEditable || !desktopApi?.openFolderPicker}
                      className={cn(
                        contextTriggerClass,
                        "min-w-0 text-[11px] text-foreground",
                        !(workspaceFolderEditable && desktopApi?.openFolderPicker) && "cursor-default opacity-80",
                      )}
                      aria-label={workspaceFolderName
                        ? `${workspaceFolderAction}: ${workspaceFolderName}`
                        : workspaceFolderAction}
                    >
                      <Folder className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                      <span data-context-label="folder" className="truncate">
                        {workspaceFolderDisplayName}
                      </span>
                      {workspaceFolderEditable && desktopApi?.openFolderPicker && (
                        <ChevronDown className="h-3 w-3 shrink-0 text-muted-foreground" />
                      )}
                    </button>
                  </span>
                </TooltipTrigger>
                <TooltipContent side="top" variant="inverse" className="max-w-80 break-all">
                  {workspaceFolderDisplayName}
                </TooltipContent>
              </Tooltip>
              {branchControl && (
                <BranchSelector control={branchControl} t={t} />
              )}
              {isWorkspacePickerOpen && (
    <PopoverSurface
      ref={workspacePickerRef}
      className="absolute bottom-full left-0 mb-2 w-64 max-w-[calc(100vw_-_2rem)] overflow-hidden"
    >
      <Command label={t('chat.workspace_picker_title')}>
        <div className="flex items-center gap-2.5 border-b border-border px-3">
          <Search className="h-4 w-4 shrink-0 text-muted-foreground" />
          <Command.Input
            autoFocus
            placeholder={t('chat.workspace_search_placeholder')}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                setIsWorkspacePickerOpen(false);
              }
            }}
            className="h-10 w-full bg-transparent text-sm outline-none placeholder:text-muted-foreground"
          />
        </div>
        <Command.List className="max-h-64 overflow-y-auto p-1">
          <Command.Empty className="px-3 py-4 text-center text-sm text-muted-foreground">
            {t('chat.workspace_search_empty')}
          </Command.Empty>
          {workspacePaths.length > 0 && (
            <Command.Group aria-label={t('chat.workspace_recent')} className="p-0">
              {workspacePaths.map((path) => {
                const name = path.split(/[\\/]/).filter(Boolean).pop() || path;
                return (
                  <Command.Item
                    key={path}
                    value={path}
                    keywords={[name]}
                    onSelect={() => {
                      void selectWorkspacePath(path);
                      setIsWorkspacePickerOpen(false);
                    }}
                    className={cn(CHAT_OVERLAY_ROW, OVERLAY_MENU_ROW, CHAT_OVERLAY_COMMAND_ROW, "text-foreground")}
                  >
                    <Folder className="h-4 w-4 shrink-0 text-muted-foreground" />
                    <span className={cn("min-w-0 flex-1 truncate", workspacePath === path && "font-medium")}>
                      {name}
                    </span>
                    {workspacePath === path && <Check className="size-4 shrink-0 text-foreground" />}
                  </Command.Item>
                );
              })}
            </Command.Group>
          )}
          {workspacePaths.length > 0 && <Command.Separator className="mx-1 my-1 h-px bg-border" />}
          <Command.Item
            value={t('chat.workspace_browse')}
            onSelect={() => {
              setIsWorkspacePickerOpen(false);
              void handleSelectWorkspaceFolder();
            }}
            className={cn(CHAT_OVERLAY_ROW, OVERLAY_MENU_ROW, CHAT_OVERLAY_COMMAND_ROW, "text-foreground")}
          >
            <Plus className="h-4 w-4 shrink-0 text-muted-foreground" />
            <span className="flex-1">{t('chat.workspace_browse')}</span>
          </Command.Item>
          <Command.Item
            value={`no workspace ${t('chat.workspace_none')}`}
            onSelect={() => {
              void selectWorkspacePath(undefined);
              setIsWorkspacePickerOpen(false);
            }}
            className={cn(CHAT_OVERLAY_ROW, OVERLAY_MENU_ROW, CHAT_OVERLAY_COMMAND_ROW, "text-foreground")}
          >
            <CloseIcon className="size-4 shrink-0 text-muted-foreground" />
            <span className="flex-1">{t('chat.workspace_none')}</span>
            {!workspacePath && <Check className="size-4 shrink-0 text-foreground" />}
          </Command.Item>
        </Command.List>
      </Command>
    </PopoverSurface>
              )}
            </>
          ) : (
            cloudFolderControl ?? (
              <span role="img" aria-label={t('chat.workspace_folder_none')}
                className="flex h-7 shrink-0 items-center gap-1 rounded-full px-2 text-muted-foreground">
                <Folder aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                <span data-context-label="folder" aria-hidden="true">{t('chat.workspace_folder_none')}</span>
              </span>
            )
          )}
            </>
          )}
            </>
          )}
          <div data-context-model className="ml-auto flex shrink-0 items-center gap-1">
            <DropdownMenu open={isModelDropdownOpen && !composerDisabled} onOpenChange={setIsModelDropdownOpen}>
  <DropdownMenuTrigger asChild>
    <button disabled={composerDisabled}
      className={cn(contextTriggerClass, "text-muted-foreground disabled:opacity-50")}>
      <Box aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
      <span className="text-[11px] font-normal text-foreground max-w-[60px] sm:max-w-[120px] truncate">{activeDisplayName}</span>
      {onReasoningEffortChange && (
        <span className="text-[11px] font-normal text-muted-foreground whitespace-nowrap"
          title={t('chat.reasoning_effort')}>
          {t(`chat.reasoning_effort_${reasoningEffort ?? 'default'}`)}
        </span>
      )}
      <ChevronDown className={cn("w-3 h-3 transition-transform shrink-0", isModelDropdownOpen ? "rotate-180" : "")} />
    </button>
  </DropdownMenuTrigger>
  <DropdownMenuContent align="end" className="w-60 p-1.5">
    <DropdownMenuSub>
      <DropdownMenuSubTrigger className="gap-2 px-2.5 py-2 [&>svg:last-child]:ml-0">
        <Box className="text-muted-foreground" />
        <span className="shrink-0">{t('chat.available_models')}</span>
        <span className="ml-auto min-w-0 truncate text-xs font-normal text-muted-foreground">
          {activeDisplayName}
        </span>
      </DropdownMenuSubTrigger>
      <DropdownMenuPortal>
        <DropdownMenuSubContent sideOffset={8} className="w-60 p-1.5">
          <div className="max-h-[min(300px,60vh)] overflow-y-auto no-scrollbar">
            <ModelSelectionMenuItems
              models={models}
              selectedModelId={selectedModelId}
              setSelectedModelId={setSelectedModelId}
              t={t}
            />
          </div>
        </DropdownMenuSubContent>
      </DropdownMenuPortal>
    </DropdownMenuSub>
    {onReasoningEffortChange && (
      <DropdownMenuSub>
        <DropdownMenuSubTrigger className="gap-2 px-2.5 py-2 [&>svg:last-child]:ml-0">
          <Brain className="text-muted-foreground" />
          <span className="shrink-0">{t('chat.reasoning_effort')}</span>
          <span className="ml-auto min-w-0 truncate text-xs font-normal text-muted-foreground">
            {t(`chat.reasoning_effort_${reasoningEffort ?? 'default'}`)}
          </span>
        </DropdownMenuSubTrigger>
        <DropdownMenuPortal>
          <DropdownMenuSubContent sideOffset={8} className="w-44 p-1.5">
            <ReasoningEffortMenuItems
              reasoningEffort={reasoningEffort}
              onReasoningEffortChange={onReasoningEffortChange}
              t={t}
            />
          </DropdownMenuSubContent>
        </DropdownMenuPortal>
      </DropdownMenuSub>
    )}
  </DropdownMenuContent>
</DropdownMenu>
            {tokenUsage !== undefined && <TokenUsageIndicators usage={tokenUsage} t={t} />}
          </div>
        </div>
      </div>

      <BypassPermissionDialog open={bypassConfirmationOpen}
        onOpenChange={setBypassConfirmationOpen}
        onConfirm={() => onPermissionModeChange?.('bypass')} />

      <ProjectCreateModal
        client={client}
        isOpen={isProjectCreateModalOpen}
        onClose={() => setIsProjectCreateModalOpen(false)}
        onCreated={project => {
          setIsProjectCreateModalOpen(false);
          // The creation response identifies the project, even if names collide.
          setActiveProjectId(project.id);
          void fetchProjects();
          globalToast(t('chat.project_created', { name: project.name, defaultValue: 'Project created: {{name}}' }), 'success');
          onOpenProject?.(project.id);
        }}
      />
    </div>
  );
});
