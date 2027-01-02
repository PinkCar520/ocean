import { z } from 'zod';

/**
 * Unified extension entity: one identity, one version, one state.
 * Instruction / protocol / interface / connection / distribution are
 * forms distinguished by fields, never separate entities. Behaviour
 * semantics live in docs/specs/explore-extensions.md.
 */

export const extensionFormSchema = z.enum([
  'instruction', 'protocol', 'interface', 'connection', 'distribution',
]);
export type ExtensionForm = z.infer<typeof extensionFormSchema>;

export const extensionAccessTierSchema = z.enum(['read', 'write', 'action']);
export type ExtensionAccessTier = z.infer<typeof extensionAccessTierSchema>;

export const extensionUserStateSchema = z.enum([
  'authorized', 'unlockable', 'pending_authorization', 'needs_attention',
]);
export type ExtensionUserState = z.infer<typeof extensionUserStateSchema>;

const localizedTextSchema = z.object({
  'zh-CN': z.string().trim().min(1).max(2000),
  en: z.string().trim().min(1).max(2000),
}).strict();
export type LocalizedText = z.infer<typeof localizedTextSchema>;

export const extensionInstructionFormSchema = z.object({
  content: z.string().min(1).max(200_000),
  triggers: z.array(z.string().trim().min(1).max(120)).max(64).default([]),
  parameters: z.array(z.object({
    name: z.string().trim().min(1).max(80),
    description: localizedTextSchema.optional(),
    required: z.boolean().default(false),
  }).strict()).max(64).default([]),
  applicablePaths: z.array(z.string().trim().min(1).max(300)).max(64).default([]),
  compatibility: z.string().trim().max(500).optional(),
}).strict();
export type ExtensionInstructionForm = z.infer<typeof extensionInstructionFormSchema>;

export const extensionProtocolFormSchema = z.object({
  transport: z.enum(['streamable-http', 'sse', 'stdio']),
  endpoint: z.string().trim().min(1).max(2000).optional(),
  /** Additional named endpoints of the same entry (one identity). */
  endpoints: z.array(z.object({
    label: localizedTextSchema,
    url: z.string().trim().min(1).max(2000),
  }).strict()).max(32).default([]),
  command: z.string().trim().min(1).max(500).optional(),
  args: z.array(z.string().max(500)).max(64).default([]),
  tools: z.array(z.object({
    name: z.string().trim().min(1).max(160),
    description: localizedTextSchema.optional(),
    access: extensionAccessTierSchema.default('read'),
  }).strict()).max(512).default([]),
  approval: z.object({
    allowedTools: z.array(z.string().trim().min(1).max(160)).max(512).default([]),
    approvalTools: z.array(z.string().trim().min(1).max(160)).max(512).default([]),
    deniedTools: z.array(z.string().trim().min(1).max(160)).max(512).default([]),
  }).strict().default({ allowedTools: [], approvalTools: [], deniedTools: [] }),
}).strict().superRefine((form, ctx) => {
  if (form.transport === 'stdio' && !form.command) {
    ctx.addIssue({ code: 'custom', message: 'stdio protocol form requires command' });
  }
  if (form.transport !== 'stdio' && !form.endpoint) {
    ctx.addIssue({ code: 'custom', message: 'remote protocol form requires endpoint' });
  }
});
export type ExtensionProtocolForm = z.infer<typeof extensionProtocolFormSchema>;

export const extensionInterfaceFormSchema = z.object({
  resources: z.array(z.object({
    uri: z.string().trim().min(1).max(2000),
    title: localizedTextSchema.optional(),
  }).strict()).min(1).max(128),
  permissions: z.object({
    camera: z.boolean().default(false),
    microphone: z.boolean().default(false),
    location: z.boolean().default(false),
    clipboard: z.boolean().default(false),
    networkDomains: z.array(z.string().trim().min(1).max(300)).max(128).default([]),
  }).strict().default({
    camera: false, microphone: false, location: false, clipboard: false, networkDomains: [],
  }),
}).strict();
export type ExtensionInterfaceForm = z.infer<typeof extensionInterfaceFormSchema>;

export const extensionConnectionFormSchema = z.object({
  accountLabel: localizedTextSchema,
  authMethods: z.array(z.enum(['oauth-discovery', 'oauth-preregistered', 'token', 'none']))
    .min(1).max(4),
  scopes: z.array(z.string().trim().min(1).max(300)).max(128).default([]),
  accessTiers: z.array(extensionAccessTierSchema).min(1).max(3),
  /** Where a pasted token travels: Bearer header by default, a raw
   * named header, or a query parameter some providers require. */
  tokenPlacement: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('bearer') }).strict(),
    z.object({
      kind: z.literal('header'),
      name: z.string().trim().min(1).max(80),
    }).strict(),
    z.object({
      kind: z.literal('query'),
      name: z.string().trim().min(1).max(80),
    }).strict(),
  ]).optional(),
  revokeUrl: z.string().trim().max(2000).optional(),
}).strict();
export type ExtensionConnectionForm = z.infer<typeof extensionConnectionFormSchema>;

export const extensionDistributionFormSchema = z.object({
  source: z.enum(['preset', 'local-directory', 'remote', 'catalog']),
  packageRef: z.string().trim().min(1).max(2000),
  signature: z.string().trim().max(2000).optional(),
  changelog: localizedTextSchema.optional(),
  components: z.array(extensionFormSchema).max(5).default([]),
}).strict();
export type ExtensionDistributionForm = z.infer<typeof extensionDistributionFormSchema>;

export const extensionPermissionsSchema = z.object({
  dataScopes: z.array(z.string().trim().min(1).max(300)).max(128).default([]),
  read: z.array(z.string().trim().min(1).max(300)).max(128).default([]),
  write: z.array(z.string().trim().min(1).max(300)).max(128).default([]),
  actions: z.array(z.string().trim().min(1).max(300)).max(128).default([]),
  networkDomains: z.array(z.string().trim().min(1).max(300)).max(128).default([]),
}).strict().default({ dataScopes: [], read: [], write: [], actions: [], networkDomains: [] });
export type ExtensionPermissions = z.infer<typeof extensionPermissionsSchema>;

/**
 * Setup requirements that gate connection: pre-registered OAuth,
 * administrator approval, client review, a local companion app,
a provider-generated endpoint, a tenant-templated endpoint, or
an official local package.
 * A restricted entry reads as needs_attention until authorized;
 * it never pretends one-click connection works.
 */
export const extensionSetupSchema = z.object({
  restriction: z.enum([
    'preregistered_oauth', 'admin_approval', 'client_review', 'local_app',
    'generated_endpoint', 'tenant_endpoint', 'local_package',
  ]).optional(),
  steps: z.array(localizedTextSchema).max(12).default([]),
  note: localizedTextSchema.optional(),
}).strict();
export type ExtensionSetup = z.infer<typeof extensionSetupSchema>;

/**
 * Restrictions whose catalog endpoint is a template, generated
 * per user, self-hosted, or a local package: the entry itself
 * can never connect or inject; users connect their own URL as
 * a custom server or install the local package instead.
 */
export const TEMPLATE_RESTRICTIONS = [
  'generated_endpoint', 'tenant_endpoint', 'local_package', 'local_app',
] as const;
export function isTemplateRestriction(
  restriction: string | undefined,
): boolean {
  return (TEMPLATE_RESTRICTIONS as readonly string[])
    .includes(restriction ?? '');
}

export const extensionEntitySchema = z.object({
  /** Permanent identity key, shared by local, cloud and CLI. */
  key: z.string().trim().regex(/^[a-z0-9][a-z0-9._-]{1,127}$/),
  name: localizedTextSchema,
  summary: localizedTextSchema,
  icon: z.string().trim().max(500).optional(),
  publisher: z.string().trim().min(1).max(200),
  verified: z.boolean().default(false),
  homepage: z.string().trim().max(2000).optional(),
  license: z.string().trim().max(120).optional(),
  keywords: z.array(z.string().trim().min(1).max(80)).max(64).default([]),
  purpose: localizedTextSchema,
  /** Long-form detail description; falls back to purpose in UI. */
  description: localizedTextSchema.optional(),
  /** Example prompts shown on the detail page; clicking one opens
   * a new session with the prompt prefilled, never auto-sent. */
  examples: z.array(localizedTextSchema).max(12).default([]),
  setup: extensionSetupSchema.optional(),
  scenarios: z.array(localizedTextSchema).max(32).default([]),
  limitations: localizedTextSchema.optional(),
  version: z.string().trim().min(1).max(80),
  category: z.string().trim().max(120).optional(),
  /** Multi-axis classification facets; counts are computed from
   * the live catalog, never stored. */
  facets: z.object({
    object: z.array(z.string().trim().min(1).max(80)).max(32).default([]),
    department: z.array(z.string().trim().min(1).max(80)).max(32).default([]),
    industry: z.array(z.string().trim().min(1).max(80)).max(32).default([]),
    life: z.array(z.string().trim().min(1).max(80)).max(32).default([]),
    subject: z.array(z.string().trim().min(1).max(80)).max(32).default([]),
    type: z.array(z.string().trim().min(1).max(80)).max(32).default([]),
  }).strict().optional(),
  tags: z.array(z.string().trim().min(1).max(80)).max(64).default([]),
  screenshots: z.array(z.string().trim().min(1).max(2000)).max(16).default([]),
  rating: z.number().min(0).max(5).optional(),
  installCount: z.number().int().nonnegative().default(0),
  /** Catalog layer: official presets carry the verified badge;
   * community entries synced from the public registry never do. */
  catalogTier: z.enum(['official', 'community']).optional(),
  /** Last endpoint probe result for catalog entries. */
  health: z.enum(['online', 'degraded', 'offline', 'unknown']).optional(),
  lastCheckedAt: z.string().datetime().optional(),
  permissions: extensionPermissionsSchema,
  forms: z.object({
    instruction: extensionInstructionFormSchema.optional(),
    protocol: extensionProtocolFormSchema.optional(),
    interface: extensionInterfaceFormSchema.optional(),
    connection: extensionConnectionFormSchema.optional(),
    distribution: extensionDistributionFormSchema.optional(),
  }).strict(),
  updatedAt: z.string().datetime(),
}).strict().superRefine((entity, ctx) => {
  if (Object.keys(entity.forms).length === 0) {
    ctx.addIssue({ code: 'custom', message: 'extension entity requires at least one form' });
  }
});
export type ExtensionEntity = z.infer<typeof extensionEntitySchema>;

export function extensionFormsOf(entity: ExtensionEntity): ExtensionForm[] {
  return extensionFormSchema.options.filter((form) => entity.forms[form] !== undefined);
}

export const extensionGrantSchema = z.object({
  extensionKey: z.string().trim().min(1).max(128),
  userId: z.string().trim().min(1).max(200),
  accountLabel: z.string().trim().max(300).optional(),
  accessTier: extensionAccessTierSchema,
  scopes: z.array(z.string().trim().min(1).max(300)).max(128).default([]),
  status: z.enum(['active', 'expired', 'revoked', 'failed']),
  failureReason: z.string().trim().max(1000).optional(),
  expiresAt: z.string().datetime().optional(),
  grantedAt: z.string().datetime(),
  revokedAt: z.string().datetime().optional(),
}).strict();
export type ExtensionGrant = z.infer<typeof extensionGrantSchema>;

export const extensionInstallStateSchema = z.object({
  extensionKey: z.string().trim().min(1).max(128),
  installedVersion: z.string().trim().min(1).max(80).optional(),
  enabled: z.boolean().default(true),
  health: z.enum(['online', 'degraded', 'offline', 'unknown']).default('unknown'),
  lastCheckedAt: z.string().datetime().optional(),
  syncState: z.enum(['synced', 'pending', 'conflict', 'offline']).default('synced'),
}).strict();
export type ExtensionInstallState = z.infer<typeof extensionInstallStateSchema>;

/**
 * Single state derivation for every surface. A broken or expired grant
 * is needs_attention with a recovery path, never silently unlockable.
 */
export function deriveExtensionUserState(input: {
  entity: ExtensionEntity;
  grant?: ExtensionGrant;
  install?: ExtensionInstallState;
  now?: Date;
}): { state: ExtensionUserState; reason?: string } {
  const { entity, grant, install } = input;
  const now = input.now ?? new Date();
  if (install && !install.enabled) {
    return { state: 'needs_attention', reason: 'disabled' };
  }
  if (install?.syncState === 'conflict') {
    return { state: 'needs_attention', reason: 'sync_conflict' };
  }
  if (grant?.status === 'failed') {
    return { state: 'needs_attention', reason: grant.failureReason ?? 'connection_failed' };
  }
  if (grant?.status === 'expired'
    || (grant?.status === 'active' && grant.expiresAt && new Date(grant.expiresAt) <= now)) {
    return { state: 'needs_attention', reason: 'authorization_expired' };
  }
  if (grant?.status === 'active') return { state: 'authorized' };
  if (entity.setup?.restriction) {
    return { state: 'needs_attention', reason: entity.setup.restriction };
  }
  if (entity.forms.connection) return { state: 'pending_authorization' };
  return { state: 'unlockable' };
}

/** Tools visible at a granted tier; read tier never exposes write tools. */
export function toolsForAccessTier(
  entity: ExtensionEntity,
  tier: ExtensionAccessTier,
): string[] {
  const tools = entity.forms.protocol?.tools ?? [];
  const rank: Record<ExtensionAccessTier, number> = { read: 0, write: 1, action: 2 };
  const denied = new Set(entity.forms.protocol?.approval.deniedTools ?? []);
  return tools
    .filter((tool) => rank[tool.access] <= rank[tier] && !denied.has(tool.name))
    .map((tool) => tool.name);
}
