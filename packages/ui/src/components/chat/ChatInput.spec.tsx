import React from 'react';
import { Check, Lock } from 'lucide-react';
import { describe, expect, it, vi } from 'vitest';
import { AttachmentCard, ChatInput, composerSkillCards, MemoryMenuItem, ModelSelectionMenuItems, QueuedMessagesList, ReasoningEffortMenuItems } from './ChatInput';
import type { SessionTokenUsage } from './TokenUsageIndicators';
import { renderToStaticMarkup } from 'react-dom/server';
import { WorkspaceProvider } from '../../contexts/WorkspaceContext';
import { TooltipProvider } from '../ui/tooltip';
import zh from '../../locales/zh.json';
import en from '../../locales/en.json';

const makeT = (locale: unknown) => (key: string) => {
  const value = key.split('.').reduce<unknown>(
    (node, part) => (node as Record<string, unknown>)?.[part], locale);
  return typeof value === 'string' ? value : key;
};
const t = makeT(zh);
const models = [
  { id: 'deepseek-flash', name: 'deepseek-flash', provider: 'deepseek' },
  { id: 'gpt-6-luna', name: 'gpt-6-luna', provider: 'openai' },
];

function findByModelId(node: unknown, modelId: string): any {
  if (!node || typeof node !== 'object') return undefined;
  const element = node as React.ReactElement<any>;
  if (element.props?.['data-model-id'] === modelId) return element;
  for (const child of React.Children.toArray(element.props?.children)) {
    const found = findByModelId(child, modelId);
    if (found) return found;
  }
  return undefined;
}

describe('ChatInput model menu (A2 auto)', () => {
  it('renders Auto first with peak/off-peak copy and a check when selected', () => {
    // Radix menu items need a live Menu context and portals render
    // nothing under SSR, so assert on the element tree the menu renders.
    const tree = ModelSelectionMenuItems({
      models, selectedModelId: 'auto', setSelectedModelId: () => undefined, t,
    });
    const items = React.Children.toArray((tree as React.ReactElement<any>).props.children) as React.ReactElement<any>[];
    expect(items.map(item => item.props['data-model-id']))
      .toEqual(['auto', 'deepseek-flash', 'gpt-6-luna']);
    const autoText = JSON.stringify(items[0].props.children, (key, value) =>
      key === 'type' || key === '_owner' ? undefined : value);
    expect(autoText).toContain('自动');
    expect(autoText).toContain('按峰谷时段自动路由');
    const hasCheck = (node: unknown): boolean => {
      if (!node || typeof node !== 'object') return false;
      const element = node as React.ReactElement<any>;
      if (element.type === Check) return true;
      return React.Children.toArray(element.props?.children).some(hasCheck);
    };
    expect(hasCheck(items[0])).toBe(true);
    expect(hasCheck(items[1])).toBe(false);
    // Copy must not hardcode the routed models.
    expect(zh.chat.model_auto_desc).not.toMatch(/Luna|DeepSeek/i);
    expect(en.chat.model_auto).toBe('Auto');
    expect(en.chat.model_auto_desc).not.toMatch(/Luna|DeepSeek/i);
  });

  it('reports auto and concrete picks through the selection callback', () => {
    const setSelectedModelId = vi.fn();
    const tree = ModelSelectionMenuItems({
      models, selectedModelId: 'deepseek-flash', setSelectedModelId, t,
    });
    const autoItem = findByModelId(tree, 'auto');
    expect(autoItem).toBeTruthy();
    autoItem.props.onSelect({ preventDefault: () => undefined });
    expect(setSelectedModelId).toHaveBeenCalledWith('auto');

    const concreteItem = findByModelId(tree, 'gpt-6-luna');
    concreteItem.props.onSelect({ preventDefault: () => undefined });
    expect(setSelectedModelId).toHaveBeenCalledWith('gpt-6-luna');
  });
});

describe('ChatInput reasoning effort menu (same in both environments)', () => {
  it('renders default/low/high/max with a check on the pick and reports changes', () => {
    const onReasoningEffortChange = vi.fn();
    const tree = ReasoningEffortMenuItems({
      reasoningEffort: 'high', onReasoningEffortChange, t,
    }) as React.ReactElement<any>;
    const items = React.Children.toArray(tree.props.children)
      .filter((child): child is React.ReactElement<any> =>
        React.isValidElement(child)
        && Boolean((child as React.ReactElement<any>).props['data-reasoning-effort']));
    expect(items.map(item => item.props['data-reasoning-effort']))
      .toEqual(['default', 'low', 'high', 'max']);
    const text = JSON.stringify(tree.props.children, (key, value) =>
      key === 'type' || key === '_owner' ? undefined : value);
    expect(text).toContain('高');
    const hasCheck = (node: unknown): boolean => {
      if (!node || typeof node !== 'object') return false;
      const element = node as React.ReactElement<any>;
      if (element.type === Check) return true;
      return React.Children.toArray(element.props?.children).some(hasCheck);
    };
    expect(items.map(hasCheck)).toEqual([false, false, true, false]);
    items[3].props.onSelect();
    expect(onReasoningEffortChange).toHaveBeenCalledWith('max');
    items[0].props.onSelect();
    expect(onReasoningEffortChange).toHaveBeenCalledWith(undefined);
  });
});

describe('ChatInput memory menu item (incognito UI)', () => {
  const hasIcon = (node: unknown, icon: unknown): boolean => {
    if (!node || typeof node !== 'object') return false;
    const element = node as React.ReactElement<any>;
    if (element.type === icon) return true;
    return React.Children.toArray(element.props?.children)
      .some(child => hasIcon(child, icon));
  };

  it('shows a check when memory is on and toggles before the first message', () => {
    const onChange = vi.fn();
    const item = MemoryMenuItem({
      memory: { enabled: true, locked: false, onChange }, t,
    }) as React.ReactElement<any>;
    expect(item.props['data-memory-toggle']).toBe(true);
    expect(item.props.disabled).toBe(false);
    expect(hasIcon(item, Check)).toBe(true);
    expect(hasIcon(item, Lock)).toBe(false);
    item.props.onClick();
    expect(onChange).toHaveBeenCalledWith(false);
  });

  it('is locked and unchecked when memory is off after the first message', () => {
    const onChange = vi.fn();
    const item = MemoryMenuItem({
      memory: { enabled: false, locked: true, onChange }, t,
    }) as React.ReactElement<any>;
    expect(item.props.disabled).toBe(true);
    expect(hasIcon(item, Check)).toBe(false);
    expect(hasIcon(item, Lock)).toBe(true);
    item.props.onClick();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('carries ghost/memory copy in both locales', () => {
    for (const locale of [zh, en] as any[]) {
      expect(locale.chat.memory_off).toBeTruthy();
      expect(locale.chat.memory_locked).toBeTruthy();
      expect(locale.chat.incognito_enter).toBeTruthy();
      expect(locale.chat.incognito_exit).toBeTruthy();
      expect(locale.chat.memory_save_failed).toBeUndefined();
    }
  });
});

describe('ChatInput skills menu source (local/cloud one menu)', () => {
  const cloud = [{ id: 'c1', name: 'cloud-skill', description: 'Cloud' }];
  const local = [{ name: 'review', description: 'Review code' }];

  it('cloud lists Gateway-installed skills', () => {
    expect(composerSkillCards(false, cloud, local)).toEqual(cloud);
  });

  it('local lists host-discovered skills in the same row shape', () => {
    expect(composerSkillCards(true, cloud, local)).toEqual([
      { id: 'review', name: 'review', description: 'Review code' },
    ]);
    expect(composerSkillCards(true, cloud, undefined)).toEqual([]);
  });

  it('system slash commands have copy in both locales', () => {
    for (const locale of [zh, en] as any[]) {
      expect(locale.chat.slash.clear_desc).toBeTruthy();
      expect(locale.chat.slash.prompt_desc).toBeTruthy();
      expect(locale.chat.slash.prompt_template).toBeTruthy();
    }
  });
});

describe('ChatInput context bar after sending', () => {
  const tEn = (key: string, fallback?: string) => {
    const value = key.split('.').reduce<unknown>(
      (node, part) => (node as Record<string, unknown>)?.[part], en);
    return typeof value === 'string' ? value : fallback ?? key;
  };
  const render = (
    hideContextPickers: boolean,
    cloud = false,
    hideContextControls = false,
    tokenUsage?: SessionTokenUsage,
  ) =>
    renderToStaticMarkup(
      <TooltipProvider><WorkspaceProvider token={null}>
      <ChatInput
        localInput="" setLocalInput={() => undefined}
        attachments={[]} addFiles={() => undefined}
        removeFile={() => undefined}
        isModelDropdownOpen={false} setIsModelDropdownOpen={() => undefined}
        isSearchMode={false} setIsSearchMode={() => undefined}
        isKnowledgeMode={false} setIsKnowledgeMode={() => undefined}
        onFormSubmit={() => undefined} handleStop={() => undefined}
        isLoading={false} models={models} selectedModelId="auto"
        setSelectedModelId={() => undefined}
        textAreaRef={React.createRef<HTMLTextAreaElement>()}
        t={tEn}
        tokenUsage={tokenUsage}
        environment={cloud ? 'cloud' : 'local'}
        localEnvironment={!cloud}
        environmentInContextBar
        onEnvironmentChange={() => undefined}
        hideContextPickers={hideContextPickers}
        hideContextControls={hideContextControls}
        workspacePath="/repo-b"
        cloudFolderControl={<span data-cloud-folder>repo-chip</span>}
        branchControl={{
          label: 'feat/x', branches: ['main', 'feat/x'],
          selectedBranch: 'feat/x', worktreeEnabled: false,
          onSelectBranch: () => undefined,
          onWorktreeChange: () => undefined,
        }}
      />
      </WorkspaceProvider></TooltipProvider>);

  it('draft shows environment, folder and branch; permission and model stay', () => {
    const html = render(false);
    expect(html).toContain('data-environment-selector');
    expect(html).toContain('repo-b');
    expect(html).toContain('data-branch-pill');
    expect(html).toContain('data-context-label="environment"');
    expect(html).toContain('data-context-label="folder"');
    expect(html).toContain('data-context-label="branch"');
    expect(html).toContain('feat/x');
  });

  it('after sending, environment/folder/branch hide; permission and model remain', () => {
    const html = render(true);
    expect(html).not.toContain('data-environment-selector');
    expect(html).not.toContain('repo-b');
    expect(html).not.toContain('data-branch-pill');
    // Permission tier label and the model picker are still there.
    expect(html).toContain(en.chat.permission_mode.auto);
    expect(html).toContain(en.chat.model_auto);
    // No empty placeholder row for the hidden pickers.
    expect(html).toContain('data-context-bar');
  });

  it('permission sits in the composer bottom row right of "+", model stays in the context bar', () => {
    // Local and cloud, draft and after sending: same position.
    for (const html of [render(false), render(true), render(false, true), render(true, true)]) {
      const permissionTitle = en.chat.approval_center.replaceAll('&', '&amp;');
      const left = html.indexOf('data-composer-left');
      const plus = html.indexOf(en.chat.add_context);
      const permission = html.indexOf(permissionTitle);
      const right = html.indexOf('data-composer-right');
      const contextBar = html.indexOf('data-context-bar');
      expect(left).toBeGreaterThanOrEqual(0);
      expect(plus).toBeGreaterThan(left);
      expect(permission).toBeGreaterThan(plus);
      expect(right).toBeGreaterThan(permission);
      expect(contextBar).toBeGreaterThan(right);
      // Model picker remains in the context bar; permission does not.
      const bar = html.slice(contextBar);
      expect(bar).toContain(en.chat.model_auto);
      expect(bar).not.toContain(permissionTitle);
    }
  });

  it('incognito hides permission with the context controls; model remains', () => {
    const html = render(false, false, true);
    expect(html).not.toContain(en.chat.approval_center.replaceAll('&', '&amp;'));
    expect(html.slice(html.indexOf('data-context-bar'))).toContain(en.chat.model_auto);
  });

  it('keeps one context usage entry immediately to the right of the model picker', () => {
    const html = render(false, false, false, {
      context: {
        promptTokens: 100,
        estimatedTokens: 125,
        contextWindow: 1000,
        breakdown: { systemTokens: 25, toolTokens: 30, messageTokens: 70 },
      },
      totals: {
        inputTokens: 100,
        outputTokens: 25,
        cacheReadTokens: 0,
        cacheTrackedInputTokens: 100,
        unknownCalls: 0,
        measuredCalls: 1,
        estimatedCostUsd: 0.0001,
      },
    });
    const contextBar = html.slice(html.indexOf('data-context-bar'));
    const model = contextBar.indexOf(en.chat.model_auto);
    const contextUsage = contextBar.indexOf(`aria-label="${en.chat.meta.context_usage}"`);

    expect(model).toBeGreaterThanOrEqual(0);
    expect(contextUsage).toBeGreaterThan(model);
    expect(contextBar.split(`aria-label="${en.chat.meta.context_usage}"`)).toHaveLength(2);
    expect(contextBar).not.toContain(en.chat.meta.show_session_usage);
  });

  it('cloud folder chip hides after sending too', () => {
    expect(render(false, true)).toContain('data-cloud-folder');
    expect(render(true, true)).not.toContain('data-cloud-folder');
  });
});

// Attachment cards and the send queue (docs/architecture/
// composer-message-flow.md): thumbnail from attach time, failed
// cards visible with reason + retry, queued sends visible and
// cancellable — same components in main and side chat.
describe('attachment card and queued messages', () => {
  it('image card shows its thumbnail before upload finishes', () => {
    const html = renderToStaticMarkup(
      <AttachmentCard t={t} onRemove={() => undefined} file={{
        id: 'a1', name: 'shot.png', contentType: 'image/png',
        status: 'uploading', isUploading: true,
        previewUrl: 'blob:preview-1',
      }} />);
    expect(html).toContain('data-attachment-thumbnail');
    expect(html).toContain('blob:preview-1');
    expect(html).toContain('shot.png');
    expect(html).toContain('data-attachment-status="uploading"');
  });

  it('failed card stays visible with its reason and retry', () => {
    const html = renderToStaticMarkup(
      <AttachmentCard t={t} onRemove={() => undefined}
        onRetry={() => undefined} file={{
          id: 'a2', name: 'huge.bin',
          contentType: 'application/octet-stream',
          status: 'failed', isUploading: false,
          errorReason: 'file-too-large',
        }} />);
    expect(html).toContain('data-attachment-status="failed"');
    expect(html).toContain(zh.chat.attachment_failed['file-too-large']);
    expect(html).toContain('data-attachment-retry');
  });

  it('ready reference/local cards preview on click, not dead controls', () => {
    const onPreview = vi.fn();
    for (const file of [
      { id: 'r1', name: 'a.ts', contentType: 'application/octet-stream',
        status: 'ready', isUploading: false, referencePath: '0:src/a.ts' },
      { id: 'l1', name: 'note.txt', contentType: 'text/plain',
        status: 'ready', isUploading: false, localDataBase64: 'aGk=' },
    ]) {
      const tree = AttachmentCard({
        t, file, onRemove: () => undefined, onPreview,
      }) as React.ReactElement<any>;
      expect(tree.props.className).toContain('cursor-pointer');
      tree.props.onClick();
    }
    expect(onPreview).toHaveBeenCalledTimes(2);
    expect(onPreview.mock.calls[0][0].referencePath).toBe('0:src/a.ts');
  });

  it('queued sends list in order with cancel; failed keeps retry', () => {
    const html = renderToStaticMarkup(
      <QueuedMessagesList t={t}
        onCancel={() => undefined} onRetry={() => undefined}
        items={[
          { id: 'q1', label: 'first queued', status: 'failed' },
          { id: 'q2', label: 'second queued', status: 'waiting' },
        ]} />);
    expect(html.indexOf('first queued'))
      .toBeLessThan(html.indexOf('second queued'));
    expect(html).toContain(zh.chat.queue.failed);
    expect(html).toContain(zh.chat.queue.waiting);
    expect(html).toContain('data-queued-retry');
    expect(html.match(/data-queued-cancel/g)).toHaveLength(2);
    expect(renderToStaticMarkup(
      <QueuedMessagesList t={t} items={[]} />)).toBe('');
  });
});
