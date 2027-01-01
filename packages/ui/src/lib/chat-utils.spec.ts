import { describe, expect, it } from 'vitest';
import { getFriendlyToolName } from './chat-utils';

// Mirrors i18next in the app: the key wins, the inline default is the fallback.
const zh: Record<string, string> = {
  'chat.tool.ask_user_question': '向你提问',
  'chat.tool.bash': '运行命令',
};
const t = (key: string, fallback?: string) => zh[key] ?? fallback ?? key;

describe('getFriendlyToolName', () => {
  it('names AskUserQuestion instead of showing the raw identifier', () => {
    expect(getFriendlyToolName({ toolName: 'AskUserQuestion' }, t)).toBe('向你提问');
  });

  it('keeps the command after the shell title, with or without a description', () => {
    expect(getFriendlyToolName(
      { toolName: 'bash', input: { command: 'git status', description: '查看状态' } }, t,
    )).toBe('运行命令 → git status');
    expect(getFriendlyToolName({ toolName: 'bash', input: { command: 'git log' } }, t))
      .toBe('运行命令 → git log');
  });

  it('title-cases a tool the map does not know', () => {
    expect(getFriendlyToolName({ toolName: 'custom_tool' }, t)).toBe('Custom Tool');
  });
});
