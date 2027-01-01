import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  FilePane, FILE_AUTO_SAVE_STORAGE_KEY, FILE_ICON_KINDS,
  FILE_SEARCH_IGNORE_STORAGE_KEY, loadFileAutoSavePreference,
  loadFileSearchIgnorePreference, persistFileAutoSavePreference,
  resolveFileAutoSaveSync,
} from './FilePane';
import { SkillPreviewPanel } from './SkillPreviewPanel';
import zh from '../../locales/zh.json';
import en from '../../locales/en.json';

const makeT = (locale: unknown) => (
  key: string, options?: Record<string, unknown>,
) => {
  const value = key.split('.').reduce<unknown>(
    (node, part) => (node as Record<string, unknown>)?.[part], locale,
  ) as string;
  return Object.entries(options ?? {}).reduce(
    (text, [name, v]) => text.replace(`{{${name}}}`, String(v)),
    value ?? key,
  );
};
const t = makeT(zh);

const skillContent = '---\nname: demo\ndescription: Demo skill\n---\n# Demo\n';
const skillAttachment = {
  name: 'SKILL.md',
  contentType: 'text/markdown',
  url: `data:text/markdown;base64,${Buffer.from(skillContent).toString('base64')}`,
};

describe('Files pane', () => {
  it('has an icon for every file kind classification', () => {
    expect(FILE_ICON_KINDS).toEqual(expect.arrayContaining([
      'folder', 'folder-open', 'package', 'markdown', 'image', 'code',
      'config', 'archive', 'secret', 'git', 'generic',
    ]));
  });

  it('hosts attachment preview as a tab inside the pane, tree intact', () => {
    const html = renderToStaticMarkup(
      <FilePane emptyReason="unbound-local" attachment={skillAttachment}
        onCloseAttachment={() => undefined}
        onSaveSkill={async () => ({ name: 'demo' })} t={t} />,
    );
    // One pane: tab strip + tree empty state + attachment panel.
    expect(html).toContain('data-file-pane');
    expect(html).toContain('data-file-tab="attachment"');
    expect(html).toContain('SKILL.md');
    expect(html).toContain('data-attachment-preview');
    expect(html).toContain('data-file-tree');
    expect(html).toContain('本地会话尚未绑定文件夹');
  });

  it('localizes the skill save action, disabled with reason without a chain', () => {
    const withSave = renderToStaticMarkup(
      <SkillPreviewPanel attachment={skillAttachment} embedded
        onClose={() => undefined} onSaveSkill={async () => ({ name: 'demo' })} t={t} />,
    );
    expect(withSave).toContain('保存技能');
    expect(withSave).toContain('data-save-skill');
    expect(withSave).not.toContain('Save skill');
    expect(withSave).toContain('复制');
    expect(withSave).toContain('描述');

    const withoutSave = renderToStaticMarkup(
      <SkillPreviewPanel attachment={skillAttachment} embedded
        onClose={() => undefined} t={t} />,
    );
    expect(withoutSave).toContain('data-save-skill');
    expect(withoutSave).toContain('data-save-skill-reason');
    expect(withoutSave).toContain('保存技能需要已登录的会话');
  });

  it('disables save-skill with the reason for plain markdown', () => {
    const html = renderToStaticMarkup(
      <SkillPreviewPanel
        attachment={{
          name: 'notes.md', contentType: 'text/markdown',
          url: `data:text/markdown;base64,${Buffer.from('# notes').toString('base64')}`,
        }}
        embedded onClose={() => undefined}
        onSaveSkill={async () => ({ name: 'demo' })} t={t} />,
    );
    expect(html).toContain('data-save-skill');
    expect(html).toContain('data-save-skill-reason');
    expect(html).toContain('只有 frontmatter 含 name 与 description');
  });

  it('defaults the tree to the left with a search box above it', () => {
    const loader = {
      list: async (path: string) => ({ path, entries: [], truncated: false }),
      search: async ({ query }: { query: string }) => ({
        query, entries: [], matchCount: 0,
        truncated: false, unreadableDirs: 0,
      }),
      read: async () => {
        throw new Error('not read in static render');
      },
    };
    const html = renderToStaticMarkup(
      <FilePane loader={loader} t={t} />,
    );
    expect(html).toContain('data-tree-position="left"');
    expect(html).toContain('data-file-tree-search');
    expect(html).toContain('搜索文件名');
    // Search box sits above the tree scroll area in the column.
    expect(html.indexOf('data-file-tree-search'))
      .toBeLessThan(html.search(/data-file-tree(?=[\s=>])/));
    const enHtml = renderToStaticMarkup(
      <FilePane loader={loader} t={makeT(en)} />,
    );
    expect(enHtml).toContain('Search file names');
    expect(enHtml).toContain('data-tree-position="left"');
  });

  it('has no top tree position in either locale', () => {
    expect(zh.chat.files).not.toHaveProperty('menu_tree_top');
    expect(en.chat.files).not.toHaveProperty('menu_tree_top');
    expect(zh.chat.files.menu_tree_left).toBe('左侧');
    expect(zh.chat.files.menu_tree_right).toBe('右侧');
    expect(en.chat.files.menu_tree_left).toBe('Left');
    expect(en.chat.files.menu_tree_right).toBe('Right');
    expect(zh.chat.files.tree_filter_none).toContain('清空搜索');
  });

  it('keeps zh and en files keys in parity', () => {
    const zhKeys = Object.keys(zh.chat.files).sort();
    const enKeys = Object.keys(en.chat.files).sort();
    expect(zhKeys).toEqual(enKeys);
    // No English menu labels left in the Chinese locale.
    for (const value of Object.values(zh.chat.files)) {
      expect(value).not.toMatch(/^(Go to|Show|File tree|Collapse|Word wrap|Auto save|No file)/);
    }
  });
});

describe('Files absorb batch', () => {
  const loader = {
    list: async (path: string) => ({ path, entries: [], truncated: false }),
    search: async ({ query }: { query: string }) => ({
      query, entries: [], matchCount: 0,
      truncated: false, unreadableDirs: 0,
    }),
    read: async () => {
      throw new Error('not read in static render');
    },
  };

  it('embedded tabs drop the inner strip (one tab layer)', () => {
    const html = renderToStaticMarkup(
      <FilePane loader={loader} embeddedTabs
        workspacePath="/Users/w/ocean" t={t} />,
    );
    // No inner tab strip and no "未打开文件" strip label; the tree
    // top carries search, refresh and the … menu instead.
    expect(html).not.toContain('role="tablist"');
    expect(html).toContain('data-file-tree-refresh');
    expect(html).toContain('刷新文件树');
    expect(html).toContain('aria-label="文件菜单"');
  });

  it('standalone keeps its strip with the no-open-file label', () => {
    const html = renderToStaticMarkup(
      <FilePane loader={loader} t={t} />,
    );
    expect(html).toContain('role="tablist"');
    expect(html).toContain('未打开文件');
    expect(html).toContain('data-file-tree-refresh');
  });

  it('absorb batch copy exists in both locales', () => {
    for (const locale of [zh, en]) {
      const files = (locale as any).chat.files;
      for (const key of [
        'show_changes', 'open_external', 'reveal_in_folder',
        'copy_path', 'copy_relative_path', 'changes_none',
        'reference_to_chat', 'refresh', 'breadcrumb_label',
      ]) {
        expect(files[key], key).toBeTruthy();
      }
      expect((locale as any).chat.workspace_tabs.fullscreen_enter)
        .toBeTruthy();
      expect((locale as any).chat.workspace_tabs.fullscreen_exit)
        .toBeTruthy();
    }
    expect(zh.chat.files.show_changes).toBe('显示更改');
    expect(zh.chat.files.open_external).toContain('外部编辑器');
    expect(zh.chat.files.changes_none).toContain('Working tree');
  });
});

describe('Files auto-save preference', () => {
  const memoryStorage = () => {
    const values = new Map<string, string>();
    return {
      values,
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, value); },
    };
  };

  it('defaults on when nothing was ever stored', () => {
    expect(loadFileAutoSavePreference(memoryStorage())).toBe(true);
    expect(loadFileAutoSavePreference(undefined)).toBe(true);
  });

  it('persists unchecking and rechecking across remounts', () => {
    const storage = memoryStorage();
    persistFileAutoSavePreference(storage, false);
    expect(storage.values.get(FILE_AUTO_SAVE_STORAGE_KEY)).toBe('0');
    // A fresh mount (tab reopened, new session, app restart)
    // reads the stored choice instead of the default.
    expect(loadFileAutoSavePreference(storage)).toBe(false);
    persistFileAutoSavePreference(storage, true);
    expect(storage.values.get(FILE_AUTO_SAVE_STORAGE_KEY)).toBe('1');
    expect(loadFileAutoSavePreference(storage)).toBe(true);
  });

  it('sync prefers the toggle value over stale storage', () => {
    // Persist failed: storage still says on, the toggle said off.
    // The sync must keep off instead of rolling the toggle back.
    const storage = memoryStorage();
    persistFileAutoSavePreference(storage, true);
    expect(resolveFileAutoSaveSync(false, storage)).toBe(false);
    expect(resolveFileAutoSaveSync(true, storage)).toBe(true);
    expect(resolveFileAutoSaveSync(undefined, storage)).toBe(true);
  });

  it('falls back to the default when storage throws', () => {
    const broken = {
      getItem: () => { throw new Error('denied'); },
      setItem: () => { throw new Error('denied'); },
    };
    expect(loadFileAutoSavePreference(broken)).toBe(true);
    expect(() => persistFileAutoSavePreference(broken, false))
      .not.toThrow();
  });
});

describe('Files search ignore preference', () => {
  it('defaults on, only an explicit stored 0 turns it off', () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
    };
    expect(loadFileSearchIgnorePreference(storage)).toBe(true);
    expect(loadFileSearchIgnorePreference(undefined)).toBe(true);
    values.set(FILE_SEARCH_IGNORE_STORAGE_KEY, '0');
    expect(loadFileSearchIgnorePreference(storage)).toBe(false);
    values.set(FILE_SEARCH_IGNORE_STORAGE_KEY, '1');
    expect(loadFileSearchIgnorePreference(storage)).toBe(true);
  });

  it('search ignore copy exists in both locales', () => {
    expect(zh.chat.files.menu_search_respect_ignore)
      .toContain('.gitignore');
    expect(en.chat.files.menu_search_respect_ignore)
      .toContain('.gitignore');
    expect(zh.chat.files.tree_filter_truncated).toContain('只显示前');
    expect(en.chat.files.tree_filter_failed).toContain('Search failed');
  });
});
