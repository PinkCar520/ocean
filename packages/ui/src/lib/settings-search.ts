/**
 * Settings navigation search (docs/specs/settings-configuration.md §4):
 * the left-rail search filters tabs by label and by bilingual
 * keywords, so "api key", "供应商", "mcp" and "连接器" all land on
 * the right page regardless of interface language.
 */
export interface SettingsTabEntry {
  id: string;
  label: string;
  keywords: string[];
}

export const SETTINGS_TAB_KEYWORDS: Record<string, string[]> = {
  general: ['通用', '模型', '主题', '语言', 'general', 'model', 'theme', 'language', 'appearance'],
  account: ['账户', '账号', '个人', 'account', 'profile', 'sign out', '退出'],
  instructions: ['自定义指令', '指令', 'instructions', 'prompt'],
  permissions: ['权限', '安全', '审批', 'permissions', 'security', 'approval', 'auto', 'bypass'],
  providers: ['供应商', '模型供应商', 'api key', 'apikey', 'base url', '密钥', 'provider', 'providers', 'deepseek', 'anthropic', 'openai', 'gemini', 'dashscope', '连通'],
  connectors: ['连接器', 'mcp', 'oauth', '远程', 'sse', 'http', 'connector', 'connectors', '工具服务'],
  memory: ['记忆', 'memory', '敏感'],
  billing: ['用量', '配额', '账单', 'billing', 'usage', 'quota'],
};

export function filterSettingsTabs<T extends SettingsTabEntry>(
  tabs: readonly T[],
  query: string,
): T[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...tabs];
  const tokens = needle.split(/\s+/);
  return tabs.filter((tab) => {
    const haystacks = [tab.label, ...tab.keywords].map((entry) =>
      entry.toLowerCase(),
    );
    return tokens.every((token) =>
      haystacks.some((haystack) => haystack.includes(token)),
    );
  });
}
