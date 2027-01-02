import {
  extensionEntitySchema,
  type ExtensionEntity,
} from '@ocean/contracts';

/**
 * Preset catalog entries. Presets are plain catalog data: they flow
 * through the same unified entity, grant and state path as every
 * other entry, with no per-entry code path. Endpoints and auth
 * methods are the service providers' official remote MCP surface;
 * entries gated by pre-registration, administrator approval or
 * client review carry setup steps and read as needs_attention
 * until authorized, never as one-click connectable.
 */

const updatedAt = '2027-01-02T00:00:00.000Z';

type Localized = { 'zh-CN': string; en: string };
const L = (zh: string, en: string): Localized => ({ 'zh-CN': zh, en });

function preset(input: unknown): ExtensionEntity {
  return extensionEntitySchema.parse(input);
}

interface RemotePresetInput {
  key: string;
  name: string;
  nameEn?: string;
  summary: Localized;
  description: Localized;
  examples: Localized[];
  publisher: string;
  homepage: string;
  endpoint: string;
  endpoints?: Array<{ label: Localized; url: string }>;
  authMethods: Array<'oauth-discovery' | 'oauth-preregistered' | 'token' | 'none'>;
  category: string;
  keywords: string[];
  read: string[];
  write: string[];
  actions?: string[];
  setup?: {
    restriction?: 'preregistered_oauth' | 'admin_approval'
      | 'client_review' | 'local_app';
    steps: Localized[];
    note?: Localized;
  };
}

function remotePreset(input: RemotePresetInput): ExtensionEntity {
  return preset({
    key: input.key,
    name: L(input.name, input.nameEn ?? input.name),
    summary: input.summary,
    publisher: input.publisher,
    verified: true,
    homepage: input.homepage,
    keywords: input.keywords,
    purpose: input.summary,
    description: input.description,
    examples: input.examples,
    setup: input.setup,
    version: '1.0.0',
    category: input.category,
    permissions: {
      dataScopes: input.read,
      read: input.read,
      write: input.write,
      actions: input.actions ?? [],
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
        accountLabel: L(`${input.name} 账号`, `${input.name} account`),
        authMethods: input.authMethods,
        scopes: [],
        accessTiers: [
          'read',
          ...(input.write.length > 0 ? ['write' as const] : []),
          ...((input.actions?.length ?? 0) > 0 ? ['action' as const] : []),
        ],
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

const preregisteredSteps = (name: string): Localized[] => [
  L(`在 ${name} 开发者控制台创建应用，登记本部署的授权回调地址，取得客户端标识与密钥。`,
    `Create an app in the ${name} developer console, register this deployment's authorization callback, and obtain the client ID and secret.`),
  L('管理员把客户端写入部署环境变量 OCEAN_MCP_OAUTH_SERVERS（JSON 对象，以本条目 key 为键，每项含 serverUrl（须与本页端点逐字一致）、authorizationUrl、tokenUrl、redirectUri（本部署 /api/mcp-oauth/callback）、clientId、clientSecret）后，回到本页点「连接」完成授权。',
    'After an administrator writes the client into the OCEAN_MCP_OAUTH_SERVERS deployment variable (JSON object keyed by this entry key; each item has serverUrl (must match the endpoint on this page exactly), authorizationUrl, tokenUrl, redirectUri (the deployment /api/mcp-oauth/callback), clientId, clientSecret), return here and choose Connect to authorize.'),
];

const tokenSteps = (what: Localized): Localized[] => [
  what,
  L('在本页选择访问级别，粘贴令牌后点「用令牌连接」。令牌加密存储，界面只显示末四位。',
    'Choose an access level on this page, paste the token, and connect. Tokens are stored encrypted; only the last four characters are shown.'),
];

function googlePreset(input: {
  key: string; name: string; summary: Localized; description: Localized;
  examples: Localized[]; endpoint: string; keywords: string[];
  read: string[]; write: string[];
}): ExtensionEntity {
  return remotePreset({
    ...input,
    publisher: 'Google',
    homepage: 'https://developers.google.com/workspace',
    authMethods: ['oauth-preregistered'],
    category: 'work',
    setup: {
      restriction: 'preregistered_oauth',
      note: L('每个产品是独立条目、独立授权；九个产品共用同一个自建云项目与授权客户端。',
        'Each product is its own entry with its own authorization; all nine share one self-managed cloud project and OAuth client.'),
      steps: [
        L('自建云项目，启用对应产品接口与协议服务，在同一项目创建授权客户端。',
          'Create your own cloud project, enable the product API and its protocol service, and create an OAuth client in the same project.'),
        L('管理员把客户端写入部署环境变量 OCEAN_MCP_OAUTH_SERVERS（JSON 对象，以本条目 key 为键，每项含 serverUrl（须与本页端点逐字一致）、authorizationUrl、tokenUrl、redirectUri（本部署 /api/mcp-oauth/callback）、clientId、clientSecret）后，回到本页点「连接」完成授权。',
          'After an administrator writes the client into the OCEAN_MCP_OAUTH_SERVERS deployment variable (JSON object keyed by this entry key; each item has serverUrl (must match the endpoint on this page exactly), authorizationUrl, tokenUrl, redirectUri (the deployment /api/mcp-oauth/callback), clientId, clientSecret), return here and choose Connect to authorize.'),
      ],
    },
  });
}

export const PRESET_EXTENSIONS: ExtensionEntity[] = [
  remotePreset({
    key: 'official.github',
    name: 'GitHub',
    summary: L('仓库、议题与拉取请求', 'Repositories, issues and pull requests'),
    description: L('连接 GitHub 账号后，可在会话中查看仓库、议题与拉取请求，审查变更、排查持续集成失败，并按授权级别创建议题与评论。',
      'Connect your GitHub account to inspect repositories, issues and pull requests in sessions, review changes, debug CI failures, and create issues and comments within your granted access level.'),
    examples: [
      L('解释这个仓库的鉴权方式：组件、请求流与凭据处理。',
        'Explain this repo\'s authentication: components, request flow, and how credentials are handled.'),
      L('像资深审查者一样总结这个拉取请求：改了什么、风险在哪、缺哪些测试。',
        'Summarize this pull request like a senior reviewer: what changed, what could break, and what tests are missing.'),
      L('把最近 7 天的提交与合并整理成进展汇报：已交付、风险与下一步。',
        'Turn the last 7 days of commits and merged PRs into a stakeholder update: shipped work, risks, and next steps.'),
    ],
    publisher: 'GitHub',
    homepage: 'https://github.com',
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
    summary: L('议题、项目与周期', 'Issues, projects and cycles'),
    description: L('连接 Linear 后，可在会话中查询与更新议题、项目和周期，按授权级别创建议题与评论；只读级别走只读端点。',
      'Connect Linear to query and update issues, projects and cycles in sessions, and create issues and comments within your granted level; the read-only level uses the read-only endpoint.'),
    examples: [
      L('列出我本周负责且未完成的议题，按优先级排序。',
        'List my unfinished issues for this week, sorted by priority.'),
      L('把这个需求拆成议题并建到当前周期。',
        'Break this requirement into issues and add them to the current cycle.'),
    ],
    publisher: 'Linear',
    homepage: 'https://linear.app',
    endpoint: 'https://mcp.linear.app/mcp',
    endpoints: [{ label: L('只读', 'Read only'), url: 'https://mcp.linear.app/mcp/readonly' }],
    authMethods: ['oauth-discovery', 'token'],
    category: 'work',
    keywords: ['issue', 'project', 'planning'],
    read: ['issues', 'projects'],
    write: ['issues', 'comments'],
  }),
  remotePreset({
    key: 'official.notion',
    name: 'Notion',
    summary: L('页面、数据库与文档', 'Pages, databases and documents'),
    description: L('连接 Notion 后，可在会话中搜索页面与数据库、读取文档，并按授权级别创建与更新页面和数据库行。',
      'Connect Notion to search pages and databases, read documents, and create or update pages and database rows within your granted level.'),
    examples: [
      L('在知识库里找上周的会议纪要并总结待办。',
        'Find last week\'s meeting notes in the wiki and summarize the action items.'),
      L('把这段结论写进项目页面。',
        'Write this conclusion into the project page.'),
    ],
    publisher: 'Notion',
    homepage: 'https://www.notion.com',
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
    summary: L('议题、文档与服务台', 'Issues, documents and service desk'),
    description: L('一个端点覆盖议题、文档、服务台与代码评审：连接后可在会话中查询与更新工单和页面，按授权级别评论与流转状态。调用消耗服务方额度。',
      'One endpoint covers issues, documents, service desk and code review: query and update tickets and pages in sessions, comment and transition within your granted level. Calls consume provider credits.'),
    examples: [
      L('查我名下未关闭的工单，挑出超期的。',
        'Show my open tickets and flag the overdue ones.'),
      L('把这次故障复盘写成文档页并关联工单。',
        'Write this incident review as a document page and link the ticket.'),
    ],
    publisher: 'Atlassian',
    homepage: 'https://www.atlassian.com',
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
    summary: L('错误、事件与性能问题', 'Errors, events and performance issues'),
    description: L('连接 Sentry 后，可在会话中查看错误与事件、定位堆栈，并按授权级别更新问题状态。全部连接走授权登录。',
      'Connect Sentry to inspect errors and events, trace stack traces, and update issue status within your granted level. All connections use sign-in authorization.'),
    examples: [
      L('最近 24 小时新增的错误有哪些，按影响用户数排序。',
        'Which errors are new in the last 24 hours, sorted by affected users?'),
      L('分析这个堆栈最可能的根因。',
        'Analyze the most likely root cause of this stack trace.'),
    ],
    publisher: 'Sentry',
    homepage: 'https://sentry.io',
    endpoint: 'https://mcp.sentry.dev/mcp',
    authMethods: ['oauth-discovery'],
    category: 'code',
    keywords: ['error', 'monitoring', 'crash'],
    read: ['issues', 'events'],
    write: ['issue status'],
  }),
  remotePreset({
    key: 'official.gitlab',
    name: 'GitLab',
    summary: L('仓库、议题与合并请求（实例端点可配置）',
      'Repositories, issues and merge requests (instance endpoint configurable)'),
    description: L('协议服务内置于 GitLab 实例。连接后可在会话中查看项目、议题与合并请求，按授权级别评论与更新。自建实例需其版本带官方端点，端点可在自定义服务器中改指实例地址。',
      'The protocol service is built into GitLab instances. Query projects, issues and merge requests in sessions and comment or update within your granted level. Self-hosted instances need a version carrying the official endpoint; point a custom server at your instance if needed.'),
    examples: [
      L('列出这个项目待评审的合并请求。',
        'List merge requests awaiting review in this project.'),
      L('总结这个合并请求的变更与流水线状态。',
        'Summarize this merge request\'s changes and pipeline status.'),
    ],
    publisher: 'GitLab',
    homepage: 'https://gitlab.com',
    endpoint: 'https://gitlab.com/api/v4/mcp',
    authMethods: ['oauth-discovery', 'token'],
    category: 'code',
    keywords: ['git', 'repository', 'merge request'],
    read: ['projects', 'issues', 'merge requests'],
    write: ['issues', 'merge requests', 'comments'],
  }),

  // Google Workspace: nine products, nine entries, one identity each.
  googlePreset({
    key: 'official.google-gmail', name: 'Gmail',
    summary: L('搜索、阅读与起草邮件', 'Search, read and draft email'),
    description: L('连接 Gmail 后，可在会话中搜索与阅读邮件、总结长线程，并按授权级别起草回复。',
      'Connect Gmail to search and read mail, summarize long threads, and draft replies within your granted level.'),
    examples: [
      L('总结今天未读邮件里需要我回复的。',
        'Summarize today\'s unread mail that needs my reply.'),
      L('给这封邮件起草一封简短回复。', 'Draft a short reply to this email.'),
    ],
    endpoint: 'https://gmailmcp.googleapis.com/mcp/v1',
    keywords: ['mail', 'email', 'inbox'],
    read: ['mail'], write: ['mail drafts'],
  }),
  googlePreset({
    key: 'official.google-drive', name: 'Google Drive',
    summary: L('搜索、读取与上传文件', 'Search, read and upload files'),
    description: L('连接云盘后，可在会话中搜索与读取文件，并按授权级别上传与整理。',
      'Connect Drive to search and read files in sessions, and upload or organize within your granted level.'),
    examples: [
      L('找上季度预算表并总结关键数字。',
        'Find last quarter\'s budget sheet and summarize the key numbers.'),
    ],
    endpoint: 'https://drivemcp.googleapis.com/mcp/v1',
    keywords: ['drive', 'files', 'documents'],
    read: ['files'], write: ['files'],
  }),
  googlePreset({
    key: 'official.google-docs', name: 'Google Docs',
    summary: L('读取与编辑文档', 'Read and edit documents'),
    description: L('连接文档后，可在会话中读取、创建与编辑文档。',
      'Connect Docs to read, create and edit documents in sessions.'),
    examples: [L('把这份草稿改成正式公文语气。', 'Rewrite this draft in a formal tone.')],
    endpoint: 'https://docsmcp.googleapis.com/mcp/v1',
    keywords: ['docs', 'documents', 'writing'],
    read: ['documents'], write: ['documents'],
  }),
  googlePreset({
    key: 'official.google-sheets', name: 'Google Sheets',
    summary: L('读取、分析与更新表格', 'Read, analyze and update spreadsheets'),
    description: L('连接表格后，可在会话中读取数据、做分析，并按授权级别更新单元格。',
      'Connect Sheets to read data, analyze it, and update cells within your granted level.'),
    examples: [L('按月份汇总这张表的收入并指出异常。',
      'Aggregate this sheet\'s revenue by month and flag anomalies.')],
    endpoint: 'https://sheetsmcp.googleapis.com/mcp/v1',
    keywords: ['sheets', 'spreadsheet', 'data'],
    read: ['spreadsheets'], write: ['spreadsheets'],
  }),
  googlePreset({
    key: 'official.google-slides', name: 'Google Slides',
    summary: L('读取与编辑演示', 'Read and edit presentations'),
    description: L('连接演示后，可在会话中读取与编辑幻灯片内容。',
      'Connect Slides to read and edit presentation content in sessions.'),
    examples: [L('把这份提纲做成十页演示的逐页文案。',
      'Turn this outline into slide-by-slide copy for ten slides.')],
    endpoint: 'https://slidesmcp.googleapis.com/mcp/v1',
    keywords: ['slides', 'presentation'],
    read: ['presentations'], write: ['presentations'],
  }),
  googlePreset({
    key: 'official.google-calendar', name: 'Google Calendar',
    summary: L('查看与安排日程', 'View and schedule events'),
    description: L('连接日历后，可在会话中查看日程、找空档，并按授权级别创建与改期事件。',
      'Connect Calendar to view schedules, find openings, and create or move events within your granted level.'),
    examples: [L('我明天下午有哪些会，之间有空档吗？',
      'What meetings do I have tomorrow afternoon, and where are the gaps?')],
    endpoint: 'https://calendarmcp.googleapis.com/mcp/v1',
    keywords: ['calendar', 'schedule', 'events'],
    read: ['calendar events'], write: ['calendar events'],
  }),
  googlePreset({
    key: 'official.google-chat', name: 'Google Chat',
    summary: L('阅读与发送聊天消息', 'Read and send chat messages'),
    description: L('连接聊天后，可在会话中阅读空间消息并按授权级别发送。',
      'Connect Chat to read space messages and send within your granted level.'),
    examples: [L('总结项目空间今天的讨论结论。',
      'Summarize today\'s decisions in the project space.')],
    endpoint: 'https://chatmcp.googleapis.com/mcp/v1',
    keywords: ['chat', 'messages', 'spaces'],
    read: ['messages'], write: ['messages'],
  }),
  googlePreset({
    key: 'official.google-tasks', name: 'Google Tasks',
    summary: L('查看与管理任务', 'View and manage tasks'),
    description: L('连接任务后，可在会话中查看、创建与完成任务。',
      'Connect Tasks to view, create and complete tasks in sessions.'),
    examples: [L('把这段计划拆成任务并排上日期。',
      'Break this plan into tasks with dates.')],
    endpoint: 'https://tasksmcp.googleapis.com/mcp/v1',
    keywords: ['tasks', 'todo'],
    read: ['tasks'], write: ['tasks'],
  }),
  googlePreset({
    key: 'official.google-people', name: 'Google People',
    summary: L('查找联系人', 'Look up contacts'),
    description: L('连接联系人后，可在会话中按姓名查找联系方式。',
      'Connect People to look up contact details by name in sessions.'),
    examples: [L('找一下财务对接人的邮箱。',
      'Find the finance contact\'s email address.')],
    endpoint: 'https://people.googleapis.com/mcp/v1',
    keywords: ['people', 'contacts'],
    read: ['contacts'], write: [],
  }),

  remotePreset({
    key: 'official.canva',
    name: 'Canva',
    summary: L('创建、搜索与导出设计', 'Create, search and export designs'),
    description: L('连接 Canva 后，可在会话中搜索模板、创建与导出设计。部分功能需要付费套餐。接入走预注册授权应用。',
      'Connect Canva to search templates and create or export designs in sessions. Some features need a paid plan. Access uses a pre-registered OAuth app.'),
    examples: [L('用品牌模板做一张活动海报并导出。',
      'Make an event poster from the brand template and export it.')],
    publisher: 'Canva',
    homepage: 'https://www.canva.com',
    endpoint: 'https://api.canva.com/connect/v1/mcp',
    authMethods: ['oauth-preregistered'],
    category: 'design',
    keywords: ['design', 'poster', 'template'],
    read: ['designs', 'templates'],
    write: ['designs', 'exports'],
    setup: { restriction: 'preregistered_oauth', steps: preregisteredSteps('Canva') },
  }),
  remotePreset({
    key: 'official.supabase',
    name: 'Supabase',
    summary: L('数据库、鉴权与存储管理', 'Database, auth and storage management'),
    description: L('连接 Supabase 后，可在会话中查看项目与表结构、执行查询，并按授权级别改结构与数据。授权按组织授予。',
      'Connect Supabase to inspect projects and schemas, run queries, and change structure or data within your granted level. Authorization is granted per organization.'),
    examples: [
      L('列出这个项目有哪些表和行数。', 'List this project\'s tables and row counts.'),
      L('给订单表加一个状态索引。', 'Add a status index to the orders table.'),
    ],
    publisher: 'Supabase',
    homepage: 'https://supabase.com',
    endpoint: 'https://mcp.supabase.com/mcp',
    authMethods: ['oauth-discovery', 'token'],
    category: 'data',
    keywords: ['database', 'postgres', 'auth', 'storage'],
    read: ['projects', 'schema', 'rows'],
    write: ['schema', 'rows'],
  }),
  remotePreset({
    key: 'official.airtable',
    name: 'Airtable',
    summary: L('读取与更新多维表格', 'Read and update bases and records'),
    description: L('连接 Airtable 后，可在会话中查询基地与记录，并按授权级别新增与更新记录。',
      'Connect Airtable to query bases and records and add or update records within your granted level.'),
    examples: [L('把客户表里本月新增的记录汇总给我。',
      'Summarize this month\'s new records in the customers base.')],
    publisher: 'Airtable',
    homepage: 'https://airtable.com',
    endpoint: 'https://mcp.airtable.com/mcp',
    authMethods: ['oauth-discovery', 'token'],
    category: 'data',
    keywords: ['database', 'records', 'spreadsheet'],
    read: ['bases', 'records'],
    write: ['records'],
  }),
  remotePreset({
    key: 'official.square',
    name: 'Square',
    summary: L('订单、商品与客户（生产数据）', 'Orders, catalog and customers (production data)'),
    description: L('连接 Square 后，可在会话中查询订单、商品与客户。远程服务只访问生产数据；客户端回调域名需在服务方名单内，未批准前连接会被拒。',
      'Connect Square to query orders, catalog and customers. The remote service accesses production data only; the client callback hostname must be on the provider allowlist, and connections are refused until approved.'),
    examples: [L('汇总本周订单额并对比上周。',
      'Total this week\'s orders and compare with last week.')],
    publisher: 'Square',
    homepage: 'https://squareup.com',
    endpoint: 'https://mcp.squareup.com/mcp',
    authMethods: ['oauth-discovery'],
    category: 'finance',
    keywords: ['orders', 'payments', 'catalog'],
    read: ['orders', 'catalog', 'customers'],
    write: ['catalog', 'customers'],
    setup: {
      restriction: 'client_review',
      steps: [
        L('向服务方提交客户端名单申请，登记本部署的授权回调域名。',
          'Submit the provider allowlist request registering this deployment\'s authorization callback hostname.'),
        L('批准后回到本页点「连接」完成授权；未批准时连接会被服务方拒绝。',
          'After approval, return here and choose Connect; before approval the provider refuses the connection.'),
      ],
    },
  }),
  remotePreset({
    key: 'official.paypal',
    name: 'PayPal',
    summary: L('订单、发票与付款查询', 'Orders, invoices and payment lookup'),
    description: L('连接 PayPal 后，可在会话中查询订单与发票。接入用开发者控制台的应用凭据换取令牌后粘贴连接。',
      'Connect PayPal to look up orders and invoices in sessions. Access uses app credentials from the developer dashboard exchanged for a token you paste here.'),
    examples: [L('查这笔订单的付款状态。', 'Check the payment status of this order.')],
    publisher: 'PayPal',
    homepage: 'https://www.paypal.com',
    endpoint: 'https://mcp.paypal.com/http',
    authMethods: ['token'],
    category: 'finance',
    keywords: ['payments', 'orders', 'invoices'],
    read: ['orders', 'invoices'],
    write: ['invoices'],
    actions: ['payments'],
    setup: {
      steps: [
        ...tokenSteps(L('在开发者控制台创建应用，用其客户端标识与密钥换取访问令牌。',
          'Create an app in the developer dashboard and exchange its client ID and secret for an access token.')),
        L('该令牌约 8 小时过期；过期后工具调用会失败，回到本页撤销并用新令牌重连。',
          'This token expires in about 8 hours; after expiry tool calls fail — return here, revoke, and reconnect with a fresh token.'),
      ],
    },
  }),
  remotePreset({
    key: 'official.stripe',
    name: 'Stripe',
    summary: L('客户、付款与订阅', 'Customers, payments and subscriptions'),
    description: L('连接 Stripe 后，可在会话中查询客户、付款与订阅。接入用受限权限的代理接口密钥粘贴连接，不接受全权限密钥。',
      'Connect Stripe to query customers, payments and subscriptions in sessions. Access uses a restricted agent API key pasted here; full-access keys are not accepted.'),
    examples: [L('这个月失败的付款有哪些，原因分布如何？',
      'Which payments failed this month, and how do the reasons break down?')],
    publisher: 'Stripe',
    homepage: 'https://stripe.com',
    endpoint: 'https://mcp.stripe.com',
    authMethods: ['token'],
    category: 'finance',
    keywords: ['payments', 'billing', 'subscriptions'],
    read: ['customers', 'payments', 'subscriptions'],
    write: ['customers', 'invoices'],
    actions: ['refunds'],
    setup: {
      steps: tokenSteps(L('在控制台创建受限权限的代理接口密钥，只勾选需要的资源。',
        'Create a restricted agent API key in the dashboard, selecting only the resources you need.')),
    },
  }),
  remotePreset({
    key: 'official.cloudflare',
    name: 'Cloudflare',
    summary: L('域名、边缘与开发平台', 'Domains, edge and developer platform'),
    description: L('连接 Cloudflare 后，可在会话中查询与管理域名、边缘配置与开发平台资源。接入用接口令牌粘贴连接，令牌权限决定可达范围。',
      'Connect Cloudflare to query and manage domains, edge configuration and developer platform resources. Access uses an API token pasted here; the token\'s permissions bound the reach.'),
    examples: [L('列出这个域名当前的解析记录。',
      'List the current DNS records for this domain.')],
    publisher: 'Cloudflare',
    homepage: 'https://www.cloudflare.com',
    endpoint: 'https://mcp.cloudflare.com/mcp',
    authMethods: ['token'],
    category: 'infra',
    keywords: ['dns', 'edge', 'workers', 'cdn'],
    read: ['zones', 'dns records', 'workers'],
    write: ['dns records', 'workers'],
    setup: {
      steps: tokenSteps(L('在控制台创建接口令牌，按最小权限勾选账号与区域资源。',
        'Create an API token in the dashboard with least-privilege account and zone permissions.')),
    },
  }),
  remotePreset({
    key: 'official.asana',
    name: 'Asana',
    summary: L('任务、项目与目标', 'Tasks, projects and goals'),
    description: L('连接 Asana 后，可在会话中查询与更新任务和项目。接入走预注册授权应用；授权即全工具，仍受你自身权限约束。',
      'Connect Asana to query and update tasks and projects in sessions. Access uses a pre-registered OAuth app; authorization covers all tools, still bounded by your own permissions.'),
    examples: [L('我今天到期的任务有哪些？', 'Which of my tasks are due today?')],
    publisher: 'Asana',
    homepage: 'https://asana.com',
    endpoint: 'https://mcp.asana.com/v2/mcp',
    authMethods: ['oauth-preregistered'],
    category: 'work',
    keywords: ['tasks', 'projects', 'goals'],
    read: ['tasks', 'projects'],
    write: ['tasks', 'comments'],
    setup: { restriction: 'preregistered_oauth', steps: preregisteredSteps('Asana') },
  }),
  remotePreset({
    key: 'official.box',
    name: 'Box',
    summary: L('文件搜索、读取与生成', 'File search, reading and generation'),
    description: L('连接 Box 后，可在会话中搜索与读取文件。需要企业账号，且管理员先在管理控制台启用该集成并生成凭据。',
      'Connect Box to search and read files in sessions. Requires an enterprise account, and an administrator must first enable the integration and generate credentials in the admin console.'),
    examples: [L('在合同文件夹里找含续约条款的文件。',
      'Find files mentioning renewal terms in the contracts folder.')],
    publisher: 'Box',
    homepage: 'https://www.box.com',
    endpoint: 'https://mcp.box.com',
    authMethods: ['oauth-preregistered'],
    category: 'work',
    keywords: ['files', 'documents', 'storage'],
    read: ['files', 'folders'],
    write: ['files'],
    setup: {
      restriction: 'admin_approval',
      steps: [
        L('企业管理员在管理控制台启用该集成，或建未上架自定义集成，生成客户端标识与密钥并登记回调地址。',
          'An enterprise administrator enables the integration in the admin console, or creates an unlisted custom integration, generating a client ID and secret and registering the callback.'),
        L('管理员把凭据配置到部署环境后，回到本页点「连接」完成授权。',
          'After the administrator configures the credentials in the deployment environment, return here and choose Connect to authorize.'),
      ],
    },
  }),
  remotePreset({
    key: 'official.vercel',
    name: 'Vercel',
    summary: L('项目、部署与日志', 'Projects, deployments and logs'),
    description: L('连接 Vercel 后，可在会话中查看项目与部署、排查构建日志。客户端以元数据文档标识自身，无需预注册；每次连接仍要你登录批准。',
      'Connect Vercel to inspect projects and deployments and debug build logs in sessions. The client identifies itself with a metadata document, no pre-registration needed; each connection still needs your sign-in approval.'),
    examples: [L('最近一次部署为什么失败？', 'Why did the latest deployment fail?')],
    publisher: 'Vercel',
    homepage: 'https://vercel.com',
    endpoint: 'https://mcp.vercel.com',
    authMethods: ['oauth-discovery'],
    category: 'infra',
    keywords: ['deployments', 'hosting', 'logs'],
    read: ['projects', 'deployments', 'logs'],
    write: ['deployments'],
    setup: {
      steps: [
        L('点「连接」后在服务方登录并批准；授权页会显示本客户端的元数据域名，请核对后再批准。',
          'Choose Connect, then sign in and approve at the provider; the consent page shows this client\'s metadata hostname — verify it before approving.'),
      ],
    },
  }),
  remotePreset({
    key: 'official.figma-local',
    name: 'Figma（桌面本地）',
    nameEn: 'Figma (desktop local)',
    summary: L('读取桌面应用打开的设计文件', 'Read design files open in the desktop app'),
    description: L('通过桌面应用的本地服务读取当前打开的设计文件：图层、变量与组件。需要付费套餐的开发或完整席位；远程服务只对名单内客户端开放，本条目走本地。本地服务由桌面应用提供，云端会话无法直达你的电脑，连接状态以桌面端为准。',
      'Reads the design file open in the desktop app through its local service: layers, variables and components. Requires a Dev or Full seat on a paid plan; the remote service is limited to catalog clients, so this entry is local. The local service runs in the desktop app and cloud sessions cannot reach your computer; connection state follows the desktop side.'),
    examples: [L('总结当前文件用了哪些颜色变量。',
      'Summarize which color variables the current file uses.')],
    publisher: 'Figma',
    homepage: 'https://www.figma.com',
    endpoint: 'http://127.0.0.1:3845/mcp',
    authMethods: ['none'],
    category: 'design',
    keywords: ['design', 'figma', 'ui'],
    read: ['design files', 'variables', 'components'],
    write: [],
    setup: {
      restriction: 'local_app',
      note: L('桌面本地会话注入本条目尚未接通，当前不可用；接通前请勿依赖本条目。',
        'Injection into desktop local sessions is not wired yet, so this entry is currently unavailable; do not rely on it until that lands.'),
      steps: [
        L('打开桌面应用与目标文件，在开发模式面板启用本地协议服务。',
          'Open the desktop app and the target file, then enable the local protocol service in the Dev Mode panel.'),
        L('在桌面端会话中使用本条目；云端会话连不到你电脑上的本地服务。',
          'Use this entry from desktop sessions; cloud sessions cannot reach the local service on your computer.'),
      ],
    },
  }),
  remotePreset({
    key: 'official.slack',
    name: 'Slack',
    summary: L('频道消息、搜索与画布', 'Channel messages, search and canvases'),
    description: L('连接 Slack 后，可在会话中搜索与阅读频道消息，并按授权级别发送。接入必须背靠已注册应用：自建内部应用可绕开市场审核，工作区仍可能要求管理员批准。',
      'Connect Slack to search and read channel messages and send within your granted level. Access must be backed by a registered app: an internal app avoids marketplace review, and workspaces may still require administrator approval.'),
    examples: [L('总结事故频道昨晚的结论。',
      'Summarize last night\'s conclusions in the incident channel.')],
    publisher: 'Slack',
    homepage: 'https://slack.com',
    endpoint: 'https://mcp.slack.com/mcp',
    authMethods: ['oauth-preregistered'],
    category: 'communication',
    keywords: ['chat', 'channels', 'messages'],
    read: ['channels', 'messages'],
    write: ['messages'],
    setup: {
      restriction: 'admin_approval',
      steps: [
        L('创建内部应用并登记回调地址，取得客户端标识与密钥；工作区要求应用批准时，先由管理员批准该应用。',
          'Create an internal app, register the callback, and obtain the client ID and secret; if the workspace requires app approval, an administrator approves the app first.'),
        L('管理员把凭据配置到部署环境后，回到本页点「连接」完成授权。',
          'After an administrator configures the credentials in the deployment environment, return here and choose Connect to authorize.'),
      ],
    },
  }),
  remotePreset({
    key: 'official.neon',
    name: 'Neon',
    summary: L('无服务器 Postgres 项目与分支', 'Serverless Postgres projects and branches'),
    description: L('连接 Neon 后，可在会话中查看项目与分支、执行查询。官方建议只用于开发测试，不要连生产库。',
      'Connect Neon to inspect projects and branches and run queries in sessions. The provider recommends development and testing use only; do not connect production databases.'),
    examples: [L('列出这个项目的分支与最近查询。',
      'List this project\'s branches and recent queries.')],
    publisher: 'Neon',
    homepage: 'https://neon.com',
    endpoint: 'https://mcp.neon.tech/mcp',
    authMethods: ['oauth-discovery', 'token'],
    category: 'data',
    keywords: ['postgres', 'database', 'branches'],
    read: ['projects', 'branches', 'rows'],
    write: ['branches', 'rows'],
  }),
  remotePreset({
    key: 'official.posthog',
    name: 'PostHog',
    summary: L('产品分析、实验与功能开关', 'Product analytics, experiments and feature flags'),
    description: L('连接 PostHog 后，可在会话中查询分析数据与实验结果。接入用个人接口密钥粘贴连接。',
      'Connect PostHog to query analytics and experiment results in sessions. Access uses a personal API key pasted here.'),
    examples: [L('上周注册转化漏斗在哪一步掉得最多？',
      'Where did last week\'s signup funnel drop the most?')],
    publisher: 'PostHog',
    homepage: 'https://posthog.com',
    endpoint: 'https://mcp.posthog.com/mcp',
    authMethods: ['token'],
    category: 'data',
    keywords: ['analytics', 'experiments', 'feature flags'],
    read: ['insights', 'experiments', 'feature flags'],
    write: ['feature flags'],
    setup: {
      steps: tokenSteps(L('在设置中创建个人接口密钥，选择协议服务预设权限。',
        'Create a personal API key in settings with the protocol-service preset permissions.')),
    },
  }),
];

export function presetByKey(key: string): ExtensionEntity | undefined {
  return PRESET_EXTENSIONS.find((entry) => entry.key === key);
}
