import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SkillPreviewPanel } from './SkillPreviewPanel';
import { BrowserPane } from './BrowserPane';
import zh from '../../locales/zh.json';

const t = (key: string, options?: Record<string, unknown>) => {
  const value = key.split('.').reduce<unknown>(
    (node, part) => (node as Record<string, unknown>)?.[part], zh) as string;
  return Object.entries(options ?? {}).reduce(
    (text, [name, replacement]) => text.replace(`{{${name}}}`, String(replacement)),
    value);
};

const dataUrl = (content: string) =>
  `data:text/markdown;base64,${Buffer.from(content).toString('base64')}`;

const SKILL = '---\nname: my-skill\ndescription: Does a thing\n---\n\n# Hi\n';

describe('SkillPreviewPanel save skill', () => {
  it('enables save for a valid SKILL.md with a handler', () => {
    const html = renderToStaticMarkup(
      <SkillPreviewPanel
        attachment={{ url: dataUrl(SKILL), name: 'SKILL.md' }}
        onClose={() => undefined}
        onSaveSkill={async () => ({ name: 'my-skill' })}
        t={t}
      />,
    );
    expect(html).toContain('data-save-skill');
    expect(html).toContain('保存技能');
    expect(html).not.toContain('data-save-skill-reason');
    const button = /<button[^>]*data-save-skill[^>]*>/.exec(html)?.[0] ?? '';
    expect(button).not.toContain('disabled=""');
  });

  it('disables save with the reason for non-skill content', () => {
    const html = renderToStaticMarkup(
      <SkillPreviewPanel
        attachment={{ url: dataUrl('# just notes'), name: 'notes.md' }}
        onClose={() => undefined}
        onSaveSkill={async () => ({ name: 'x' })}
        t={t}
      />,
    );
    const button = /<button[^>]*data-save-skill[^>]*>/.exec(html)?.[0] ?? '';
    expect(button).toContain('disabled=""');
    expect(html).toContain('data-save-skill-reason');
    expect(html).toContain('只有 frontmatter 含 name 与 description');
  });

  it('disables save with the reason when no handler is wired', () => {
    const html = renderToStaticMarkup(
      <SkillPreviewPanel
        attachment={{ url: dataUrl(SKILL), name: 'SKILL.md' }}
        onClose={() => undefined}
        t={t}
      />,
    );
    expect(html).toContain('保存技能需要已登录的会话');
  });
});

describe('BrowserPane configuration surface', () => {
  it('offers the servers menu on a local workspace', () => {
    const html = renderToStaticMarkup(
      <BrowserPane
        bridge={{
          getLocalDevServer: async () => ({
            workspace: '/tmp/repo', script: null, command: null,
            configError: null, candidates: [], running: null,
          }),
        } as never}
        workspacePath="/tmp/repo"
        isLocal
        permissionMode="auto"
        onOpenConfigFile={() => undefined}
        t={t}
      />,
    );
    expect(html).toContain('data-browser-pane');
    expect(html).toContain('aria-label="服务器"');
    expect(html).toContain('检测开发服务器');
  });

  it('keeps URL preview and the servers menu in cloud', () => {
    const html = renderToStaticMarkup(
      <BrowserPane isLocal={false} permissionMode="auto" t={t} />,
    );
    expect(html).toContain('data-browser-pane');
    expect(html).toContain('aria-label="服务器"');
    expect(html).toContain(t('chat.browser_tab.url_placeholder'));
    expect(html).not.toContain('检测开发服务器');
  });
});
