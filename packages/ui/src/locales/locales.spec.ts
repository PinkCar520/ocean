import { describe, expect, it } from 'vitest';
import zh from './zh.json';
import en from './en.json';

describe('locale keys', () => {
  it('sidebar date groups exist in both locales', () => {
    for (const key of ['today', 'yesterday', 'last_7_days', 'older'] as const) {
      expect(zh.sidebar[key], `zh sidebar.${key}`).toBeTruthy();
      expect(en.sidebar[key], `en sidebar.${key}`).toBeTruthy();
    }
    expect(zh.sidebar.today).toBe('今天');
    expect(zh.sidebar.last_7_days).toContain('7');
  });

  it('tool activity summary keys exist in both locales', () => {
    const zhKeys = Object.keys(zh.chat.tool_activity).sort();
    const enKeys = Object.keys(en.chat.tool_activity).sort();
    expect(enKeys).toEqual(zhKeys);
  });

  it('node connection keys exist in both locales', () => {
    expect(Object.keys(en.node).sort()).toEqual(Object.keys(zh.node).sort());
  });
});
