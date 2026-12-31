'use client';

import React, { useEffect, useMemo, useState } from 'react';
import {
  Eye, Code2, X, Copy, Check, Cloud, LoaderCircle,
} from 'lucide-react';
import { motion } from 'framer-motion';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { useReducedMotion } from '../../lib/useReducedMotion';
import { parseSkillFrontmatter } from '../../lib/skill-save';
import { cn } from '../../lib/utils';

type Translate = (key: string, options?: any) => string;

export interface SkillPreviewAttachment {
  url: string;
  contentType?: string;
  name?: string;
}

interface SkillPreviewPanelProps {
  attachment: SkillPreviewAttachment;
  onClose: () => void;
  /**
   * Real save chain supplied by the session host (skill import API);
   * resolves with the saved name. Absent or invalid frontmatter =
   * the save action stays visible but disabled with the reason
   * stated, never a button that silently does nothing.
   */
  onSaveSkill?: (content: string) => Promise<{ name: string }>;
  /**
   * Embedded in the Files tab strip: the file tab already carries the
   * title and close action, so the panel header keeps only the
   * preview/source switch and content actions.
   */
  embedded?: boolean;
  t?: Translate;
}

const fallbackT: Translate = (key) => key;

export function SkillPreviewPanel({
  attachment, onClose, onSaveSkill, embedded = false, t = fallbackT,
}: SkillPreviewPanelProps) {
  const reducedMotion = useReducedMotion();
  const [copied, setCopied] = useState(false);
  const [viewMode, setViewMode] = useState<'preview' | 'code'>('preview');
  const [liveContent, setLiveContent] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<
    | { kind: 'idle' }
    | { kind: 'saving' }
    | { kind: 'saved'; name: string; content: string }
    | { kind: 'error'; message: string }
  >({ kind: 'idle' });

  const isImage = attachment.contentType?.startsWith('image/')
    || /\.(png|jpe?g|gif|webp|svg|avif|bmp|ico)$/i.test(attachment.name ?? '');

  // Uploaded attachments arrive as a remote URL, inline ones as a data
  // URL. Fetch remote text so the preview shows content, not the URL.
  useEffect(() => {
    setLiveContent(null);
    setLoadError(null);
    setSaveState({ kind: 'idle' });
    if (isImage || !/^(https?:|blob:)/i.test(attachment.url)) return;
    let cancelled = false;
    fetch(attachment.url)
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.text();
      })
      .then((text) => { if (!cancelled) setLiveContent(text); })
      .catch((err) => {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : String(err));
        }
      });
    return () => { cancelled = true; };
  }, [attachment.url, isImage]);

  const parsedData = useMemo(() => {
    let rawContent = '';
    const sourceData = liveContent ?? attachment.url;
    try {
      if (sourceData.startsWith('data:')) {
        const b64 = sourceData.split(',')[1] ?? '';
        const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        rawContent = new TextDecoder('utf-8').decode(bytes);
      } else if (/^(https?:|blob:)/i.test(sourceData)) {
        rawContent = liveContent ?? '';
      } else {
        rawContent = sourceData;
      }
    } catch {
      rawContent = t('chat.skill_preview.decode_failed');
    }

    // Strip skill-content wrapping tags and the trailing skill
    // directory note that can bleed into the preview payload.
    const cleanContent = rawContent
      .replace(/<skill_content[^>]*>\n?/g, '')
      .replace(/\n?<\/skill_content>/g, '')
      .replace(/Skill directory: .*?Relative paths in this skill are relative to the skill directory\.?/gi, '');

    let description = '';
    let bodyForPreview = cleanContent;
    const yamlRegex = /^---\r?\n([\s\S]*?)\r?\n---/;
    const match = cleanContent.match(yamlRegex);
    if (match) {
      const descMatch = match[1].match(/description:\s*(?:'([^']*)'|"([^"]*)"|(.*))/i);
      if (descMatch) {
        description = descMatch[1] || descMatch[2] || descMatch[3] || '';
      }
      bodyForPreview = cleanContent.replace(yamlRegex, '').trim();
    }
    return { raw: cleanContent, bodyForPreview, description };
  }, [attachment.url, liveContent, t]);

  const skillFrontmatter = parseSkillFrontmatter(parsedData.raw);
  const savedCurrent = saveState.kind === 'saved'
    && saveState.content === parsedData.raw;
  const saveDisabledReason = !onSaveSkill
    ? t('chat.skill_preview.save_skill_unavailable')
    : !skillFrontmatter
      ? t('chat.skill_preview.save_skill_invalid')
      : undefined;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(parsedData.raw);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  const handleSaveSkill = async () => {
    if (!onSaveSkill || !skillFrontmatter || saveState.kind === 'saving') {
      return;
    }
    const content = parsedData.raw;
    setSaveState({ kind: 'saving' });
    try {
      const result = await onSaveSkill(content);
      setSaveState({ kind: 'saved', name: result.name, content });
    } catch (err) {
      setSaveState({
        kind: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };

  return (
    <motion.div
      {...(embedded || reducedMotion
        ? { initial: false, animate: { x: 0, opacity: 1 } }
        : {
            initial: { x: '100%', opacity: 0 },
            animate: { x: 0, opacity: 1 },
            exit: { x: '100%', opacity: 0 },
            transition: { type: 'spring', damping: 25, stiffness: 200 },
          })}
      data-skill-preview
      className="relative flex h-full min-h-0 flex-1 flex-col bg-background"
    >
      <div className="z-10 flex h-12 shrink-0 items-center justify-between border-b border-border/80 bg-background/95 px-3 backdrop-blur">
        <div className="flex min-w-0 items-center gap-3">
          {!isImage && (
            <div className="flex items-center rounded-md border border-border/50 bg-muted/40 p-0.5"
              role="group" aria-label={t('chat.files.tabs_label')}>
              <button type="button"
                onClick={() => setViewMode('preview')}
                aria-pressed={viewMode === 'preview'}
                title={t('chat.skill_preview.preview')}
                aria-label={t('chat.skill_preview.preview')}
                className={cn('rounded-sm p-1 transition-colors',
                  viewMode === 'preview'
                    ? 'bg-background text-foreground shadow-sm'
                    : 'text-muted-foreground hover:text-foreground')}>
                <Eye className="h-4 w-4" />
              </button>
              <button type="button"
                onClick={() => setViewMode('code')}
                aria-pressed={viewMode === 'code'}
                title={t('chat.skill_preview.code')}
                aria-label={t('chat.skill_preview.code')}
                className={cn('rounded-sm p-1 transition-colors',
                  viewMode === 'code'
                    ? 'bg-background text-foreground shadow-sm'
                    : 'text-muted-foreground hover:text-foreground')}>
                <Code2 className="h-4 w-4" />
              </button>
            </div>
          )}
          {!embedded && (
            <span className="truncate text-[13px] font-semibold tracking-tight text-foreground">
              {attachment.name || t('chat.skill_preview.untitled')}
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {!isImage && (
            <button type="button"
              onClick={() => void handleSaveSkill()}
              disabled={Boolean(saveDisabledReason)
                || saveState.kind === 'saving' || savedCurrent}
              title={saveDisabledReason}
              aria-describedby={saveDisabledReason
                ? 'save-skill-reason' : undefined}
              data-save-skill
              className="flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[12px] font-medium text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50">
              {saveState.kind === 'saving'
                ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
                : savedCurrent
                  ? <Check className="h-3.5 w-3.5 text-status-success" />
                  : <Cloud className="h-3.5 w-3.5 text-status-info" />}
              {saveState.kind === 'saving'
                ? t('chat.skill_preview.saving_skill')
                : savedCurrent && saveState.kind === 'saved'
                  ? t('chat.skill_preview.saved_skill', {
                      name: saveState.name,
                    })
                  : t('chat.skill_preview.save_skill')}
            </button>
          )}
          {!isImage && (
            <button type="button"
              onClick={() => void handleCopy()}
              className="flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[12px] font-medium text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground">
              {copied
                ? <Check className="h-3.5 w-3.5 text-status-success" />
                : <Copy className="h-3.5 w-3.5" />}
              {copied ? t('chat.skill_preview.copied') : t('chat.skill_preview.copy')}
            </button>
          )}
          {!embedded && (
            <button type="button" onClick={onClose}
              aria-label={t('chat.skill_preview.close')}
              title={t('chat.skill_preview.close')}
              className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground">
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>

      {!isImage && saveDisabledReason && (
        <p id="save-skill-reason" data-save-skill-reason
          className="shrink-0 border-b border-border/60 px-3 py-1.5 text-[11px] text-muted-foreground">
          {saveDisabledReason}
        </p>
      )}
      {!isImage && saveState.kind === 'error' && (
        <p role="alert" data-save-skill-error
          className="shrink-0 border-b border-border/60 px-3 py-1.5 text-[11px] text-status-warning">
          {t('chat.skill_preview.save_skill_failed', {
            message: saveState.message,
          })}
        </p>
      )}
      {loadError && (
        <p role="alert" className="shrink-0 px-3 pt-2 text-xs text-status-warning">
          {t('chat.files.empty_load_failed')} {loadError}
        </p>
      )}

      <div className="custom-scrollbar min-h-0 flex-1 overflow-y-auto bg-background">
        {isImage ? (
          <div className="flex min-h-full items-center justify-center p-6 md:p-8">
            <img src={attachment.url}
              alt={attachment.name || t('chat.files.attachment_tab')}
              className="max-w-full rounded-xl border border-border shadow-sm" />
          </div>
        ) : viewMode === 'code' ? (
          <div className="p-6 md:p-8">
            <pre className="whitespace-pre-wrap break-words font-mono text-[13px] leading-relaxed text-muted-foreground">
              {parsedData.raw}
            </pre>
          </div>
        ) : (
          <div className="mx-auto max-w-[800px] p-6 font-serif md:px-10 md:py-8">
            {parsedData.description && (
              <div className="mb-8">
                <div className="mb-3 flex items-center gap-1.5 text-muted-foreground">
                  <span className="font-sans text-[13px] font-medium">
                    {t('chat.skill_preview.description')}
                  </span>
                </div>
                <p className="font-serif text-[15px] leading-relaxed text-foreground/90">
                  {parsedData.description}
                </p>
              </div>
            )}
            <div className="prose prose-slate prose-sm max-w-none md:prose-base prose-headings:font-serif prose-headings:font-bold prose-headings:tracking-tight prose-headings:text-foreground prose-h1:border-none prose-h1:pb-0 prose-h1:text-[28px] prose-h2:mt-10 prose-h2:text-[22px] prose-h3:text-[18px] prose-p:leading-relaxed prose-p:text-foreground/90 prose-li:text-foreground/90 prose-strong:text-foreground prose-table:text-[14px] prose-th:border-0 prose-th:border-b-2 prose-th:border-foreground/20 prose-th:px-2 prose-th:py-3 prose-th:text-left prose-th:font-bold prose-th:text-foreground prose-td:border-0 prose-td:border-b prose-td:border-border/60 prose-td:px-2 prose-td:py-3 prose-td:text-foreground/90 prose-pre:border prose-pre:border-border/30 prose-pre:bg-muted/30 prose-pre:font-sans prose-pre:text-foreground/90 prose-pre:shadow-sm prose-code:rounded-md prose-code:bg-primary/5 prose-code:px-1.5 prose-code:py-0.5 prose-code:font-sans prose-code:font-medium prose-code:text-primary prose-blockquote:border-l-4 prose-blockquote:border-primary/50 prose-blockquote:bg-transparent prose-blockquote:px-4 prose-blockquote:not-italic prose-blockquote:text-muted-foreground">
              <ReactMarkdown remarkPlugins={[remarkGfm]}>
                {parsedData.bodyForPreview}
              </ReactMarkdown>
            </div>
          </div>
        )}
      </div>
    </motion.div>
  );
}
