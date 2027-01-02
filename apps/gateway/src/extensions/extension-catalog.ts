import {
  extensionEntitySchema,
  type ExtensionEntity,
} from '@ocean/contracts';

/**
 * Preset catalog entries. Presets are plain catalog data: they flow
 * through the same unified entity, grant and state path as every
 * other entry, with no per-entry code path. Endpoints are the
 * service providers' official remote MCP endpoints.
 */

const updatedAt = '2027-01-02T00:00:00.000Z';

function preset(input: unknown): ExtensionEntity {
  return extensionEntitySchema.parse(input);
}

function remotePreset(input: {
  key: string;
  name: string;
  summaryZh: string;
  summaryEn: string;
  publisher: string;
  endpoint: string;
  endpoints?: Array<{ label: { 'zh-CN': string; en: string }; url: string }>;
  authMethods: Array<'oauth-discovery' | 'oauth-preregistered' | 'token'>;
  category: string;
  keywords: string[];
  read: string[];
  write: string[];
}): ExtensionEntity {
  return preset({
    key: input.key,
    name: { 'zh-CN': input.name, en: input.name },
    summary: { 'zh-CN': input.summaryZh, en: input.summaryEn },
    publisher: input.publisher,
    verified: true,
    keywords: input.keywords,
    purpose: { 'zh-CN': input.summaryZh, en: input.summaryEn },
    version: '1.0.0',
    category: input.category,
    permissions: {
      dataScopes: input.read,
      read: input.read,
      write: input.write,
      actions: [],
      networkDomains: [new URL(input.endpoint).hostname],
    },
    forms: {
      protocol: {
        transport: 'streamable-http',
        endpoint: input.endpoint,
        endpoints: input.endpoints ?? [],
        tools: [],
        approval: { allowedTools: [], approvalTools: [], deniedTools: [] },
      },
      connection: {
        accountLabel: {
          'zh-CN': `${input.name} 账号`,
          en: `${input.name} account`,
        },
        authMethods: input.authMethods,
        scopes: [],
        accessTiers: ['read', 'write', 'action'],
      },
      distribution: {
        source: 'preset',
        packageRef: input.key,
        components: ['protocol', 'connection'],
      },
    },
    updatedAt,
  });
}

export const PRESET_EXTENSIONS: ExtensionEntity[] = [
  remotePreset({
    key: 'official.github',
    name: 'GitHub',
    summaryZh: '仓库、议题与拉取请求',
    summaryEn: 'Repositories, issues and pull requests',
    publisher: 'GitHub',
    endpoint: 'https://api.githubcopilot.com/mcp/',
    authMethods: ['oauth-discovery', 'token'],
    category: 'code',
    keywords: ['git', 'repository', 'issue', 'pull request'],
    read: ['repositories', 'issues', 'pull requests'],
    write: ['issues', 'pull requests', 'comments'],
  }),
  remotePreset({
    key: 'official.linear',
    name: 'Linear',
    summaryZh: '议题、项目与周期',
    summaryEn: 'Issues, projects and cycles',
    publisher: 'Linear',
    endpoint: 'https://mcp.linear.app/mcp',
    endpoints: [{
      label: { 'zh-CN': '只读', en: 'Read only' },
      url: 'https://mcp.linear.app/mcp/readonly',
    }],
    authMethods: ['oauth-discovery', 'token'],
    category: 'work',
    keywords: ['issue', 'project', 'planning'],
    read: ['issues', 'projects'],
    write: ['issues', 'comments'],
  }),
  remotePreset({
    key: 'official.notion',
    name: 'Notion',
    summaryZh: '页面、数据库与文档',
    summaryEn: 'Pages, databases and documents',
    publisher: 'Notion',
    endpoint: 'https://mcp.notion.com/mcp',
    authMethods: ['oauth-discovery', 'token'],
    category: 'work',
    keywords: ['docs', 'wiki', 'database', 'notes'],
    read: ['pages', 'databases'],
    write: ['pages', 'database rows'],
  }),
  remotePreset({
    key: 'official.atlassian',
    name: 'Atlassian',
    summaryZh: '议题、文档与服务台',
    summaryEn: 'Issues, documents and service desk',
    publisher: 'Atlassian',
    endpoint: 'https://mcp.atlassian.com/v2/mcp',
    authMethods: ['oauth-discovery', 'token'],
    category: 'work',
    keywords: ['issue', 'wiki', 'service desk'],
    read: ['issues', 'pages'],
    write: ['issues', 'pages', 'comments'],
  }),
  remotePreset({
    key: 'official.sentry',
    name: 'Sentry',
    summaryZh: '错误、事件与性能问题',
    summaryEn: 'Errors, events and performance issues',
    publisher: 'Sentry',
    endpoint: 'https://mcp.sentry.dev/mcp',
    authMethods: ['oauth-discovery'],
    category: 'code',
    keywords: ['error', 'monitoring', 'crash'],
    read: ['issues', 'events'],
    write: ['issue status'],
  }),
  remotePreset({
    key: 'official.google-workspace',
    name: 'Google Workspace',
    summaryZh: '邮件、云盘、文档、表格、日历与任务',
    summaryEn: 'Mail, drive, docs, sheets, calendar and tasks',
    publisher: 'Google',
    endpoint: 'https://gmailmcp.googleapis.com/mcp/v1',
    endpoints: [
      { label: { 'zh-CN': '邮件', en: 'Mail' }, url: 'https://gmailmcp.googleapis.com/mcp/v1' },
      { label: { 'zh-CN': '云盘', en: 'Drive' }, url: 'https://drivemcp.googleapis.com/mcp/v1' },
      { label: { 'zh-CN': '文档', en: 'Docs' }, url: 'https://docsmcp.googleapis.com/mcp/v1' },
      { label: { 'zh-CN': '表格', en: 'Sheets' }, url: 'https://sheetsmcp.googleapis.com/mcp/v1' },
      { label: { 'zh-CN': '演示', en: 'Slides' }, url: 'https://slidesmcp.googleapis.com/mcp/v1' },
      { label: { 'zh-CN': '日历', en: 'Calendar' }, url: 'https://calendarmcp.googleapis.com/mcp/v1' },
      { label: { 'zh-CN': '聊天', en: 'Chat' }, url: 'https://chatmcp.googleapis.com/mcp/v1' },
      { label: { 'zh-CN': '任务', en: 'Tasks' }, url: 'https://tasksmcp.googleapis.com/mcp/v1' },
      { label: { 'zh-CN': '联系人', en: 'People' }, url: 'https://people.googleapis.com/mcp/v1' },
    ],
    authMethods: ['oauth-preregistered'],
    category: 'work',
    keywords: ['mail', 'drive', 'docs', 'calendar'],
    read: ['mail', 'files', 'documents', 'calendar'],
    write: ['mail drafts', 'documents', 'calendar events'],
  }),
  remotePreset({
    key: 'official.gitlab',
    name: 'GitLab',
    summaryZh: '仓库、议题与合并请求（实例端点可配置）',
    summaryEn: 'Repositories, issues and merge requests (instance endpoint configurable)',
    publisher: 'GitLab',
    endpoint: 'https://gitlab.com/api/v4/mcp',
    authMethods: ['oauth-discovery', 'token'],
    category: 'code',
    keywords: ['git', 'repository', 'merge request'],
    read: ['projects', 'issues', 'merge requests'],
    write: ['issues', 'merge requests', 'comments'],
  }),
];

export function presetByKey(key: string): ExtensionEntity | undefined {
  return PRESET_EXTENSIONS.find((entry) => entry.key === key);
}
