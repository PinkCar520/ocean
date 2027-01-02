import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  ExploreExtensions, buildExploreSections, buildFeaturedSlides,
  customServerPayload,
  displayForms, emptyCustomServerForm, facetValuesOf, type ExtensionItem,
} from './SkillLibrary';
import en from '../locales/en.json';
import zh from '../locales/zh.json';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallback?: string) => fallback ?? key,
    i18n: { language: 'en' },
  }),
}));

function item(partial: Partial<ExtensionItem> & { key: string }): ExtensionItem {
  const { key, ...rest } = partial;
  return {
    entity: {
      key,
      name: { 'zh-CN': key, en: key },
      summary: { 'zh-CN': key, en: key },
      publisher: 'Ocean',
      verified: false,
      version: '1.0.0',
      keywords: [],
      purpose: { 'zh-CN': key, en: key },
      permissions: {
        dataScopes: [], read: [], write: [], actions: [], networkDomains: [],
      },
      forms: {},
    },
    forms: [],
    state: 'pending_authorization',
    ...rest,
  } as ExtensionItem;
}

describe('ExploreExtensions surface', () => {
  it('renders search, facet tabs and the add menu, with no MCP tab', () => {
    const client: any = {
      get: async () => ({ data: [], canWrite: true }),
      post: async () => ({}),
      put: async () => ({}),
      delete: async () => ({}),
    };
    const html = renderToStaticMarkup(
      <ExploreExtensions resourceClient={client} />,
    );
    expect(html).toContain('Explore');
    expect(html).toContain('Search extensions');
    expect(html).toContain('Connectors');
    expect(html).toContain('Skills');
    expect(html).toContain('Add');
    expect(html).toContain('data-testid="explore-filter-button"');
    expect(html).toContain('Filter');
    expect(html).not.toContain('Custom servers');
    expect(html).not.toContain('Catalog');
  });

  it('keeps the header outside the scroll region at constant size', () => {
    const client: any = {
      get: async () => ({ data: [], canWrite: true }),
      post: async () => ({}),
      put: async () => ({}),
      delete: async () => ({}),
    };
    const html = renderToStaticMarkup(
      <ExploreExtensions resourceClient={client} />,
    );
    const headerAt = html.indexOf('data-testid="explore-header"');
    const scrollAt = html.indexOf('data-testid="explore-scroll"');
    expect(headerAt).toBeGreaterThanOrEqual(0);
    expect(scrollAt).toBeGreaterThan(headerAt);
    // Title and toolbar live in the fixed header, not the scroller,
    // so scrolling cannot move or resize them.
    const header = html.slice(headerAt, scrollAt);
    expect(header).toContain('Explore');
    expect(header).toContain('Search extensions');
    expect(header).toContain('text-2xl');
    expect(header).toContain('border-b');
    expect(html).not.toContain('sticky');
    expect(html).not.toContain('transition-all');
  });

  it('renders category sections, nav chips and entry icons', () => {
    const entry = item({
      key: 'official.stripe', origin: 'preset',
      forms: ['protocol', 'connection'],
    });
    entry.entity.name = { 'zh-CN': 'Stripe', en: 'Stripe' };
    entry.entity.icon = 'https://example.com/stripe.png';
    entry.entity.verified = true;
    entry.entity.catalogTier = 'official';
    entry.entity.facets = { department: ['finance'], life: ['money'] };
    const client: any = {
      get: async () => ({ data: [], canWrite: true }),
      post: async () => ({}), put: async () => ({}),
      delete: async () => ({}),
    };
    const html = renderToStaticMarkup(
      <ExploreExtensions resourceClient={client} initialItems={[entry]} />,
    );
    // Labelled filter button and category shortcut nav are visible.
    expect(html).toContain('data-testid="explore-filter-button"');
    expect(html).toContain('data-testid="explore-category-nav"');
    expect(html).toContain('finance');
    // Category section header carries axis label and count.
    expect(html).toContain('department');
    // Real icon image, not only the initial tile.
    expect(html).toContain('src="https://example.com/stripe.png"');
    expect(html).not.toContain('Catalog · Community');
    expect(html).not.toContain('Other sources');
  });

  it('builds featured slides from verified catalog entries only', () => {
    const mk = (key: string, dept: string, verified = true) => {
      const entry = item({ key, origin: 'preset', forms: ['connection'] });
      entry.entity.verified = verified;
      entry.entity.catalogTier = 'official';
      entry.entity.icon = `https://example.com/${key}.png`;
      entry.entity.facets = { department: [dept] };
      return entry;
    };
    const slides = buildFeaturedSlides([
      mk('a', 'finance'), mk('b', 'finance'), mk('c', 'engineering'),
      mk('d', 'finance', false),
    ]);
    expect(slides[0]).toMatchObject({ axis: 'department', value: 'finance', count: 3 });
    expect(slides.flatMap((slide) => slide.entries.map((e) => e.entity.key)))
      .not.toContain('d');
    const client: any = {
      get: async () => ({ data: [], canWrite: true }),
      post: async () => ({}), put: async () => ({}),
      delete: async () => ({}),
    };
    const html = renderToStaticMarkup(
      <ExploreExtensions
        resourceClient={client}
        initialItems={[mk('a', 'finance'), mk('b', 'finance')]}
      />,
    );
    expect(html).toContain('data-testid="explore-featured"');
    expect(html).toContain('Featured');
  });

  it('keeps explore copy complete in both languages', () => {
    for (const locale of [en, zh]) {
      expect(locale.explore.title).toBeTruthy();
      expect(locale.explore.add).toBeTruthy();
      expect(locale.explore.add_custom_server).toBeTruthy();
      expect(locale.explore.sections.yours).toBeTruthy();
      expect(locale.explore.sections.popular).toBeTruthy();
      expect(locale.explore.sections.latest).toBeTruthy();
      expect(locale.explore.sections.certified).toBeTruthy();
      expect(locale.explore.sections.community).toBeTruthy();
      expect(locale.explore.filter).toBeTruthy();
      expect(locale.explore.subtitle).toBeTruthy();
      expect(locale.explore.combo.connection).toBeTruthy();
      expect(locale.explore.combo.instruction).toBeTruthy();
      expect(locale.explore.custom.delete_title).toBeTruthy();
      expect(locale.explore.custom.errors.url_credentials).toBeTruthy();
      expect(locale.explore.reasons.disabled).toBeTruthy();
      expect(locale.explore.states.authorized).toBeTruthy();
      expect(locale.explore.detail.permissions).toBeTruthy();
    }
    expect(Object.keys(zh.explore)).toEqual(Object.keys(en.explore));
  });

  it('opens an entry as a full detail page with examples and setup', () => {
    const entry = item({
      key: 'official.github', origin: 'preset',
      forms: ['protocol', 'connection', 'distribution'],
      state: 'needs_attention', stateReason: 'client_review',
    });
    entry.entity.name = { 'zh-CN': 'GitHub', en: 'GitHub' };
    entry.entity.description = {
      'zh-CN': '长描述', en: 'Long description text',
    };
    entry.entity.examples = [{
      'zh-CN': '示例问题', en: 'Example prompt here',
    }];
    entry.entity.setup = {
      restriction: 'client_review',
      steps: [{ 'zh-CN': '第一步', en: 'First setup step' }],
    };
    entry.entity.category = 'code';
    entry.entity.homepage = 'https://github.com';
    entry.entity.permissions.read = ['repositories'];
    entry.entity.permissions.write = ['issues'];
    entry.entity.forms = {
      protocol: { transport: 'streamable-http', endpoint: 'https://example.com/mcp', endpoints: [] },
      connection: { authMethods: ['oauth-discovery'] },
      distribution: { source: 'preset', components: ['protocol', 'connection'] },
    };
    const client: any = {
      get: async () => ({ data: [], canWrite: true }),
      post: async () => ({}), put: async () => ({}),
      delete: async () => ({}),
    };
    const html = renderToStaticMarkup(
      <ExploreExtensions
        resourceClient={client}
        initialItems={[entry]}
        initialSelectedKey="official.github"
      />,
    );
    expect(html).toContain('Example prompt here');
    expect(html).toContain('Long description text');
    expect(html).toContain('First setup step');
    expect(html).toContain('Included');
    expect(html).toContain('Information');
    expect(html).toContain('code');
    expect(html).toContain('Connect');
    // Detail replaces the catalog, it is not a dialog over it.
    expect(html).not.toContain('Search extensions');
    // Breadcrumb and header live in the fixed header outside the
    // scroll region, above the desktop titlebar drag strip
    // (z-200) and opted out of window dragging, so the back
    // click cannot be swallowed by the drag region.
    const headerAt = html.indexOf('data-testid="explore-detail-header"');
    const scrollAt = html.indexOf('data-testid="explore-detail-scroll"');
    expect(headerAt).toBeGreaterThanOrEqual(0);
    expect(scrollAt).toBeGreaterThan(headerAt);
    const header = html.slice(headerAt, scrollAt);
    expect(header).toContain('GitHub');
    expect(header).toContain('Connect');
    expect(header).toContain('titlebar-no-drag');
    expect(header).toContain('z-[210]');
    expect(html.slice(scrollAt)).toContain('Example prompt here');
    // Same content width and side padding as the catalog page,
    // so switching pages does not shift the content edges.
    expect(html).toContain('max-w-[1100px]');
    expect(html).not.toContain('max-w-[880px]');
  });
});

describe('facet axes', () => {
  it('derives type values and reads stored axes', () => {
    const entry = item({ key: 'a', forms: ['interface'] });
    entry.entity.verified = true;
    entry.entity.updatedAt = '2027-01-01T00:00:00.000Z';
    entry.entity.catalogTier = 'official';
    entry.entity.facets = {
      department: ['engineering'], industry: ['legal'],
      type: ['desktop_extension', 'latest'],
    };
    expect(facetValuesOf(entry, 'department')).toEqual(['engineering']);
    expect(facetValuesOf(entry, 'type'))
      .toEqual(['certified', 'desktop', 'latest', 'interface']);
  });
});

describe('buildExploreSections', () => {
  const preset = item({
    key: 'official.github', origin: 'preset',
    forms: ['protocol', 'connection', 'distribution'],
    addedAt: '2027-01-02T00:00:00.000Z',
  });
  const authorizedPreset = item({
    key: 'official.notion', origin: 'preset', state: 'authorized',
    forms: ['protocol', 'connection'],
    addedAt: '2027-01-02T00:00:00.000Z',
  });
  const custom = item({
    key: 'mcp.1', origin: 'custom-server', forms: ['protocol'],
    state: 'unlockable', addedAt: '2027-01-01T00:00:00.000Z',
    customServer: {
      id: '1', transport: 'stdio', status: 'unknown', enabled: true, owned: true,
    },
  });
  const publicSkill = item({
    key: 'skill.a', origin: 'skill', forms: ['instruction'],
    state: 'unlockable', addedAt: '2027-01-03T00:00:00.000Z',
    skill: { source: 'git', owned: false, featured: false },
  });
  const keysOf = (sections: ReturnType<typeof buildExploreSections>) =>
    sections.flatMap((s) => s.entries.map((e) => (
      e.kind === 'item' ? e.item.entity.key : `local:${e.skill.name}`
    )));

  it('sections by category, not by source', () => {
    const categorized = item({
      key: 'official.stripe', origin: 'preset',
      forms: ['protocol', 'connection'],
      addedAt: '2027-01-02T00:00:00.000Z',
    });
    categorized.entity.verified = true;
    categorized.entity.catalogTier = 'official';
    categorized.entity.facets = {
      department: ['finance'], industry: ['financial-services'],
      life: ['money'], object: ['finances'],
    };
    const sections = buildExploreSections(
      [preset, authorizedPreset, custom, publicSkill, categorized], 'all',
      [{ name: 'Local One', description: 'd', source: 'user' }],
    );
    const ids = sections.map((section) => section.id);
    expect(ids.slice(0, 2)).toEqual(['yours', 'popular']);
    expect(ids).toContain('cat:department:finance');
    expect(ids).toContain('cat:industry:financial-services');
    expect(ids).toContain('cat:life:money');
    expect(ids).toContain('cat:object:finances');
    expect(ids).toContain('certified');
    expect(ids[ids.length - 1]).toBe('more');
    expect(ids).not.toContain('catalog');
    expect(ids).not.toContain('other_sources');
    expect(keysOf([sections[0]])).toContain('mcp.1');
    expect(keysOf([sections[0]])).toContain('local:Local One');
    // Uncovered entries surface under latest, never disappear.
    expect(keysOf(sections)).toContain('skill.a');
    const finance = sections.find(
      (section) => section.id === 'cat:department:finance',
    );
    expect(finance?.axis).toBe('department');
    expect(finance?.value).toBe('finance');
    expect(keysOf([finance!])).toEqual(['official.stripe']);
  });

  it('community entries close as a type section, not a source shelf', () => {
    const community = item({
      key: 'catalog.io.github.example-server', origin: 'catalog',
      forms: ['protocol', 'connection', 'distribution'],
      addedAt: '2027-01-02T00:00:00.000Z',
    });
    community.entity.catalogTier = 'community';
    const sections = buildExploreSections(
      [preset, community], 'connectors', [],
    );
    expect(sections.map((section) => section.id))
      .toEqual(['popular', 'community']);
    expect(sections[1].axis).toBe('type');
    expect(sections[1].value).toBe('community');
    expect(keysOf([sections[1]]))
      .toEqual(['catalog.io.github.example-server']);
  });

  it('connectors facet excludes pure skills and local skills', () => {
    const sections = buildExploreSections(
      [preset, publicSkill], 'connectors',
      [{ name: 'Local One', description: 'd', source: 'user' }],
    );
    expect(keysOf(sections)).toEqual(['official.github']);
  });

  it('skills facet uses the same category sections', () => {
    const mine = item({
      key: 'skill.mine', origin: 'skill', forms: ['instruction'],
      skill: { source: 'local', owned: true, featured: false },
    });
    const categorized = item({
      key: 'skill.legal', origin: 'skill', forms: ['instruction'],
      skill: { source: 'git', owned: false, featured: true },
    });
    categorized.entity.facets = { department: ['legal'] };
    const sections = buildExploreSections(
      [mine, categorized, publicSkill], 'skills',
      [{ name: 'Mine Local', description: 'd', source: 'user' }],
    );
    const ids = sections.map((section) => section.id);
    expect(ids).toContain('cat:department:legal');
    expect(ids).not.toContain('other_sources');
    expect(ids).not.toContain('system');
    expect(keysOf([sections[0]])).toEqual(['skill.mine', 'local:Mine Local']);
    expect(keysOf(sections)).toContain('skill.a');
  });
});

describe('displayForms', () => {
  it('derives the combination label without repeating implied forms', () => {
    expect(displayForms(['protocol', 'connection', 'distribution']))
      .toEqual(['connection']);
    expect(displayForms(['connection', 'instruction']))
      .toEqual(['connection', 'instruction']);
    expect(displayForms(['protocol'])).toEqual(['protocol']);
    expect(displayForms(['instruction', 'distribution']))
      .toEqual(['instruction']);
    expect(displayForms(['distribution'])).toEqual(['distribution']);
  });
});

describe('customServerPayload', () => {
  it('accepts a stdio server and a remote server', () => {
    expect(customServerPayload({
      ...emptyCustomServerForm, name: 'Local', command: 'node',
      args: '["server.js"]', env: '{"A":"b"}',
    })).toEqual({
      payload: expect.objectContaining({
        name: 'Local', transport: 'stdio', command: 'node',
        args: ['server.js'], env: { A: 'b' },
      }),
    });
    expect(customServerPayload({
      ...emptyCustomServerForm, name: 'Remote', transport: 'http',
      url: 'https://mcp.example.com/mcp', headers: '{"X":"y"}',
    })).toEqual({
      payload: expect.objectContaining({
        transport: 'http', url: 'https://mcp.example.com/mcp',
        headers: { X: 'y' },
      }),
    });
  });

  it('rejects invalid input explicitly instead of coercing', () => {
    expect(customServerPayload({ ...emptyCustomServerForm }))
      .toEqual({ error: 'name_required' });
    expect(customServerPayload({
      ...emptyCustomServerForm, name: 'X', transport: 'http',
      url: 'https://user:pass@mcp.example.com/mcp',
    })).toEqual({ error: 'url_credentials' });
    expect(customServerPayload({
      ...emptyCustomServerForm, name: 'X', transport: 'http',
      url: 'https://mcp.example.com/mcp', headers: '[]',
    })).toEqual({ error: 'headers_object' });
    expect(customServerPayload({
      ...emptyCustomServerForm, name: 'X', command: 'node', args: '{}',
    })).toEqual({ error: 'args_array' });
    expect(customServerPayload({
      ...emptyCustomServerForm, name: 'X',
    })).toEqual({ error: 'command_required' });
  });
});
