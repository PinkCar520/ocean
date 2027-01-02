import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { Projects } from './Projects';
import { KnowledgeBase } from './KnowledgeBase';
import en from '../locales/en.json';
import zh from '../locales/zh.json';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallback?: string) => fallback ?? key,
    i18n: { language: 'en' },
  }),
}));

vi.mock('../contexts/WorkspaceContext', () => ({
  useWorkspace: () => ({ setActiveProjectId: vi.fn() }),
}));

const project = {
  id: 'p1', name: 'Launch', description: 'Ship it',
  instructions: 'Lead with conclusions.', pinned: true,
  updatedAt: '2027-01-02T00:00:00.000Z',
  createdAt: '2027-01-01T00:00:00.000Z',
};

describe('Projects surface', () => {
  it('single new-project entry, no cloud/local split', () => {
    const html = renderToStaticMarkup(
      <Projects initialProjects={[project]} />,
    );
    expect(html).toContain('projects.new_button');
    expect(html).toContain('Launch');
    expect(html).not.toContain('New Cloud Project');
    expect(html).not.toContain('Import Local');
  });

  it('project page shows composer, instructions, memory and context', () => {
    const html = renderToStaticMarkup(
      <KnowledgeBase projectId="p1" onBack={() => {}}
        initialProject={project} initialDocuments={[]}
        onOpenMemory={() => {}} />,
    );
    expect(html).toContain('projects.page.composer_placeholder');
    expect(html).toContain('Lead with conclusions.');
    expect(html).toContain('projects.page.memory_view');
    expect(html).toContain('projects.page.context_empty');
    expect(html).toContain('projects.page.recent');
  });

  it('project locales are complete in both languages', () => {
    const keys = (value: any, prefix = ''): string[] =>
      Object.entries(value).flatMap(([k, v]) =>
        v && typeof v === 'object'
          ? keys(v, `${prefix}${k}.`)
          : [`${prefix}${k}`]);
    expect(keys((zh as any).projects).sort())
      .toEqual(keys((en as any).projects).sort());
  });
});
