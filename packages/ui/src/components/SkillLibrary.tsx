import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle, ArrowLeft, ArrowRight, BadgeCheck, Check, ChevronDown,
  ChevronLeft, ChevronRight, Loader2, MoreHorizontal, Pause, Play, Plus,
  Search,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { cn } from '../lib/utils';
import { api } from '../lib/api-client';
import { useInstalledSkills } from '../lib/useInstalledSkills';
import { queuePendingPrompt } from '../lib/notification-reliability';
import { Input } from './ui/input';
import { Skeleton } from './ui/skeleton';
import { SegmentedControl } from './ui/segmented-control';
import { EmptyState } from './ui/empty-state';
import { Switch } from './ui/switch';
import { Textarea } from './ui/textarea';
import { AsyncConfirmDialog } from './ui/async-confirm-dialog';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem,
  DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent,
  DropdownMenuSubTrigger, DropdownMenuTrigger,
} from './ui/dropdown-menu';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription,
  DialogFooter,
} from './ui/dialog';
import {
  Select, SelectTrigger, SelectValue, SelectContent, SelectItem,
} from './ui/select';

type ExtensionState =
  | 'authorized' | 'unlockable' | 'pending_authorization' | 'needs_attention';
type Facet = 'all' | 'connectors' | 'skills';
type StateFilter = 'all' | ExtensionState;

interface Localized { 'zh-CN': string; en: string }

export interface ExtensionItem {
  entity: {
    key: string;
    name: Localized;
    summary: Localized;
    publisher: string;
    icon?: string;
    verified: boolean;
    catalogTier?: 'official' | 'community';
    health?: string;
    lastCheckedAt?: string;
    version: string;
    category?: string;
    facets?: Record<string, string[]>;
    updatedAt?: string;
    keywords: string[];
    purpose: Localized;
    description?: Localized;
    examples?: Localized[];
    setup?: {
      restriction?: string;
      steps: Localized[];
      note?: Localized;
    };
    homepage?: string;
    license?: string;
    limitations?: Localized;
    permissions: {
      dataScopes: string[]; read: string[]; write: string[];
      actions: string[]; networkDomains: string[];
    };
    forms: Record<string, any>;
  };
  forms: string[];
  state: ExtensionState;
  stateReason?: string;
  origin?: 'preset' | 'catalog' | 'skill' | 'custom-server';
  addedAt?: string;
  skill?: { source: string; owned: boolean; featured: boolean };
  customServer?: {
    id: string; transport: string; status: string;
    enabled: boolean; lastCheck?: string; owned?: boolean;
  };
  sourceId?: string;
  grant?: {
    accountLabel?: string; accessTier: string; status: string;
    authMethod: string; tokenHint?: string; expiresAt?: string;
  };
  install?: { enabled: boolean; health: string; syncState: string };
}

export interface LocalSkillEntry {
  name: string;
  description: string;
  source?: string;
}

export type ExploreEntry =
  | { kind: 'item'; item: ExtensionItem }
  | { kind: 'local'; skill: LocalSkillEntry };

export interface ExploreSection {
  id: string;
  entries: ExploreEntry[];
  /** Category sections carry their axis/value so the header can
   * label them and "show all" can apply that exact filter. */
  axis?: string;
  value?: string;
}

/** Entry icon with initial-tile fallback: a broken or missing
 * image never breaks the row layout. */
export function EntryIcon({ name, icon, className }: {
  name: string; icon?: string; className?: string;
}) {
  const [failedFor, setFailedFor] = useState<string | null>(null);
  const failed = failedFor === icon;
  return (
    <div className={cn(
      'flex shrink-0 items-center justify-center overflow-hidden bg-muted font-medium uppercase text-muted-foreground',
      className,
    )}>
      {icon && !failed ? (
        <img
          src={icon}
          alt=""
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setFailedFor(icon ?? null)}
          className="size-full object-cover"
        />
      ) : name.charAt(0)}
    </div>
  );
}

function isYours(item: ExtensionItem): boolean {
  // Restricted presets are not "yours" until the user actually
  // connected/installed them; needs_attention alone is a catalog state.
  return (item.origin === 'custom-server' && item.customServer?.owned === true)
    || item.state === 'authorized'
    || item.grant?.status === 'active'
    || (item.install !== undefined && item.origin === 'skill')
    || item.skill?.owned === true;
}

/**
 * Catalog sections, organized by category, never by source.
 * Yours, popular and latest lead; then one section per category
 * value across the department, industry, life and object axes
 * (largest first, capped per axis; the rest stay reachable from
 * the filter menu); certified and community close as type
 * sections so entries without category data remain reachable.
 * An entry may appear in several category sections (multi-value
 * membership); search results dedupe it back to one row.
 */
const CATEGORY_SECTION_AXES = [
  'department', 'industry', 'life', 'object',
] as const;

export function buildExploreSections(
  items: ExtensionItem[],
  facet: Facet,
  localSkills: LocalSkillEntry[] = [],
): ExploreSection[] {
  const wrap = (list: ExtensionItem[]): ExploreEntry[] =>
    list.map((item) => ({ kind: 'item' as const, item }));
  const nonEmpty = (sections: ExploreSection[]) =>
    sections.filter((section) => section.entries.length > 0);

  const scoped = facet === 'skills'
    ? items.filter((item) => item.forms.includes('instruction'))
    : facet === 'connectors'
      ? items.filter(
        (item) => item.forms.includes('connection')
          || item.forms.includes('protocol'),
      )
      : items;
  const yours = scoped.filter(isYours);
  const rest = scoped.filter((item) => !yours.includes(item));
  const popular = rest.filter((item) => item.origin === 'preset');
  const latest = scoped
    .filter((item) => facetValuesOf(item, 'type').includes('latest'))
    .sort((a, b) => (b.addedAt ?? '').localeCompare(a.addedAt ?? ''));
  const localEntries: ExploreEntry[] = facet === 'connectors'
    ? []
    : localSkills.map((skill) => ({ kind: 'local' as const, skill }));

  const sections: ExploreSection[] = [
    { id: 'yours', entries: [...wrap(yours), ...localEntries] },
    { id: 'popular', entries: wrap(popular) },
    {
      id: 'latest', axis: 'type', value: 'latest',
      entries: wrap(latest),
    },
  ];
  for (const axis of CATEGORY_SECTION_AXES) {
    const byValue = new Map<string, ExtensionItem[]>();
    for (const item of scoped) {
      for (const value of new Set(facetValuesOf(item, axis as FacetAxis))) {
        const list = byValue.get(value) ?? [];
        list.push(item);
        byValue.set(value, list);
      }
    }
    const ranked = [...byValue.entries()]
      .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
    for (const [value, list] of ranked) {
      sections.push({
        id: `cat:${axis}:${value}`, axis, value, entries: wrap(list),
      });
    }
  }
  const certified = scoped.filter(
    (item) => facetValuesOf(item, 'type').includes('certified'),
  );
  const community = scoped.filter(
    (item) => facetValuesOf(item, 'type').includes('community'),
  );
  sections.push(
    { id: 'certified', axis: 'type', value: 'certified', entries: wrap(certified) },
    { id: 'community', axis: 'type', value: 'community', entries: wrap(community) },
  );
  // Coverage guard: an entry with no category, type or preset
  // home still surfaces under "more" instead of disappearing.
  const covered = new Set(
    sections.flatMap((section) => section.entries)
      .filter((entry) => entry.kind === 'item')
      .map((entry) => (entry as { item: ExtensionItem }).item),
  );
  const uncovered = rest.filter((item) => !covered.has(item))
    .sort((a, b) => (b.addedAt ?? '').localeCompare(a.addedAt ?? ''));
  if (uncovered.length > 0) {
    sections.push({ id: 'more', entries: wrap(uncovered) });
  }
  return nonEmpty(sections);
}

/**
 * Form-combination label derived from the entity's form fields.
 * A connection implies its protocol, and distribution is packaging,
 * so neither is repeated next to a more specific form.
 */
export function displayForms(forms: string[]): string[] {
  const shown: string[] = [];
  if (forms.includes('connection')) shown.push('connection');
  if (forms.includes('instruction')) shown.push('instruction');
  if (forms.includes('interface')) shown.push('interface');
  if (forms.includes('protocol') && !forms.includes('connection')) {
    shown.push('protocol');
  }
  if (shown.length === 0 && forms.includes('distribution')) {
    shown.push('distribution');
  }
  return shown;
}

export const FACET_AXES = [
  'object', 'department', 'industry', 'life', 'subject', 'type',
] as const;
export type FacetAxis = typeof FACET_AXES[number];

/** Type-axis values are derived, never stored as catalog data. */
export function typeFacetValues(item: ExtensionItem): string[] {
  const values: string[] = [];
  if (item.entity.verified && item.entity.catalogTier === 'official') {
    values.push('certified');
  }
  if (item.entity.catalogTier === 'community') values.push('community');
  if ((item.entity.facets?.type ?? []).includes('desktop_extension')) {
    values.push('desktop');
  }
  if ((item.entity.facets?.type ?? []).includes('latest')) {
    values.push('latest');
  }
  if (item.forms.includes('interface')) values.push('interface');
  return values;
}

export function facetValuesOf(
  item: ExtensionItem, axis: FacetAxis,
): string[] {
  if (axis === 'type') return typeFacetValues(item);
  return item.entity.facets?.[axis] ?? [];
}

export interface CustomServerForm {
  name: string;
  description: string;
  category: string;
  transport: string;
  command: string;
  args: string;
  env: string;
  url: string;
  headers: string;
  enabled: boolean;
}

export const emptyCustomServerForm: CustomServerForm = {
  name: '', description: '', category: 'pm', transport: 'stdio',
  command: '', args: '[]', env: '{}', url: '', headers: '{}',
  enabled: true,
};

/** Explicit validation; nothing is silently coerced to empty. */
export function customServerPayload(
  form: CustomServerForm,
): { payload: Record<string, unknown> } | { error: string } {
  const remote = form.transport === 'sse' || form.transport === 'http';
  const parseJson = (value: string, fallback: string) => {
    try {
      return { value: JSON.parse(value || fallback) };
    } catch {
      return { value: undefined };
    }
  };
  if (!form.name.trim()) return { error: 'name_required' };
  if (remote) {
    const url = form.url.trim();
    if (!url) return { error: 'url_required' };
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return { error: 'url_invalid' };
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { error: 'url_protocol' };
    }
    if (parsed.username || parsed.password) {
      return { error: 'url_credentials' };
    }
    const headers = parseJson(form.headers, '{}');
    if (headers.value === undefined) return { error: 'headers_json' };
    if (!headers.value || typeof headers.value !== 'object'
      || Array.isArray(headers.value)) {
      return { error: 'headers_object' };
    }
    return {
      payload: {
        name: form.name.trim(), description: form.description,
        category: form.category, transport: form.transport,
        url, headers: headers.value, enabled: form.enabled,
      },
    };
  }
  if (!form.command.trim()) return { error: 'command_required' };
  const args = parseJson(form.args, '[]');
  if (args.value === undefined) return { error: 'args_json' };
  if (!Array.isArray(args.value)) return { error: 'args_array' };
  const env = parseJson(form.env, '{}');
  if (env.value === undefined) return { error: 'env_json' };
  if (!env.value || typeof env.value !== 'object'
    || Array.isArray(env.value)) {
    return { error: 'env_object' };
  }
  return {
    payload: {
      name: form.name.trim(), description: form.description,
      category: form.category, transport: form.transport,
      command: form.command.trim(), args: args.value, env: env.value,
      enabled: form.enabled,
    },
  };
}

const STATE_STYLE: Record<ExtensionState, string> = {
  authorized: 'text-status-success',
  unlockable: 'text-muted-foreground',
  pending_authorization: 'text-muted-foreground',
  needs_attention: 'text-status-warning',
};

const SECTION_PAGE = 6;
/** Incremental render page: catalogs grow unbounded, never render all rows. */
const RENDER_PAGE = 60;
/** Template/generated/local entries never connect from detail. */
const TEMPLATE_RESTRICTIONS = [
  'generated_endpoint', 'tenant_endpoint', 'local_package', 'local_app',
];
const isTemplateEntry = (item: { entity: { setup?: { restriction?: string } } }) =>
  TEMPLATE_RESTRICTIONS.includes(item.entity.setup?.restriction ?? '');
const CATEGORIES = ['pm', 'cicd', 'vc', 'communication', 'data_science'];

interface ServerDetail {
  id: string;
  name: string;
  description: string | null;
  category: string | null;
  transport: string;
  command: string | null;
  args: unknown;
  env: unknown;
  url: string | null;
  headers: unknown;
  status: string;
  lastCheck: string | null;
  enabled: boolean;
}

interface OAuthStatus {
  registered: boolean;
  connected: boolean;
  expired: boolean;
  error?: string | null;
}

export interface FeaturedSlide {
  axis: FacetAxis;
  value: string;
  count: number;
  entries: ExtensionItem[];
}

/** Featured topics are derived from the live catalog: the largest
 * categories across department, industry and life, each illustrated
 * by its own verified entries. No invented entries or counts. */
export function buildFeaturedSlides(items: ExtensionItem[]): FeaturedSlide[] {
  const slides: FeaturedSlide[] = [];
  for (const axis of ['department', 'industry', 'life'] as const) {
    const byValue = new Map<string, ExtensionItem[]>();
    for (const item of items) {
      for (const value of new Set(facetValuesOf(item, axis))) {
        const list = byValue.get(value) ?? [];
        list.push(item);
        byValue.set(value, list);
      }
    }
    const ranked = [...byValue.entries()]
      .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
      .slice(0, 2);
    for (const [value, list] of ranked) {
      slides.push({
        axis, value, count: list.length,
        entries: list.filter((item) => item.entity.icon && item.entity.verified
          && item.entity.catalogTier === 'official').slice(0, 5),
      });
    }
  }
  return slides.filter((slide) => slide.entries.length > 0);
}

function FeaturedCarousel({ slides, lang, onOpen }: {
  slides: FeaturedSlide[];
  lang: 'zh-CN' | 'en';
  onOpen: (slide: FeaturedSlide) => void;
}) {
  const { t } = useTranslation();
  const [index, setIndex] = useState(0);
  const [manualPaused, setManualPaused] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const paused = manualPaused || hovered || focused;
  const cardRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const count = slides.length;
  const go = useCallback((next: number, focusCard = false) => {
    const target = ((next % count) + count) % count;
    setManualPaused(true);
    setIndex(target);
    if (focusCard) {
      requestAnimationFrame(() => cardRefs.current[target]?.focus());
    }
  }, [count]);

  useEffect(() => { if (index >= count) setIndex(0); }, [count, index]);
  useEffect(() => {
    if (paused || count < 2) return;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    const timer = window.setInterval(
      () => setIndex((prev) => (prev + 1) % count), 5000,
    );
    return () => window.clearInterval(timer);
  }, [paused, count]);

  if (count === 0) return null;
  return (
    <div
      data-testid="explore-featured"
      role="region"
      aria-roledescription="carousel"
      aria-label={t('explore.featured', 'Featured')}
      className="relative mt-4"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setFocused(false); }}
      onKeyDown={(e) => {
        if (e.key === 'ArrowLeft') { e.preventDefault(); go(index - 1, true); }
        if (e.key === 'ArrowRight') { e.preventDefault(); go(index + 1, true); }
      }}
    >
      <div className="overflow-hidden">
        <div
          className="flex gap-4 transition-transform duration-500 ease-out"
          style={{ transform: `translateX(calc(${-index} * (92% + 1rem)))` }}
        >
          {slides.map((slide, i) => (
            <button
              key={`${slide.axis}:${slide.value}`}
              ref={(el) => { cardRefs.current[i] = el; }}
              type="button"
              aria-hidden={i !== index}
              tabIndex={i === index ? 0 : -1}
              onClick={() => onOpen(slide)}
              className="flex w-[92%] shrink-0 flex-col items-center gap-3 rounded-3xl border border-border/40 bg-gradient-to-b from-muted/70 via-muted/30 to-background px-6 py-8 text-center hover:from-muted focus-visible:outline-2 focus-visible:outline-primary sm:px-10 sm:py-10"
            >
              <span className="text-xs font-medium uppercase tracking-widest text-muted-foreground">
                {t('explore.featured', 'Featured')}
                {' · '}
                {t(`explore.facet_axes.${slide.axis}`, slide.axis)}
              </span>
              <span className="max-w-full truncate text-3xl font-semibold tracking-tight">
                {t(`explore.facet_values.${slide.value}`,
                  slide.value.replace(/-/g, ' '))}
              </span>
              <span className="max-w-xl text-sm text-muted-foreground">
                {t('explore.featured_count', '{{count}} entries',
                  { count: slide.count })}
                {' · '}
                {slide.entries
                  .map((item) => item.entity.name[lang]).join(' · ')}
              </span>
              <span className="mt-2 flex items-end justify-center gap-3" aria-hidden="true">
                {slide.entries.map((item, iconIndex) => (
                  <EntryIcon
                    key={item.entity.key}
                    name={item.entity.name[lang]}
                    icon={item.entity.icon}
                    className={cn(
                      'rounded-2xl shadow-sm ring-1 ring-border/50',
                      iconIndex === Math.floor(slide.entries.length / 2)
                        ? 'size-16 text-2xl'
                        : iconIndex % 2 === 0
                          ? 'size-11 text-base' : 'size-14 text-xl',
                    )}
                  />
                ))}
              </span>
              <span className="mt-3 inline-flex items-center rounded-full bg-foreground px-5 py-2 text-sm font-medium text-background">
                {t('explore.featured_explore', 'Explore')}
              </span>
            </button>
          ))}
        </div>
      </div>
      {count > 1 && (
        <div className="relative mt-3 flex items-center justify-center">
          <div className="flex gap-1.5" role="tablist"
            aria-label={t('explore.featured', 'Featured')}>
            {slides.map((slide, i) => (
              <button
                key={`${slide.axis}:${slide.value}`}
                type="button"
                role="tab"
                aria-selected={i === index}
                aria-label={`${t(`explore.facet_values.${slide.value}`,
                  slide.value.replace(/-/g, ' '))} ${i + 1}/${count}`}
                onClick={() => go(i)}
                className={cn(
                  'h-2 rounded-full transition-[width] focus-visible:outline-2 focus-visible:outline-primary',
                  i === index ? 'w-6 bg-foreground' : 'w-2 bg-muted-foreground/40 hover:bg-muted-foreground',
                )}
              />
            ))}
          </div>
          <div className="flex gap-1">
            <button
              type="button"
              aria-label={manualPaused
                ? t('explore.featured_play', 'Resume carousel')
                : t('explore.featured_pause', 'Pause carousel')}
              aria-pressed={manualPaused}
              onClick={() => setManualPaused((prev) => !prev)}
              className="absolute right-12 rounded-full p-2 text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary"
            >
              {manualPaused ? <Play className="size-4" /> : <Pause className="size-4" />}
            </button>
            <button
              type="button"
              aria-label={t('explore.featured_prev', 'Previous featured')}
              onClick={() => go(index - 1)}
              className="absolute left-0 rounded-full border border-border/60 bg-background p-2 text-muted-foreground shadow-sm hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary"
            >
              <ChevronLeft className="size-4" />
            </button>
            <button
              type="button"
              aria-label={t('explore.featured_next', 'Next featured')}
              onClick={() => go(index + 1)}
              className="absolute right-0 rounded-full border border-border/60 bg-background p-2 text-muted-foreground shadow-sm hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary"
            >
              <ChevronRight className="size-4" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export function ExploreExtensions({
  resourceClient = api,
  token,
  onMainTabChange,
  onNewChat,
  localSkills,
  skillActions,
  initialItems,
  initialSelectedKey,
}: {
  resourceClient?: typeof api;
  token?: string | null;
  onMainTabChange?: (tab: string) => void;
  onNewChat?: () => void;
  initialSkills?: unknown;
  initialStats?: unknown;
  localSkills?: LocalSkillEntry[];
  skillActions?: {
    install: (id: string) => Promise<any>;
    uninstall: (id: string) => Promise<any>;
  };
  /** Test/deep-link seams: seed catalog and open a detail page. */
  initialItems?: ExtensionItem[];
  initialSelectedKey?: string;
}) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language?.startsWith('zh') ? 'zh-CN' : 'en';
  const [items, setItems] = useState<ExtensionItem[]>(initialItems ?? []);
  const [canSync, setCanSync] = useState(false);
  const [loading, setLoading] = useState(!initialItems);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [facet, setFacet] = useState<Facet>('all');
  const [stateFilter, setStateFilter] = useState<StateFilter>('all');
  const [facetFilters, setFacetFilters] = useState<Partial<Record<FacetAxis, string>>>({});
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [visibleCounts, setVisibleCounts] = useState<Record<string, number>>({});
  const [selectedKey, setSelectedKey] = useState<string | null>(
    initialSelectedKey ?? null,
  );
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [tokenValue, setTokenValue] = useState('');
  const [accessTier, setAccessTier] = useState<'read' | 'write' | 'action'>('read');
  const [serverForm, setServerForm] = useState<CustomServerForm | null>(null);
  const [editingServerId, setEditingServerId] = useState<string | null>(null);
  const [serverFormError, setServerFormError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ExtensionItem | null>(null);
  const [serverDetail, setServerDetail] = useState<ServerDetail | null>(null);
  const [oauthStatus, setOauthStatus] = useState<OAuthStatus | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [importSource, setImportSource] = useState('openclaw-hub');
  const [importValue, setImportValue] = useState('');
  const [importError, setImportError] = useState<string | null>(null);
  const { fetchInstalledSkills } = useInstalledSkills(resourceClient);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const data = await resourceClient.get<any>('/api/extensions');
      setItems(data.data ?? []);
      setCanSync(data.canSync === true);
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [resourceClient]);

  useEffect(() => { if (!initialItems) void reload(); }, [reload, token, initialItems]);
  useEffect(() => {
    const onFocus = () => { void reload(); };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [reload]);

  const selected = items.find((item) => item.entity.key === selectedKey);
  const selectedServerId = selected?.customServer?.id;
  const selectedTransport = selected?.customServer?.transport;

  // Custom-server detail (masked endpoint/headers, OAuth state) is
  // managed inside the entry detail; there is no second manager.
  useEffect(() => {
    setServerDetail(null);
    setOauthStatus(null);
    if (!selectedServerId) return;
    let active = true;
    void (async () => {
      try {
        const data = await resourceClient.get<any>(
          `/api/mcp-servers/${selectedServerId}`,
        );
        if (active) setServerDetail(data.data ?? null);
      } catch (err) {
        if (active) {
          setActionError(err instanceof Error ? err.message : String(err));
        }
      }
      if (selectedTransport === 'sse' || selectedTransport === 'http') {
        try {
          const status = await resourceClient.get<any>(
            `/api/mcp-oauth/${selectedServerId}/status`,
          );
          if (active) setOauthStatus(status.data ?? status);
        } catch {
          // Unknown OAuth state reads as unknown, never connected.
          if (active) setOauthStatus(null);
        }
      }
    })();
    return () => { active = false; };
  }, [resourceClient, selectedServerId, selectedTransport]);

  // Counts reflect the current tab, search, state and other axes,
  // so a labelled count matches what selecting it would show.
  const facetCounts = useMemo(() => {
    const counts = new Map<string, number>();
    const q = searchQuery.trim().toLowerCase();
    for (const axis of FACET_AXES) {
      for (const item of items) {
        if (facet === 'skills' && !item.forms.includes('instruction')) continue;
        if (facet === 'connectors' && !item.forms.includes('connection')
          && !item.forms.includes('protocol')) continue;
        if (stateFilter !== 'all' && item.state !== stateFilter) continue;
        if (q && ![
          item.entity.key, item.entity.name['zh-CN'], item.entity.name.en,
          item.entity.summary['zh-CN'], item.entity.summary.en,
          item.entity.publisher, ...item.entity.keywords,
          item.entity.category ?? '',
          t(`explore.categories.${item.entity.category}`, ''),
        ].join(' ').toLowerCase().includes(q)) continue;
        let ok = true;
        for (const [other, value] of Object.entries(facetFilters)) {
          if (other === axis) continue;
          if (!facetValuesOf(item, other as FacetAxis)
            .includes(value as string)) { ok = false; break; }
        }
        if (!ok) continue;
        for (const value of new Set(facetValuesOf(item, axis))) {
          const key = `${axis}:${value}`;
          counts.set(key, (counts.get(key) ?? 0) + 1);
        }
      }
    }
    return counts;
  }, [items, facet, searchQuery, stateFilter, facetFilters, t]);
  const searching = searchQuery.trim() !== '' || stateFilter !== 'all'
    || Object.keys(facetFilters).length > 0;
  const sections = useMemo(() => {
    if (!searching) {
      return buildExploreSections(items, facet, localSkills ?? []);
    }
    const q = searchQuery.trim().toLowerCase();
    const seen = new Set<string>();
    const matched = buildExploreSections(items, facet, localSkills ?? [])
      .flatMap((section) => section.entries)
      .filter((entry) => {
        const key = entry.kind === 'local'
          ? `local:${entry.skill.source ?? ''}:${entry.skill.name}`
          : entry.item.entity.key;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .filter((entry) => {
        if (entry.kind === 'local') {
          return Object.keys(facetFilters).length === 0
            && stateFilter === 'all'
            && (!q || `${entry.skill.name} ${entry.skill.description}`
              .toLowerCase().includes(q));
        }
        const { item } = entry;
        if (stateFilter !== 'all' && item.state !== stateFilter) return false;
        for (const [axis, value] of Object.entries(facetFilters)) {
          if (!facetValuesOf(item, axis as FacetAxis)
            .includes(value as string)) return false;
        }
        if (!q) return true;
        return [
          item.entity.key, item.entity.name['zh-CN'], item.entity.name.en,
          item.entity.summary['zh-CN'], item.entity.summary.en,
          item.entity.publisher, ...item.entity.keywords,
          item.entity.category ?? '',
          t(`explore.categories.${item.entity.category}`, ''),
        ].join(' ').toLowerCase().includes(q);
      });
    if (facetFilters.type === 'latest') {
      matched.sort((a, b) => (
        (b.kind === 'item' ? b.item.addedAt ?? '' : '')
          .localeCompare(a.kind === 'item' ? a.item.addedAt ?? '' : '')
      ));
    }
    return matched.length > 0 ? [{ id: 'results', entries: matched }] : [];
  }, [items, facet, localSkills, searching, searchQuery, stateFilter, facetFilters, t]);

  const run = async (key: string, action: () => Promise<void>) => {
    if (busyKey) return;
    setBusyKey(key);
    setActionError(null);
    try {
      await action();
      await reload();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  };

  const connectOAuth = (item: ExtensionItem) => run(item.entity.key, async () => {
    const popup = window.open('about:blank', '_blank');
    try {
      const data = await resourceClient.post<any>(
        `/api/extensions/${encodeURIComponent(item.entity.key)}/connect/oauth`,
        { accessTier },
      );
      const url = data.data?.authorizationUrl;
      if (!url) throw new Error(t('explore.connect_failed', 'Connection failed'));
      if (popup) popup.location.href = url;
      else window.location.href = url;
    } catch (err) {
      popup?.close();
      throw err;
    }
  });

  const connectPublic = (item: ExtensionItem) => run(item.entity.key, async () => {
    await resourceClient.post<any>(
      `/api/extensions/${encodeURIComponent(item.entity.key)}/connect/public`,
      { accessTier },
    );
  });

  const connectToken = (item: ExtensionItem) => run(item.entity.key, async () => {
    await resourceClient.post<any>(
      `/api/extensions/${encodeURIComponent(item.entity.key)}/connect/token`,
      { token: tokenValue, accessTier },
    );
    setTokenValue('');
  });

  const revoke = (item: ExtensionItem) => run(item.entity.key, async () => {
    await resourceClient.delete<any>(
      `/api/extensions/${encodeURIComponent(item.entity.key)}/grant`,
    );
  });

  const toggleInstall = (item: ExtensionItem) => run(item.entity.key, async () => {
    const enabled = !(item.install?.enabled ?? true);
    await resourceClient.put<any>(
      `/api/extensions/${encodeURIComponent(item.entity.key)}/install`,
      { enabled },
    );
  });

  const toggleSkill = (item: ExtensionItem) => run(item.entity.key, async () => {
    if (!item.sourceId) return;
    if (item.state === 'authorized') {
      if (skillActions) await skillActions.uninstall(item.sourceId);
      else await resourceClient.delete<any>(`/api/skills/${item.sourceId}/install`);
    } else if (skillActions) {
      await skillActions.install(item.sourceId);
    } else {
      await resourceClient.post<any>(`/api/skills/${item.sourceId}/install`);
    }
    fetchInstalledSkills();
  });

  const catalogScrollRef = useRef<HTMLDivElement>(null);
  const catalogScrollTop = useRef(0);

  // Returning from a detail page restores the catalog scroll
  // position; facet, search and filter state never unmount.
  useEffect(() => {
    if (!selectedKey && catalogScrollRef.current) {
      catalogScrollRef.current.scrollTop = catalogScrollTop.current;
    }
  }, [selectedKey]);

  const openDetail = (item: ExtensionItem) => {
    catalogScrollTop.current = catalogScrollRef.current?.scrollTop ?? 0;
    setSelectedKey(item.entity.key);
    setActionError(null);
    setTokenValue('');
    setAccessTier('read');
  };

  const openNewServer = () => {
    setEditingServerId(null);
    setServerFormError(null);
    setServerForm({ ...emptyCustomServerForm });
  };

  const openEditServer = (detail: ServerDetail) => {
    setEditingServerId(detail.id);
    setServerFormError(null);
    setServerForm({
      name: detail.name,
      description: detail.description ?? '',
      category: detail.category ?? 'pm',
      transport: detail.transport,
      command: detail.command ?? '',
      args: JSON.stringify(detail.args ?? [], null, 2),
      env: JSON.stringify(detail.env ?? {}, null, 2),
      url: detail.url ?? '',
      headers: JSON.stringify(detail.headers ?? {}, null, 2),
      enabled: detail.enabled,
    });
  };

  const saveServer = async () => {
    if (!serverForm) return;
    const result = customServerPayload(serverForm);
    if ('error' in result) {
      setServerFormError(
        t(`explore.custom.errors.${result.error}`, result.error),
      );
      return;
    }
    try {
      if (editingServerId) {
        await resourceClient.put<any>(
          `/api/mcp-servers/${editingServerId}`, result.payload,
        );
      } else {
        await resourceClient.post<any>('/api/mcp-servers', result.payload);
      }
      setServerForm(null);
      setServerFormError(null);
      await reload();
      if (editingServerId) {
        const data = await resourceClient.get<any>(
          `/api/mcp-servers/${editingServerId}`,
        );
        setServerDetail(data.data ?? null);
      }
    } catch (err) {
      setServerFormError(
        err instanceof Error
          ? err.message
          : t('explore.custom.errors.save_failed', 'Save failed'),
      );
    }
  };

  const toggleServerEnabled = (item: ExtensionItem) => {
    if (!item.customServer) return;
    const { id, enabled } = item.customServer;
    void run(item.entity.key, async () => {
      await resourceClient.put<any>(`/api/mcp-servers/${id}`, {
        enabled: !enabled,
      });
      if (selectedServerId === id) {
        const data = await resourceClient.get<any>(`/api/mcp-servers/${id}`);
        setServerDetail(data.data ?? null);
      }
    });
  };

  const checkServerHealth = (item: ExtensionItem) => {
    if (!item.customServer) return;
    const { id } = item.customServer;
    void run(item.entity.key, async () => {
      const data = await resourceClient.get<any>(
        `/api/mcp-servers/${id}/health`,
      );
      if (data.data?.error) throw new Error(data.data.error);
      const detail = await resourceClient.get<any>(`/api/mcp-servers/${id}`);
      setServerDetail(detail.data ?? null);
    });
  };

  const connectServerOAuth = (item: ExtensionItem) => {
    if (!item.customServer) return;
    const { id } = item.customServer;
    void run(item.entity.key, async () => {
      const data = await resourceClient.post<any>(
        `/api/mcp-oauth/${id}/authorize`,
      );
      const url = data?.authorizationUrl ?? data?.data?.authorizationUrl;
      if (!url) throw new Error(t('explore.connect_failed', 'Connection failed'));
      window.open(url, '_blank', 'noopener,noreferrer');
    });
  };

  const disconnectServerOAuth = (item: ExtensionItem) => {
    if (!item.customServer) return;
    const { id } = item.customServer;
    void run(item.entity.key, async () => {
      await resourceClient.delete<any>(`/api/mcp-oauth/${id}`);
      setOauthStatus((prev) => (prev
        ? { ...prev, connected: false, expired: false }
        : prev));
    });
  };

  const syncServerConfig = () => void run('sync', async () => {
    await resourceClient.post<any>('/api/mcp-servers/sync');
  });

  const syncCatalog = () => void run('catalog-sync', async () => {
    await resourceClient.post<any>('/api/extensions/catalog/sync');
  });

  const importSkill = async () => {
    const payload: Record<string, unknown> = { source: importSource };
    if (importSource === 'openclaw-hub') payload.skillId = importValue;
    else if (importSource === 'git') payload.url = importValue;
    else if (importSource === 'claude-code') payload.skillPath = importValue;
    else payload.fileContent = importValue;
    try {
      await resourceClient.post<any>('/api/skills/import', payload);
      setImportOpen(false);
      setImportValue('');
      setImportError(null);
      await reload();
    } catch (err) {
      setImportError(
        err instanceof Error
          ? err.message
          : t('explore.import.failed', 'Import failed'),
      );
    }
  };

  const comboLabel = (item: ExtensionItem) => displayForms(item.forms)
    .map((form) => t(`explore.combo.${form}`, form))
    .join(` ${t('explore.form_combo.and', 'and')} `);

  const sourceLabel = (item: ExtensionItem) => {
    if (item.origin === 'custom-server') {
      return t('explore.custom_source', 'Custom server');
    }
    if (item.origin === 'catalog') {
      return t('explore.community_source', 'Community · {{publisher}}', {
        publisher: item.entity.publisher,
      });
    }
    return t('explore.provided_by', 'Provided by {{publisher}}', {
      publisher: item.entity.publisher,
    });
  };

  const entryMenu = (item: ExtensionItem) => (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={`${item.entity.name[lang]}: ${t('explore.menu.details', 'View details')}`}
          onClick={(e) => e.stopPropagation()}
          className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary"
        >
          <MoreHorizontal className="size-4" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={() => openDetail(item)}>
          {t('explore.menu.details', 'View details')}
        </DropdownMenuItem>
        {item.origin === 'custom-server' && item.customServer?.owned && (
          <>
            <DropdownMenuItem
              onSelect={() => {
                openDetail(item);
                if (serverDetail && serverDetail.id === item.customServer?.id) {
                  openEditServer(serverDetail);
                } else if (item.customServer) {
                  void resourceClient
                    .get<any>(`/api/mcp-servers/${item.customServer.id}`)
                    .then((data) => {
                      if (data.data) openEditServer(data.data);
                    })
                    .catch((err) => setActionError(
                      err instanceof Error ? err.message : String(err),
                    ));
                }
              }}
            >
              {t('explore.menu.edit', 'Edit')}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => checkServerHealth(item)}>
              {t('explore.menu.check_health', 'Check connection')}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => toggleServerEnabled(item)}>
              {item.customServer?.enabled
                ? t('explore.menu.disable_server', 'Disable server')
                : t('explore.menu.enable_server', 'Enable server')}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              className="text-destructive"
              onSelect={() => setDeleteTarget(item)}
            >
              {t('explore.menu.delete', 'Delete')}
            </DropdownMenuItem>
          </>
        )}
        {item.origin !== 'custom-server'
          && item.forms.includes('instruction') && item.sourceId
          && item.state === 'authorized' && (
          <DropdownMenuItem onSelect={() => void toggleSkill(item)}>
            {t('explore.uninstall', 'Uninstall')}
          </DropdownMenuItem>
        )}
        {item.origin !== 'custom-server'
          && item.forms.includes('connection')
          && item.state === 'authorized' && (
          <DropdownMenuItem onSelect={() => void revoke(item)}>
            {t('explore.revoke', 'Revoke authorization')}
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );

  const entryRow = (entry: ExploreEntry) => {
    if (entry.kind === 'local') {
      const { skill } = entry;
      return (
        <div
          key={`local-${skill.source ?? ''}-${skill.name}`}
          className="flex min-w-0 items-start gap-3 border-b border-border/60 py-4"
        >
          <EntryIcon name={skill.name} className="size-7 rounded-[7px] text-sm" />
          <div className="min-w-0 flex-1">
            <h3 className="truncate text-[15px] font-medium">{skill.name}</h3>
            <p className="truncate text-sm text-muted-foreground">
              {skill.description}
            </p>
            <p className="truncate text-[13px] text-muted-foreground">
              {t('explore.combo.instruction', 'skills')}
              {' · '}
              {t('explore.local_source', 'Local')}
              {skill.source ? ` · ${skill.source}` : ''}
            </p>
          </div>
          <Check
            aria-label={t('explore.states.authorized', 'Authorized')}
            className="mt-1 size-4 shrink-0 text-muted-foreground"
          />
        </div>
      );
    }
    const { item } = entry;
    const busy = busyKey === item.entity.key;
    const installed = isYours(item);
    return (
      <div
        key={item.entity.key}
        role="button"
        tabIndex={0}
        onClick={() => openDetail(item)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            openDetail(item);
          }
        }}
        className="flex min-w-0 cursor-pointer items-start gap-3 rounded-lg border-b border-border/60 px-2 py-4 transition-colors hover:bg-muted/50 focus-visible:outline-2 focus-visible:outline-primary"
      >
        <EntryIcon
          name={item.entity.name[lang]}
          icon={item.entity.icon}
          className="size-7 rounded-[7px] text-sm"
        />
        <div className="min-w-0 flex-1">
          <h3 className="flex min-w-0 items-center gap-1.5 text-[15px] font-medium">
            <span className="truncate">{item.entity.name[lang]}</span>
            {item.entity.verified && (
              <BadgeCheck
                aria-label={t('explore.verified', 'Verified')}
                className="size-4 shrink-0 text-muted-foreground"
              />
            )}
          </h3>
          <p className="truncate text-sm text-muted-foreground">
            {item.entity.summary[lang]}
          </p>
          <p className="truncate text-[13px] text-muted-foreground">
            {comboLabel(item)}
            {' · '}
            {sourceLabel(item)}
          </p>
          {item.state === 'needs_attention' && item.stateReason && (
            <p className="mt-0.5 flex items-center gap-1 text-[13px] text-status-warning">
              <AlertTriangle className="size-3.5 shrink-0" />
              {t(`explore.reasons.${item.stateReason}`, item.stateReason)}
            </p>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {busy ? (
            <Loader2 className="size-4 animate-spin text-muted-foreground" />
          ) : installed ? (
            <>
              {item.state === 'authorized' && (
                <Check
                  aria-label={t('explore.states.authorized', 'Authorized')}
                  className="size-4 text-muted-foreground"
                />
              )}
              {entryMenu(item)}
            </>
          ) : (
            <button
              type="button"
              aria-label={`${item.entity.name[lang]}: ${item.forms.includes('instruction')
                ? t('library.common.install', 'Install')
                : t('explore.connect', 'Connect')}`}
              onClick={(e) => {
                e.stopPropagation();
                if (item.forms.includes('instruction') && item.sourceId) {
                  void toggleSkill(item);
                } else {
                  openDetail(item);
                }
              }}
              className="inline-flex size-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary"
            >
              <Plus className="size-4" />
            </button>
          )}
        </div>
      </div>
    );
  };

  const stateFilters: Array<{ id: StateFilter; label: string }> = [
    { id: 'all', label: t('explore.filters.all_states', 'All states') },
    { id: 'authorized', label: t('explore.states.authorized', 'Authorized') },
    { id: 'unlockable', label: t('explore.states.unlockable', 'Available') },
    { id: 'pending_authorization', label: t('explore.states.pending_authorization', 'Needs authorization') },
    { id: 'needs_attention', label: t('explore.states.needs_attention', 'Needs attention') },
  ];

  // Category navigation is a first-class, always-visible surface:
  // a labelled filter button carrying the current selection, plus
  // shortcut chips for the largest categories.
  const TYPE_ORDER = ['latest', 'certified', 'community', 'interface', 'desktop'];
  const axisValues = (axis: FacetAxis) => {
    const values = [...facetCounts.entries()]
      .filter(([key]) => key.startsWith(`${axis}:`))
      .map(([key, count]) => [key.slice(axis.length + 1), count] as const)
      .sort((a, b) => axis === 'type'
        ? TYPE_ORDER.indexOf(a[0]) - TYPE_ORDER.indexOf(b[0])
        : b[1] - a[1] || a[0].localeCompare(b[0]));
    // A selected value stays listed (count may be 0 under the
    // current search) so it can always be deselected in place.
    const selected = facetFilters[axis];
    if (selected && !values.some(([value]) => value === selected)) {
      values.unshift([selected, 0]);
    }
    return values;
  };
  const scopedCount = items.filter((item) => (
    facet === 'skills' ? item.forms.includes('instruction')
      : facet === 'connectors'
        ? item.forms.includes('connection') || item.forms.includes('protocol')
        : true
  )).length;
  const stateCounts = new Map<string, number>();
  for (const item of items) {
    stateCounts.set(item.state, (stateCounts.get(item.state) ?? 0) + 1);
  }
  const selectedLabels = FACET_AXES
    .filter((axis) => facetFilters[axis])
    .map((axis) => t(
      `explore.facet_values.${facetFilters[axis]}`,
      (facetFilters[axis] as string).replace(/-/g, ' '),
    ));
  const filterSummary = [
    ...selectedLabels,
    ...(stateFilter !== 'all'
      ? [stateFilters.find((filter) => filter.id === stateFilter)?.label]
      : []),
  ].filter(Boolean).join(' · ')
    || t('explore.filters.all', 'All');
  const categoryChips = (() => {
    const top = (['object', 'department', 'industry', 'life'] as FacetAxis[])
      .flatMap((axis) => axisValues(axis).slice(0, 6)
        .map(([value, count]) => ({ axis, value, count })))
      .sort((a, b) => b.count - a.count)
      .slice(0, 12);
    for (const axis of FACET_AXES) {
      const value = facetFilters[axis];
      if (value && axis !== 'type' && axis !== 'subject'
        && !top.some((chip) => chip.axis === axis && chip.value === value)) {
        top.unshift({
          axis, value,
          count: facetCounts.get(`${axis}:${value}`) ?? 0,
        });
      }
    }
    return top;
  })();
  const toggleFacet = (axis: FacetAxis, value: string) =>
    setFacetFilters((prev) => {
      if (prev[axis] === value) {
        const next = { ...prev };
        delete next[axis];
        return next;
      }
      return { ...prev, [axis]: value };
    });

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background font-sans text-foreground">
      {!selected && (
      <>
        {/* Fixed header outside the scroll region: constant height
            and control positions while the list scrolls below it.
            Solid background, constant hairline, title never resizes. */}
        <div
          data-testid="explore-header"
          className="shrink-0 border-b border-border/60 bg-background px-6 sm:px-10"
        >
        <div className="mx-auto w-full max-w-[1100px] pb-3 pt-6 sm:pt-10">
        <h2 className="text-2xl font-medium tracking-tight">
          {t('explore.title', 'Explore')}
        </h2>
        <p className="mb-5 mt-1 text-sm text-muted-foreground">
          {t('explore.subtitle', 'Connect Ocean to the apps and data you use.')}
        </p>

        <div className="flex flex-wrap items-center gap-3">
          <div className="relative min-w-0 flex-1 basis-64">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              type="text"
              aria-label={t('explore.search', 'Search extensions')}
              placeholder={t('explore.search', 'Search extensions')}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="h-9 rounded-xl bg-muted/60 pl-9 pr-4"
            />
          </div>
          <SegmentedControl<Facet>
            variant="content"
            aria-label={t('explore.title', 'Explore')}
            value={facet}
            options={[
              { value: 'all', label: t('explore.filters.all', 'All') },
              { value: 'connectors', label: t('explore.forms.connection', 'Connectors') },
              { value: 'skills', label: 'Skills' },
            ]}
            onValueChange={setFacet}
          />
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                data-testid="explore-filter-button"
                aria-label={`${t('explore.filter', 'Filter:')} ${filterSummary}`}
                className={cn(
                  'inline-flex h-9 shrink-0 items-center gap-1.5 rounded-xl px-3.5 text-sm hover:bg-muted focus-visible:outline-2 focus-visible:outline-primary',
                  selectedLabels.length > 0 || stateFilter !== 'all'
                    ? 'bg-muted font-medium text-foreground'
                    : 'bg-muted/60 text-muted-foreground',
                )}
              >
                {t('explore.filter', 'Filter:')}
                <span className="max-w-[40vw] truncate font-medium text-foreground">
                  {filterSummary}
                </span>
                <ChevronDown className="size-4" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" collisionPadding={8} className="max-h-[calc(100vh-16px)] w-64 max-w-[calc(100vw-16px)] overflow-y-auto">
              <DropdownMenuItem onSelect={() => {
                setFacetFilters({});
                setStateFilter('all');
                setSearchQuery('');
              }}>
                <span className="flex-1">
                  {t('explore.filters.all_categories', 'All categories')}
                </span>
                <span className="text-xs text-muted-foreground">
                  {scopedCount}
                </span>
                {selectedLabels.length === 0 && stateFilter === 'all'
                  && <Check className="size-4" />}
              </DropdownMenuItem>
              {(['object', 'department', 'industry', 'life', 'subject'] as FacetAxis[])
                .map((axis) => {
                  const values = axisValues(axis);
                  if (values.length === 0) return null;
                  return (
                    <DropdownMenuSub key={axis}>
                      <DropdownMenuSubTrigger>
                        <span className="flex-1">
                          {t(`explore.facet_axes.${axis}`, axis)}
                          {facetFilters[axis]
                            ? ` · ${t(`explore.facet_values.${facetFilters[axis]}`, facetFilters[axis])}`
                            : ''}
                        </span>
                      </DropdownMenuSubTrigger>
                      <DropdownMenuSubContent collisionPadding={8} className="max-h-[min(20rem,calc(100vh-16px))] w-64 max-w-[calc(100vw-16px)] overflow-y-auto">
                        {values.map(([value, count]) => (
                          <DropdownMenuItem
                            key={value}
                            onSelect={() => toggleFacet(axis, value)}
                          >
                            <span className="flex-1">
                              {t(`explore.facet_values.${value}`,
                                value.replace(/-/g, ' '))}
                            </span>
                            <span className="text-xs text-muted-foreground">
                              {count}
                            </span>
                            {facetFilters[axis] === value
                              && <Check className="size-4" />}
                          </DropdownMenuItem>
                        ))}
                      </DropdownMenuSubContent>
                    </DropdownMenuSub>
                  );
                })}
              <DropdownMenuSeparator />
              <div className="px-2 py-1.5 text-xs text-muted-foreground">
                {t('explore.facet_axes.type', 'Type')}
              </div>
              <DropdownMenuItem onSelect={() => setFacetFilters((prev) => {
                const next = { ...prev };
                delete next.type;
                return next;
              })}>
                <span className="flex-1">
                  {t('explore.filters.all', 'All')}
                </span>
                <span className="text-xs text-muted-foreground">
                  {scopedCount}
                </span>
                {!facetFilters.type && <Check className="size-4" />}
              </DropdownMenuItem>
              {axisValues('type').map(([value, count]) => (
                <DropdownMenuItem
                  key={value}
                  onSelect={() => toggleFacet('type', value)}
                >
                  <span className="flex-1">
                    {t(`explore.facet_values.${value}`,
                      value.replace(/-/g, ' '))}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {count}
                  </span>
                  {facetFilters.type === value
                    && <Check className="size-4" />}
                </DropdownMenuItem>
              ))}
              <DropdownMenuSeparator />
              <div className="px-2 py-1.5 text-xs text-muted-foreground">
                {t('explore.state', 'State')}
              </div>
              {stateFilters.map((filter) => (
                <DropdownMenuItem
                  key={filter.id}
                  onSelect={() => setStateFilter(filter.id)}
                >
                  <span className="flex-1">{filter.label}</span>
                  <span className="text-xs text-muted-foreground">
                    {filter.id === 'all'
                      ? scopedCount
                      : stateCounts.get(filter.id) ?? 0}
                  </span>
                  {stateFilter === filter.id && <Check className="size-4" />}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className="inline-flex h-9 items-center gap-1.5 rounded-full bg-foreground px-4 text-sm font-medium text-background hover:opacity-90 focus-visible:outline-2 focus-visible:outline-primary"
              >
                {t('explore.add', 'Add')}
                <ChevronDown className="size-4" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={openNewServer}>
                {t('explore.add_custom_server', 'Add custom server')}
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={() => {
                  localStorage.setItem('ocean_skill_create', '1');
                  onMainTabChange?.('skill_studio');
                }}
              >
                {t('explore.new_skill', 'New skill')}
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={() => {
                  setImportError(null);
                  setImportOpen(true);
                }}
              >
                {t('explore.import_skill', 'Import skill')}
              </DropdownMenuItem>
              {canSync && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={syncServerConfig}>
                    {t('explore.sync_server_config', 'Sync server configuration')}
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={syncCatalog}>
                    {t('explore.sync_catalog', 'Sync community catalog')}
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        {(
          <div
            data-testid="explore-category-nav"
            className="mt-3 flex min-h-8 gap-2 overflow-x-auto pb-1"
          >
            <button
              type="button"
              onClick={() => { setFacetFilters({}); setStateFilter('all'); setSearchQuery(''); }}
              className={cn(
                'shrink-0 rounded-full px-3 py-1.5 text-sm focus-visible:outline-2 focus-visible:outline-primary',
                selectedLabels.length === 0
                  ? 'bg-foreground font-medium text-background'
                  : 'bg-muted/60 text-muted-foreground hover:text-foreground',
              )}
            >
              {t('explore.filters.all_categories', 'All categories')}
            </button>
            {categoryChips.map(({ axis, value, count }) => (
              <button
                key={`${axis}:${value}`}
                type="button"
                aria-pressed={facetFilters[axis] === value}
                onClick={() => toggleFacet(axis, value)}
                className={cn(
                  'shrink-0 rounded-full px-3 py-1.5 text-sm focus-visible:outline-2 focus-visible:outline-primary',
                  facetFilters[axis] === value
                    ? 'bg-foreground font-medium text-background'
                    : 'bg-muted/60 text-muted-foreground hover:text-foreground',
                )}
              >
                {t(`explore.facet_values.${value}`, value.replace(/-/g, ' '))}
                <span className="ml-1 text-xs opacity-60">
                  {t(`explore.facet_axes.${axis}`, axis)}
                </span>
                <span className="ml-1.5 text-xs opacity-70">{count}</span>
              </button>
            ))}
          </div>
        )}
        </div>
        </div>
        <div
          ref={catalogScrollRef}
          data-testid="explore-scroll"
          className="min-h-0 flex-1 overflow-y-auto px-6 pb-6 sm:px-10 sm:pb-10"
        >
        <div className="mx-auto w-full max-w-[1100px]">
        {loadError && !loading && (
          <div role="alert" className="mb-5 flex items-center justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
            <span>{t('explore.load_failed', 'Failed to load extensions')}: {loadError}</span>
            <button type="button" className="shrink-0 underline" onClick={() => void reload()}>
              {t('app_status.retry', 'Retry')}
            </button>
          </div>
        )}
        {actionError && !selected && (
          <div role="alert" className="mb-5 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
            {actionError}
          </div>
        )}

        {!loading && !searching && facet === 'all' && (
          <FeaturedCarousel
            slides={buildFeaturedSlides(items)}
            lang={lang}
            onOpen={(slide) => {
              setFacetFilters({ [slide.axis]: slide.value });
              catalogScrollRef.current?.scrollTo({ top: 0 });
            }}
          />
        )}
        {loading ? (
          <div className="grid gap-x-10 sm:grid-cols-2" aria-busy="true">
            {Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className="border-b border-border/60 py-4">
                <Skeleton className="h-4 w-1/2 rounded" />
                <Skeleton className="mt-2 h-3 w-full rounded" />
                <Skeleton className="mt-2 h-3 w-2/3 rounded" />
              </div>
            ))}
          </div>
        ) : sections.length === 0 ? (
          !loadError && (
            <EmptyState
              icon={<Search />}
              title={searching
                ? t('explore.no_results', 'No matching extensions')
                : t('explore.empty', 'No extensions yet')}
            />
          )
        ) : (
          sections.map((section) => {
            const isExpanded = searching || expanded[section.id];
            const limit = isExpanded
              ? (visibleCounts[section.id] ?? RENDER_PAGE)
              : SECTION_PAGE;
            const visible = section.entries.slice(0, limit);
            return (
              <section key={section.id} className="mt-8 [contain-intrinsic-size:auto_420px] [content-visibility:auto] first:mt-4">
                {section.id === 'results' && (
                  <div className="flex items-center justify-between gap-4">
                    <h3 className="text-base font-semibold">
                      {t('explore.results', 'Results')}
                      <span className="ml-2 text-sm font-normal text-muted-foreground">
                        {section.entries.length}
                      </span>
                    </h3>
                    <button
                      type="button"
                      onClick={() => {
                        setFacetFilters({});
                        setStateFilter('all');
                        setSearchQuery('');
                      }}
                      className="shrink-0 text-sm text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary"
                    >
                      {t('explore.clear_filters', 'Clear filters')}
                    </button>
                  </div>
                )}
                {section.id !== 'results' && (
                  <div className="flex items-center justify-between gap-4">
                    <h3 className="text-base font-semibold">
                      {section.axis && section.value
                        && !['certified', 'community', 'latest'].includes(section.value)
                        ? t(`explore.facet_values.${section.value}`,
                            section.value.replace(/-/g, ' '))
                        : t(`explore.sections.${section.id}`, section.id)}
                      {section.axis && section.value
                        && !['certified', 'community', 'latest'].includes(section.value)
                        && (
                          <span className="ml-2 text-xs font-normal text-muted-foreground">
                            {t(`explore.facet_axes.${section.axis}`, section.axis)}
                          </span>
                        )}
                      <span className="ml-2 text-sm font-normal text-muted-foreground">
                        {section.entries.length}
                      </span>
                    </h3>
                    {section.entries.length > SECTION_PAGE && (
                      <button
                        type="button"
                        onClick={() => {
                          if (section.axis && section.value && !isExpanded) {
                            setFacetFilters((prev) => ({
                              ...prev,
                              [section.axis as FacetAxis]: section.value,
                            }));
                            catalogScrollRef.current?.scrollTo({ top: 0 });
                            return;
                          }
                          setExpanded((prev) => ({
                            ...prev, [section.id]: !prev[section.id],
                          }));
                          setVisibleCounts((prev) => ({
                            ...prev,
                            [section.id]: section.entries.length,
                          }));
                        }}
                        className="shrink-0 text-sm text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary"
                      >
                        {isExpanded
                          ? t('explore.show_less', 'Show less')
                          : `${t('explore.show_all', 'Show all')} →`}
                      </button>
                    )}
                  </div>
                )}
                <div className="grid gap-x-10 sm:grid-cols-2">
                  {visible.map(entryRow)}
                </div>
                {isExpanded && visible.length < section.entries.length && (
                  <button
                    type="button"
                    onClick={() => {
                      setExpanded((prev) => ({ ...prev, [section.id]: true }));
                      setVisibleCounts((prev) => ({
                        ...prev,
                        [section.id]: (prev[section.id] ?? RENDER_PAGE)
                          + RENDER_PAGE,
                      }));
                    }}
                    className="mt-4 text-sm text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary"
                  >
                    {t('explore.show_more', 'Show more')}
                    {` (${visible.length}/${section.entries.length})`}
                  </button>
                )}
              </section>
            );
          })
        )}
        </div>
        </div>
      </>
      )}

      {selected && (
      <>
        {/* Fixed detail header outside the scroll region: breadcrumb
            and connect action keep constant height and position.
            The breadcrumb row sits above the desktop titlebar drag
            strip (z-200, top 56px) and opts out of window dragging,
            otherwise the drag region swallows the back click. */}
        <div
          data-testid="explore-detail-header"
          className="shrink-0 border-b border-border/60 bg-background px-6 sm:px-10"
        >
        <div className="mx-auto w-full max-w-[1100px] pb-4 pt-6 sm:pt-10">
          <nav aria-label={t('explore.title', 'Explore')}
            className="titlebar-no-drag relative z-[210] mb-6 flex items-center gap-1.5 text-sm text-muted-foreground"
            style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}>
            <button type="button" onClick={() => setSelectedKey(null)}
              className="inline-flex items-center gap-1 hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary">
              <ArrowLeft className="size-4" />
              {t('explore.title', 'Explore')}
            </button>
            <ChevronRight className="size-4" />
            <span className="text-foreground">{selected.entity.name[lang]}</span>
          </nav>
          <div className="flex flex-wrap items-start gap-4">
            <EntryIcon
              name={selected.entity.name[lang]}
              icon={selected.entity.icon}
              className="size-14 rounded-2xl text-2xl"
            />
            <div className="min-w-0 flex-1">
              <h2 className="flex items-center gap-1.5 text-2xl font-semibold tracking-tight">
                {selected.entity.name[lang]}
                {selected.entity.verified && (
                  <BadgeCheck
                    aria-label={t('explore.verified', 'Verified')}
                    className="size-5 text-muted-foreground"
                  />
                )}
              </h2>
              <p className="mt-1 text-sm text-muted-foreground">
                {sourceLabel(selected)}
                {' · '}
                {selected.entity.summary[lang]}
              </p>
            </div>
            <div className="titlebar-no-drag relative z-[210] flex shrink-0 items-center gap-2"
              style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}>
              {selected.state === 'authorized' && (
                <span className="inline-flex items-center gap-1 text-sm text-status-success">
                  <Check className="size-4" />
                  {t('explore.states.authorized', 'Authorized')}
                </span>
              )}
              {entryMenu(selected)}
              {selected.origin !== 'custom-server'
                && !isTemplateEntry(selected)
                && selected.forms.includes('connection')
                && selected.state !== 'authorized'
                && (selected.entity.forms.connection.authMethods?.some(
                  (m: string) => m.startsWith('oauth'),
                ) || selected.entity.forms.connection.authMethods?.includes('token')
                || (selected.entity.forms.connection.authMethods?.includes('none')
                  && !selected.entity.setup?.restriction)) && (
                <button
                  type="button"
                  disabled={busyKey === selected.entity.key}
                  className="inline-flex h-9 items-center gap-1.5 rounded-full bg-foreground px-4 text-sm font-medium text-background hover:opacity-90 disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-primary"
                  onClick={() => {
                    if (selected.entity.forms.connection.authMethods?.some(
                      (m: string) => m.startsWith('oauth'),
                    )) {
                      void connectOAuth(selected);
                    } else if (selected.entity.forms.connection.authMethods
                      ?.includes('none')
                      && !selected.entity.forms.connection.authMethods
                        ?.includes('token')) {
                      void connectPublic(selected);
                    } else {
                      document.getElementById('explore-token-input')
                        ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                      document.getElementById('explore-token-input')?.focus();
                    }
                  }}
                >
                  <Plus className="size-4" />
                  {t('explore.connect', 'Connect')}
                </button>
              )}
              {selected.forms.includes('instruction') && selected.sourceId
                && selected.state !== 'authorized' && (
                <button
                  type="button"
                  disabled={busyKey === selected.entity.key}
                  className="inline-flex h-9 items-center gap-1.5 rounded-full bg-foreground px-4 text-sm font-medium text-background hover:opacity-90 disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-primary"
                  onClick={() => void toggleSkill(selected)}
                >
                  <Plus className="size-4" />
                  {t('library.common.install', 'Install')}
                </button>
              )}
            </div>
          </div>
        </div>
        </div>
        <div
          data-testid="explore-detail-scroll"
          className="min-h-0 flex-1 overflow-y-auto px-6 pb-6 sm:px-10 sm:pb-10"
        >
        <div className="mx-auto w-full max-w-[1100px]">
          {actionError && (
            <p role="alert" className="mt-4 text-sm text-destructive">{actionError}</p>
          )}
          {(selected.entity.examples?.length ?? 0) > 0 && (
            <section aria-label={t('explore.detail.examples', 'Examples')}
              className="mt-8 rounded-2xl bg-muted/50 p-4 sm:p-6">
              <div className="space-y-3">
                {selected.entity.examples!.map((example, index) => (
                  <button
                    key={index}
                    type="button"
                    onClick={() => {
                      queuePendingPrompt(example[lang]);
                      onNewChat?.();
                      onMainTabChange?.('chat');
                    }}
                    className="flex w-full items-center gap-3 rounded-2xl bg-background px-4 py-3 text-left text-sm shadow-sm hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-primary"
                  >
                    <span className="min-w-0 flex-1">{example[lang]}</span>
                    <ArrowRight className="size-4 shrink-0 text-muted-foreground" />
                  </button>
                ))}
              </div>
            </section>
          )}

          <div className="mt-8 space-y-6 text-sm">
                <p className="whitespace-pre-line leading-relaxed text-foreground/90">
                  {(selected.entity.description ?? selected.entity.purpose)[lang]}
                </p>
                {selected.entity.setup && (
                  <section aria-label={t('explore.detail.setup', 'Setup')}>
                    <h3 className="mb-2 text-base font-semibold">
                      {t('explore.detail.setup', 'Setup')}
                    </h3>
                    {selected.entity.setup.note && (
                      <p className="mb-3 text-muted-foreground">
                        {selected.entity.setup.note[lang]}
                      </p>
                    )}
                    <ol className="space-y-3">
                      {selected.entity.setup.steps.map((step, index) => (
                        <li key={index}
                          className="flex gap-3 rounded-xl bg-muted/50 px-4 py-3">
                          <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-background text-[13px] font-medium">
                            {index + 1}
                          </span>
                          <span className="leading-relaxed">{step[lang]}</span>
                        </li>
                      ))}
                    </ol>
                  </section>
                )}
                <section aria-label={t('explore.detail.components', 'Included')}>
                  <h3 className="mb-2 text-base font-semibold">
                    {t('explore.detail.components', 'Included')}
                    {' '}
                    <span className="font-normal text-muted-foreground">
                      {displayForms(selected.forms).length
                        + (selected.entity.forms.protocol?.endpoints?.length ?? 0)}
                    </span>
                  </h3>
                  <ul className="divide-y divide-border/60">
                    {displayForms(selected.forms).map((form) => (
                      <li key={form} className="flex items-start gap-3 py-3">
                        <EntryIcon
                          name={selected.entity.name[lang]}
                          icon={selected.entity.icon}
                          className="size-7 rounded-[7px] text-sm"
                        />
                        <div className="min-w-0">
                          <p className="font-medium">
                            {selected.entity.name[lang]}
                            {' · '}
                            {t(`explore.forms.${form}`, form)}
                          </p>
                          <p className="text-muted-foreground">
                            {t(`explore.component_desc.${form}`, form)}
                          </p>
                        </div>
                      </li>
                    ))}
                    {(selected.entity.forms.protocol?.endpoints ?? [])
                      .map((endpoint: any) => (
                        <li key={endpoint.url}
                          className="flex items-start gap-3 py-3">
                          <div className="flex size-7 shrink-0 items-center justify-center rounded-[7px] bg-muted text-sm font-medium uppercase text-muted-foreground">
                            {endpoint.label[lang].charAt(0)}
                          </div>
                          <div className="min-w-0">
                            <p className="font-medium">{endpoint.label[lang]}</p>
                            <p className="truncate font-mono text-[13px] text-muted-foreground">
                              {endpoint.url}
                            </p>
                          </div>
                        </li>
                      ))}
                  </ul>
                </section>
                <section aria-label={t('explore.detail.info', 'Information')}>
                  <h3 className="mb-2 text-base font-semibold">
                    {t('explore.detail.info', 'Information')}
                  </h3>
                  <dl className="space-y-2">
                    <div className="flex gap-4">
                      <dt className="w-28 shrink-0 text-muted-foreground">{t('explore.detail.capabilities', 'Capabilities')}</dt>
                      <dd>{[
                        selected.forms.includes('interface')
                          ? t('explore.capability.interactive', 'Interactive')
                          : null,
                        selected.entity.permissions.read.length > 0
                          ? t('explore.capability.read', 'Read') : null,
                        selected.entity.permissions.write.length > 0
                          ? t('explore.capability.write', 'Write') : null,
                        selected.entity.permissions.actions.length > 0
                          ? t('explore.capability.action', 'Actions') : null,
                      ].filter(Boolean).join(', ') || '—'}</dd>
                    </div>
                    <div className="flex gap-4">
                      <dt className="w-28 shrink-0 text-muted-foreground">{t('explore.detail.developer', 'Developer')}</dt>
                      <dd className="flex items-center gap-1.5">
                        {selected.origin === 'custom-server'
                          ? t('explore.custom_source', 'Custom server')
                          : selected.entity.publisher}
                        {selected.entity.verified && (
                          <BadgeCheck className="size-4 text-muted-foreground" />
                        )}
                      </dd>
                    </div>
                    {selected.entity.category && (
                      <div className="flex gap-4">
                        <dt className="w-28 shrink-0 text-muted-foreground">{t('explore.detail.category', 'Category')}</dt>
                        <dd>{t(`explore.categories.${selected.entity.category}`, selected.entity.category)}</dd>
                      </div>
                    )}
                    {!['1.0.0', '0.0.0'].includes(selected.entity.version) && (
                    <div className="flex gap-4">
                      <dt className="w-28 shrink-0 text-muted-foreground">{t('explore.detail.version', 'Version')}</dt>
                      <dd>{selected.entity.version}</dd>
                    </div>
                    )}
                    {selected.entity.homepage && (
                      <div className="flex gap-4">
                        <dt className="w-28 shrink-0 text-muted-foreground">{t('explore.detail.homepage', 'Homepage')}</dt>
                        <dd className="min-w-0 truncate">
                          <a href={selected.entity.homepage} target="_blank"
                            rel="noopener noreferrer" className="underline">
                            {selected.entity.homepage}
                          </a>
                        </dd>
                      </div>
                    )}
                    {selected.entity.license && (
                      <div className="flex gap-4">
                        <dt className="w-28 shrink-0 text-muted-foreground">{t('explore.detail.license', 'License')}</dt>
                        <dd>{selected.entity.license}</dd>
                      </div>
                    )}
                    {selected.origin === 'catalog' && (
                      <>
                        <div className="flex gap-4">
                          <dt className="w-28 shrink-0 text-muted-foreground">{t('explore.detail.source_tier', 'Source')}</dt>
                          <dd>{t('explore.community_source', 'Community · {{publisher}}', { publisher: selected.entity.publisher })}</dd>
                        </div>
                        <div className="flex gap-4">
                          <dt className="w-28 shrink-0 text-muted-foreground">{t('explore.detail.health', 'Health')}</dt>
                          <dd>
                            {t(`explore.health.${selected.entity.health ?? 'unknown'}`, selected.entity.health ?? 'unknown')}
                            {selected.entity.lastCheckedAt && (
                              <> · {t('explore.detail.last_checked', 'Last checked {{time}}', {
                                time: new Date(selected.entity.lastCheckedAt).toLocaleString(),
                              })}</>
                            )}
                          </dd>
                        </div>
                      </>
                    )}
                  </dl>
                </section>
                {selected.entity.limitations && (
                  <p className="text-muted-foreground">
                    {selected.entity.limitations[lang]}
                  </p>
                )}
                <dl className="space-y-2">
                  <div className="flex justify-between gap-4">
                    <dt className="text-muted-foreground">{t('explore.detail.state', 'State')}</dt>
                    <dd className={STATE_STYLE[selected.state]}>
                      {t(`explore.states.${selected.state}`, selected.state)}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-4">
                    <dt className="text-muted-foreground">{t('explore.detail.forms', 'Forms')}</dt>
                    <dd>{selected.forms.map((form) => t(`explore.forms.${form}`, form)).join(' · ')}</dd>
                  </div>
                  {selected.grant?.accountLabel && (
                    <div className="flex justify-between gap-4">
                      <dt className="text-muted-foreground">{t('explore.detail.account', 'Account')}</dt>
                      <dd>{selected.grant.accountLabel}</dd>
                    </div>
                  )}
                  {selected.grant?.tokenHint && (
                    <div className="flex justify-between gap-4">
                      <dt className="text-muted-foreground">{t('explore.detail.token', 'Token')}</dt>
                      <dd>····{selected.grant.tokenHint}</dd>
                    </div>
                  )}
                </dl>
                {(selected.entity.permissions.read.length > 0
                  || selected.entity.permissions.write.length > 0
                  || selected.entity.permissions.actions.length > 0) && (
                  <div>
                    <h4 className="mb-1 font-medium">
                      {t('explore.detail.permissions', 'Permissions')}
                    </h4>
                    {selected.entity.permissions.read.length > 0 && (
                      <p className="text-muted-foreground">
                        {t('explore.detail.read', 'Reads')}: {selected.entity.permissions.read.join(', ')}
                      </p>
                    )}
                    {selected.entity.permissions.write.length > 0 && (
                      <p className="text-muted-foreground">
                        {t('explore.detail.write', 'Writes')}: {selected.entity.permissions.write.join(', ')}
                      </p>
                    )}
                    {selected.entity.permissions.actions.length > 0 && (
                      <p className="text-muted-foreground">
                        {t('explore.detail.actions', 'Actions')}: {selected.entity.permissions.actions.join(', ')}
                      </p>
                    )}
                    {selected.entity.permissions.networkDomains.length > 0 && (
                      <p className="text-muted-foreground">
                        {t('explore.detail.domains', 'Network domains')}: {selected.entity.permissions.networkDomains.join(', ')}
                      </p>
                    )}
                    {(selected.entity.forms.protocol?.endpoints?.length ?? 0) > 0 && (
                      <p className="text-muted-foreground">
                        {selected.entity.forms.protocol.endpoints
                          .map((e: any) => e.label[lang]).join(' · ')}
                      </p>
                    )}
                    {selected.grant && (
                      <p className="text-muted-foreground">
                        {t('explore.detail.access_tier', 'Access level')}: {t(`explore.tiers.${selected.grant.accessTier}`, selected.grant.accessTier)}
                      </p>
                    )}
                  </div>
                )}

                {selected.origin === 'custom-server' && selected.customServer && (
                  <div className="space-y-3 border-t border-border pt-3">
                    {!selected.customServer.owned && (
                      <p role="status" className="text-muted-foreground">
                        {t('explore.custom.readonly', 'Read-only: this is deployment configuration managed by administrators. Your own custom servers are fully yours to manage.')}
                      </p>
                    )}
                    <dl className="space-y-2">
                      <div className="flex justify-between gap-4">
                        <dt className="text-muted-foreground">{t('explore.custom.transport', 'Transport')}</dt>
                        <dd>{selected.customServer.transport}</dd>
                      </div>
                      <div className="flex justify-between gap-4">
                        <dt className="text-muted-foreground">{t('explore.custom.status', 'Health')}</dt>
                        <dd>{serverDetail?.status ?? selected.customServer.status}</dd>
                      </div>
                      {(serverDetail?.lastCheck ?? selected.customServer.lastCheck) && (
                        <div className="flex justify-between gap-4">
                          <dt className="text-muted-foreground">{t('explore.custom.last_check', 'Last checked')}</dt>
                          <dd>{new Date(
                            serverDetail?.lastCheck
                              ?? selected.customServer.lastCheck!,
                          ).toLocaleString()}</dd>
                        </div>
                      )}
                      {serverDetail?.url && (
                        <div className="flex justify-between gap-4">
                          <dt className="shrink-0 text-muted-foreground">{t('explore.custom.endpoint', 'Endpoint')}</dt>
                          <dd className="min-w-0 truncate font-mono text-[13px]">{serverDetail.url}</dd>
                        </div>
                      )}
                      {serverDetail?.command && (
                        <div className="flex justify-between gap-4">
                          <dt className="shrink-0 text-muted-foreground">{t('explore.custom.command', 'Command')}</dt>
                          <dd className="min-w-0 truncate font-mono text-[13px]">
                            {serverDetail.command}
                            {Array.isArray(serverDetail.args)
                              && serverDetail.args.length > 0
                              ? ` ${(serverDetail.args as string[]).join(' ')}`
                              : ''}
                          </dd>
                        </div>
                      )}
                      {serverDetail?.headers != null
                        && typeof serverDetail.headers === 'object'
                        && Object.keys(serverDetail.headers as object).length > 0 && (
                        <div className="flex justify-between gap-4">
                          <dt className="shrink-0 text-muted-foreground">{t('explore.custom.headers', 'Headers (JSON)')}</dt>
                          <dd className="min-w-0 truncate font-mono text-[13px]">
                            {Object.keys(serverDetail.headers as object).join(', ')}
                          </dd>
                        </div>
                      )}
                    </dl>
                    {selected.customServer.owned
                      && (selected.customServer.transport === 'sse'
                      || selected.customServer.transport === 'http') && (
                      <div className="flex flex-wrap items-center gap-2">
                        {oauthStatus?.connected ? (
                          <>
                            <span className="text-status-success">
                              {t('explore.custom.oauth_connected', 'OAuth connected')}
                            </span>
                            <button
                              type="button"
                              disabled={busyKey === selected.entity.key}
                              onClick={() => disconnectServerOAuth(selected)}
                              className="rounded-lg bg-muted px-3 py-1.5 text-sm font-medium disabled:opacity-60"
                            >
                              {t('explore.custom.oauth_disconnect', 'Disconnect OAuth')}
                            </button>
                          </>
                        ) : (
                          <>
                            {oauthStatus?.expired && (
                              <span className="text-status-warning">
                                {t('explore.custom.oauth_expired', 'OAuth expired')}
                              </span>
                            )}
                            {oauthStatus?.error && (
                              <span role="alert" className="text-destructive">
                                {oauthStatus.error}
                              </span>
                            )}
                            <button
                              type="button"
                              disabled={busyKey === selected.entity.key}
                              onClick={() => void connectOAuth(selected)}
                              className="rounded-lg bg-muted px-3 py-1.5 text-sm font-medium disabled:opacity-60"
                            >
                              {t('explore.custom.oauth_connect', 'Connect OAuth')}
                            </button>
                          </>
                        )}
                      </div>
                    )}
                    {selected.customServer.owned && (
                      <div className="flex flex-wrap items-center gap-2">
                        <label className="flex items-center gap-2">
                          <Switch
                            aria-label={`${selected.entity.name[lang]}: ${t('explore.custom.enabled', 'Enabled')}`}
                            checked={selected.customServer.enabled}
                            onCheckedChange={() => toggleServerEnabled(selected)}
                          />
                          <span>{t('explore.custom.enabled', 'Enabled')}</span>
                        </label>
                        <button
                          type="button"
                          disabled={busyKey === selected.entity.key || !serverDetail}
                          onClick={() => serverDetail && openEditServer(serverDetail)}
                          className="rounded-lg bg-muted px-3 py-1.5 text-sm font-medium disabled:opacity-60"
                        >
                          {t('explore.menu.edit', 'Edit')}
                        </button>
                        <button
                          type="button"
                          disabled={busyKey === selected.entity.key}
                          onClick={() => checkServerHealth(selected)}
                          className="rounded-lg bg-muted px-3 py-1.5 text-sm font-medium disabled:opacity-60"
                        >
                          {t('explore.menu.check_health', 'Check connection')}
                        </button>
                        <button
                          type="button"
                          disabled={busyKey === selected.entity.key}
                          onClick={() => setDeleteTarget(selected)}
                          className="rounded-lg bg-muted px-3 py-1.5 text-sm font-medium text-destructive disabled:opacity-60"
                        >
                          {t('explore.menu.delete', 'Delete')}
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {selected.stateReason && (
                  <p role="alert" className="text-status-warning">
                    {t(`explore.reasons.${selected.stateReason}`, selected.stateReason)}
                  </p>
                )}
                {actionError && (
                  <p role="alert" className="text-destructive">{actionError}</p>
                )}
                {selected.origin !== 'custom-server'
                  && !isTemplateEntry(selected)
                  && selected.forms.includes('connection')
                  && selected.state !== 'authorized' && (
                  <div className="space-y-3">
                    <label className="block">
                      <span className="mb-1 block text-muted-foreground">
                        {t('explore.detail.access_tier', 'Access level')}
                      </span>
                      <select
                        value={accessTier}
                        onChange={(e) => setAccessTier(e.target.value as typeof accessTier)}
                        className="h-9 w-full rounded-lg border border-border bg-background px-2"
                      >
                        {(selected.entity.forms.connection.accessTiers
                          ?? ['read']).map((tier: string) => (
                          <option key={tier} value={tier}>
                            {t(`explore.tiers.${tier}`, tier)}
                          </option>
                        ))}
                      </select>
                    </label>
                    {selected.entity.forms.connection.authMethods?.includes('token') && (
                      <label className="block">
                        <span className="mb-1 block text-muted-foreground">
                          {t('explore.detail.token_optional', 'Or paste a token')}
                        </span>
                        <Input
                          id="explore-token-input"
                          type="password"
                          value={tokenValue}
                          onChange={(e) => setTokenValue(e.target.value)}
                          autoComplete="off"
                        />
                      </label>
                    )}
                  </div>
                )}
              </div>
              <div className="flex flex-wrap gap-2 border-t border-border pt-4">
                {selected.forms.includes('instruction') && selected.sourceId && (
                  <>
                    <button
                      type="button"
                      className="rounded-lg bg-muted px-3 py-2 text-sm font-medium"
                      onClick={() => {
                        localStorage.setItem(
                          'ocean_active_skill_name', selected.entity.name[lang],
                        );
                        onMainTabChange?.('skill_studio');
                      }}
                    >
                      {t('explore.detail.open_editor', 'Open editor')}
                    </button>
                    <button
                      type="button"
                      disabled={busyKey === selected.entity.key}
                      className="rounded-lg bg-primary px-3 py-2 text-sm font-medium text-primary-foreground disabled:opacity-60"
                      onClick={() => void toggleSkill(selected)}
                    >
                      {selected.state === 'authorized'
                        ? t('explore.uninstall', 'Uninstall')
                        : t('library.common.install', 'Install')}
                    </button>
                  </>
                )}
                {selected.origin !== 'custom-server'
                  && !isTemplateEntry(selected)
                  && selected.forms.includes('connection')
                  && selected.state !== 'authorized' && (
                  <>
                    {selected.entity.forms.connection.authMethods?.includes('token') && (
                      <button
                        type="button"
                        disabled={busyKey === selected.entity.key || !tokenValue}
                        className="rounded-lg bg-muted px-3 py-2 text-sm font-medium disabled:opacity-60"
                        onClick={() => void connectToken(selected)}
                      >
                        {t('explore.connect_token', 'Connect with token')}
                      </button>
                    )}
                  </>
                )}
                {selected.origin !== 'custom-server'
                  && selected.state === 'authorized'
                  && selected.forms.includes('connection') && (
                  <button
                    type="button"
                    disabled={busyKey === selected.entity.key}
                    className="rounded-lg bg-muted px-3 py-2 text-sm font-medium text-destructive disabled:opacity-60"
                    onClick={() => void revoke(selected)}
                  >
                    {t('explore.revoke', 'Revoke authorization')}
                  </button>
                )}
                {selected.origin !== 'custom-server' && (
                  <button
                    type="button"
                    disabled={busyKey === selected.entity.key}
                    className="rounded-lg bg-muted px-3 py-2 text-sm font-medium disabled:opacity-60"
                    onClick={() => void toggleInstall(selected)}
                  >
                    {(selected.install?.enabled ?? true)
                      ? t('explore.disable', 'Disable')
                      : t('explore.enable', 'Enable')}
                  </button>
                )}
              </div>
        </div>
        </div>
      </>
      )}

      <Dialog
        open={serverForm !== null}
        onOpenChange={(open) => { if (!open) setServerForm(null); }}
      >
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
          {serverForm && (
            <>
              <DialogHeader>
                <DialogTitle>
                  {editingServerId
                    ? t('explore.custom.title_edit', 'Edit custom server')
                    : t('explore.custom.title_new', 'Add custom server')}
                </DialogTitle>
              </DialogHeader>
              <div className="space-y-4 text-sm">
                <label className="block">
                  <span className="mb-1 block font-medium">
                    {t('explore.custom.name', 'Name')} *
                  </span>
                  <Input
                    value={serverForm.name}
                    onChange={(e) => setServerForm({ ...serverForm, name: e.target.value })}
                    className="h-10 rounded-xl"
                  />
                </label>
                <label className="block">
                  <span className="mb-1 block font-medium">
                    {t('explore.custom.description', 'Description')}
                  </span>
                  <Textarea
                    value={serverForm.description}
                    onChange={(e) => setServerForm({ ...serverForm, description: e.target.value })}
                    rows={2}
                  />
                </label>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <label className="block">
                    <span className="mb-1 block font-medium">
                      {t('explore.custom.category', 'Category')}
                    </span>
                    <Select
                      value={serverForm.category}
                      onValueChange={(value) => setServerForm({ ...serverForm, category: value })}
                    >
                      <SelectTrigger aria-label={t('explore.custom.category', 'Category')}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent align="start">
                        {CATEGORIES.map((category) => (
                          <SelectItem key={category} value={category}>
                            {t(`explore.custom.categories.${category}`, category)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </label>
                  <label className="block">
                    <span className="mb-1 block font-medium">
                      {t('explore.custom.transport', 'Transport')}
                    </span>
                    <Select
                      value={serverForm.transport}
                      onValueChange={(value) => setServerForm({ ...serverForm, transport: value })}
                    >
                      <SelectTrigger aria-label={t('explore.custom.transport', 'Transport')}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent align="start">
                        <SelectItem value="stdio">stdio</SelectItem>
                        <SelectItem value="sse">sse</SelectItem>
                        <SelectItem value="http">http</SelectItem>
                      </SelectContent>
                    </Select>
                  </label>
                </div>
                {(serverForm.transport === 'sse'
                  || serverForm.transport === 'http') ? (
                  <>
                    <label className="block">
                      <span className="mb-1 block font-medium">
                        {t('explore.custom.url', 'Endpoint URL')} *
                      </span>
                      <Input
                        value={serverForm.url}
                        onChange={(e) => setServerForm({ ...serverForm, url: e.target.value })}
                        className="h-10 rounded-xl font-mono"
                        placeholder={serverForm.transport === 'sse'
                          ? 'https://mcp.example.com/sse'
                          : 'https://mcp.example.com/mcp'}
                      />
                    </label>
                    <label className="block">
                      <span className="mb-1 block font-medium">
                        {t('explore.custom.headers', 'Headers (JSON)')}
                      </span>
                      <Textarea
                        value={serverForm.headers}
                        onChange={(e) => setServerForm({ ...serverForm, headers: e.target.value })}
                        className="font-mono"
                        rows={3}
                      />
                      <span className="mt-1 block text-xs text-muted-foreground">
                        {t('explore.custom.masked_hint', 'Stored values are masked; leave the mask unchanged to keep a value.')}
                      </span>
                    </label>
                  </>
                ) : (
                  <>
                    <label className="block">
                      <span className="mb-1 block font-medium">
                        {t('explore.custom.command', 'Command')} *
                      </span>
                      <Input
                        value={serverForm.command}
                        onChange={(e) => setServerForm({ ...serverForm, command: e.target.value })}
                        className="h-10 rounded-xl font-mono"
                        placeholder="node"
                      />
                    </label>
                    <label className="block">
                      <span className="mb-1 block font-medium">
                        {t('explore.custom.args', 'Args (JSON)')}
                      </span>
                      <Textarea
                        value={serverForm.args}
                        onChange={(e) => setServerForm({ ...serverForm, args: e.target.value })}
                        className="font-mono"
                        rows={2}
                      />
                    </label>
                    <label className="block">
                      <span className="mb-1 block font-medium">
                        {t('explore.custom.env', 'Environment (JSON)')}
                      </span>
                      <Textarea
                        value={serverForm.env}
                        onChange={(e) => setServerForm({ ...serverForm, env: e.target.value })}
                        className="font-mono"
                        rows={3}
                      />
                      <span className="mt-1 block text-xs text-muted-foreground">
                        {t('explore.custom.masked_hint', 'Stored values are masked; leave the mask unchanged to keep a value.')}
                      </span>
                    </label>
                  </>
                )}
                <label className="flex items-center gap-2">
                  <Switch
                    aria-label={t('explore.custom.enabled', 'Enabled')}
                    checked={serverForm.enabled}
                    onCheckedChange={(enabled) => setServerForm({ ...serverForm, enabled })}
                  />
                  <span>{t('explore.custom.enabled', 'Enabled')}</span>
                </label>
                {serverFormError && (
                  <p role="alert" className="text-destructive">{serverFormError}</p>
                )}
              </div>
              <DialogFooter className="gap-2">
                <button
                  type="button"
                  onClick={() => setServerForm(null)}
                  className="rounded-lg bg-muted px-3 py-2 text-sm font-medium"
                >
                  {t('explore.custom.cancel', 'Cancel')}
                </button>
                <button
                  type="button"
                  onClick={() => void saveServer()}
                  className="rounded-lg bg-primary px-3 py-2 text-sm font-medium text-primary-foreground"
                >
                  {editingServerId
                    ? t('explore.custom.save', 'Save')
                    : t('explore.custom.create', 'Create')}
                </button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={importOpen} onOpenChange={setImportOpen}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t('explore.import.title', 'Import skill')}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 text-sm">
            <label className="block">
              <span className="mb-1 block font-medium">
                {t('explore.import.source', 'Source')}
              </span>
              <Select value={importSource} onValueChange={setImportSource}>
                <SelectTrigger aria-label={t('explore.import.source', 'Source')}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent align="start">
                  {['openclaw-hub', 'claude-code', 'git', 'local'].map((source) => (
                    <SelectItem key={source} value={source}>
                      {t(`explore.import.sources.${source}`, source)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </label>
            <label className="block">
              <span className="mb-1 block font-medium">
                {importSource === 'git'
                  ? t('explore.import.labels.repo_url', 'Repository URL')
                  : importSource === 'local'
                    ? t('explore.import.labels.content', 'SKILL.md content')
                    : importSource === 'openclaw-hub'
                      ? t('explore.import.labels.skill_id', 'Skill ID')
                      : t('explore.import.labels.local_path', 'Local path')}
              </span>
              {importSource === 'local' ? (
                <Textarea
                  value={importValue}
                  onChange={(e) => setImportValue(e.target.value)}
                  className="font-mono"
                  rows={6}
                />
              ) : (
                <Input
                  value={importValue}
                  onChange={(e) => setImportValue(e.target.value)}
                />
              )}
            </label>
            {importError && (
              <p role="alert" className="text-destructive">{importError}</p>
            )}
          </div>
          <DialogFooter className="gap-2">
            <button
              type="button"
              onClick={() => setImportOpen(false)}
              className="rounded-lg bg-muted px-3 py-2 text-sm font-medium"
            >
              {t('explore.custom.cancel', 'Cancel')}
            </button>
            <button
              type="button"
              disabled={!importValue.trim()}
              onClick={() => void importSkill()}
              className="rounded-lg bg-primary px-3 py-2 text-sm font-medium text-primary-foreground disabled:opacity-60"
            >
              {t('explore.import.submit', 'Import')}
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AsyncConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => { if (!open) setDeleteTarget(null); }}
        title={t('explore.custom.delete_title', 'Delete custom server')}
        description={t('explore.custom.delete_desc', {
          name: deleteTarget?.entity.name[lang] ?? '',
          defaultValue: 'Delete "{{name}}"? Sessions lose it immediately and this cannot be undone.',
        })}
        cancelLabel={t('common.cancel', 'Cancel')}
        confirmLabel={t('common.delete', 'Delete')}
        errorMessage={t('explore.custom.delete_failed', 'Deletion failed. Please try again.')}
        onConfirm={async () => {
          if (!deleteTarget?.customServer) return;
          const result = await resourceClient.delete<any>(
            `/api/mcp-servers/${deleteTarget.customServer.id}`,
          );
          if (result?.success === false) {
            throw new Error(t('explore.custom.delete_failed', 'Deletion failed.'));
          }
          setSelectedKey(null);
          await reload();
        }}
      />
    </div>
  );
}
