import React from 'react';
import { Check } from 'lucide-react';
import { describe, expect, it, vi } from 'vitest';
import { ModelSelectionMenuItems } from './ChatInput';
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
