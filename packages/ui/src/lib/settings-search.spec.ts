import { describe, expect, it } from 'vitest';
import {
  SETTINGS_TAB_KEYWORDS,
  filterSettingsTabs,
} from './settings-search';
import { providerConfigPayload } from './provider-config';

const tabs = [
  { id: 'general', label: '通用设置' },
  { id: 'providers', label: '模型供应商' },
  { id: 'connectors', label: '连接器' },
  { id: 'memory', label: '记忆' },
].map((tab) => ({ ...tab, keywords: SETTINGS_TAB_KEYWORDS[tab.id] ?? [] }));

describe('filterSettingsTabs', () => {
  it('returns every tab for an empty query', () => {
    expect(filterSettingsTabs(tabs, '  ')).toHaveLength(4);
  });

  it('matches labels and bilingual keywords', () => {
    expect(filterSettingsTabs(tabs, '供应商').map((t) => t.id)).toEqual([
      'providers',
    ]);
    expect(filterSettingsTabs(tabs, 'api key').map((t) => t.id)).toEqual([
      'providers',
    ]);
    expect(filterSettingsTabs(tabs, 'MCP').map((t) => t.id)).toEqual([
      'connectors',
    ]);
    expect(filterSettingsTabs(tabs, 'oauth').map((t) => t.id)).toEqual([
      'connectors',
    ]);
    expect(filterSettingsTabs(tabs, '不存在')).toEqual([]);
    expect(
      filterSettingsTabs(tabs, 'provider api key').map((t) => t.id),
    ).toEqual(['providers']);
  });
});

describe('providerConfigPayload', () => {
  const draft = {
    baseUrl: ' https://api.example.com/v1 ',
    model: 'gpt-x',
    apiKey: '',
    clearApiKey: false,
    enabled: true,
  };

  it('omits an untouched key so the stored secret is kept', () => {
    expect(providerConfigPayload(draft)).toEqual({
      baseUrl: 'https://api.example.com/v1',
      model: 'gpt-x',
      enabled: true,
    });
  });

  it('sends a new key, and null only on explicit clear', () => {
    expect(providerConfigPayload({ ...draft, apiKey: ' sk-new ' }).apiKey).toBe(
      'sk-new',
    );
    expect(
      providerConfigPayload({ ...draft, clearApiKey: true }).apiKey,
    ).toBeNull();
  });
});
