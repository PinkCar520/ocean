import type {
  LocalWorkspaceEntry,
} from './local-session';

/**
 * Files 页签纯逻辑（docs/specs/workspace-panels.md）：文件树口径、
 * 图标分类、预览分面与空态原因。本地与云端共用同一套口径，
 * 后端列举（Desktop 主进程 / Gateway 绑定仓库）只负责给原始条目，
 * 展示口径在这里一处定版，不在两面各写一份。
 */

/**
 * 系统文件：操作系统自动生成、不是用户工作内容，永不展示
 * （「显示隐藏文件」开关也不放行）。大小写不敏感匹配。
 */
const SYSTEM_FILE_NAMES = new Set([
  '.ds_store', // macOS Finder 目录元数据
  'thumbs.db', // Windows 缩略图缓存
  'ehthumbs.db',
  'desktop.ini', // Windows 文件夹配置
  '.spotlight-v100',
  '.trashes',
  '.fseventsd',
  '.appledouble',
  '.apdisk',
  '.documentrevisions-v100',
  '.temporaryitems',
  '$recycle.bin',
  'system volume information',
]);

/** 版本控制内部目录：不是工作文件，永不展示（改动看 Changes 页签）。 */
const VCS_INTERNAL_DIRS = new Set(['.git', '.hg', '.svn']);

/** AppleDouble 资源叉文件（._foo）与保存临时文件同属系统噪音。 */
export function isSystemEntryName(name: string): boolean {
  const lower = name.toLowerCase();
  return SYSTEM_FILE_NAMES.has(lower)
    || VCS_INTERNAL_DIRS.has(lower)
    || lower.startsWith('._')
    || lower.startsWith('.ocean-save-');
}

/**
 * 点文件（.gitignore / .env / .github 等项目配置）：默认展示
 * （弱化呈现），可经文件菜单「显示隐藏文件（点文件）」关掉；
 * 系统文件不属于点文件口径，永远不展示。
 */
export function isDotEntryName(name: string): boolean {
  return name.startsWith('.') && name !== '.' && name !== '..'
    && !isSystemEntryName(name);
}

/**
 * 包目录：操作系统/工具以单个文件形态呈现的目录
 * （.xcodeproj / .app 等）。文件树里作叶子展示、不展开内部结构，
 * 避免深层目录默认铺满整棵树。
 */
const PACKAGE_DIR_SUFFIXES = [
  '.xcodeproj', '.xcworkspace', '.app', '.bundle', '.framework',
  '.appex', '.kext', '.plugin', '.docset', '.playground',
  '.photoslibrary', '.musiclibrary', '.tvlibrary', '.imovielibrary',
  '.fcpbundle', '.logicx', '.band', '.numbers', '.pages', '.key',
  '.sketch', '.fig',
];

export function isPackageDirName(name: string): boolean {
  const lower = name.toLowerCase();
  return PACKAGE_DIR_SUFFIXES.some((suffix) => lower.endsWith(suffix));
}

export interface VisibleEntriesOptions {
  /** 点文件是否展示；默认 true。系统文件与此无关，永远过滤。 */
  showDotFiles?: boolean;
}

/**
 * 一层条目的展示口径：过滤系统文件（与按开关过滤点文件），
 * 目录优先、同类按名称自然排序（数字段按数值、大小写不敏感）。
 * 包目录归入文件组（叶子），不与普通目录混排在前。
 */
export function visibleEntries(
  entries: readonly LocalWorkspaceEntry[],
  options: VisibleEntriesOptions = {},
): LocalWorkspaceEntry[] {
  const showDotFiles = options.showDotFiles ?? true;
  return entries
    .filter((entry) => !isSystemEntryName(entry.name))
    .filter((entry) => showDotFiles || !isDotEntryName(entry.name))
    .slice()
    .sort((a, b) => {
      const group = (entry: LocalWorkspaceEntry) => (
        entry.kind === 'directory' && !isPackageDirName(entry.name) ? 0 : 1
      );
      return group(a) - group(b)
        || a.name.localeCompare(b.name, undefined, {
          numeric: true, sensitivity: 'base',
        })
        || a.name.localeCompare(b.name);
    });
}

/** 文件图标分类；组件层按分类映射图标，分类口径只此一处。 */
export type FileIconKind =
  | 'folder' | 'folder-open' | 'package' | 'symlink'
  | 'markdown' | 'image' | 'code' | 'config' | 'text'
  | 'archive' | 'audio' | 'video' | 'pdf' | 'spreadsheet'
  | 'presentation' | 'database' | 'lockfile' | 'secret'
  | 'git' | 'shell' | 'style' | 'generic';

const EXT_KINDS: Record<string, FileIconKind> = {};
const registerExts = (kind: FileIconKind, exts: string[]) => {
  for (const ext of exts) EXT_KINDS[ext] = kind;
};
registerExts('markdown', ['md', 'markdown', 'mdx']);
registerExts('image', [
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'avif', 'bmp', 'ico',
  'tiff', 'tif', 'heic', 'heif',
]);
registerExts('code', [
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'mts', 'cts', 'py', 'rb',
  'go', 'rs', 'java', 'kt', 'kts', 'swift', 'c', 'h', 'cpp', 'cc',
  'hpp', 'cs', 'php', 'vue', 'svelte', 'astro', 'lua', 'pl', 'r',
  'scala', 'hs', 'ml', 'ex', 'exs', 'erl', 'clj', 'dart', 'groovy',
  'gradle', 'cmake', 'proto', 'graphql', 'gql', 'sol',
]);
registerExts('shell', ['sh', 'bash', 'zsh', 'fish', 'ps1', 'bat', 'cmd']);
registerExts('style', ['css', 'scss', 'sass', 'less', 'styl']);
registerExts('config', [
  'json', 'jsonc', 'json5', 'yaml', 'yml', 'toml', 'ini', 'cfg',
  'conf', 'xml', 'plist', 'properties', 'editorconfig',
]);
registerExts('text', ['txt', 'log', 'rst', 'adoc', 'tex', 'org']);
registerExts('archive', [
  'zip', 'tar', 'gz', 'tgz', 'bz2', 'xz', '7z', 'rar', 'dmg', 'iso',
  'jar', 'war', 'ear', 'deb', 'rpm', 'msi', 'pkg', 'apk', 'ipa',
]);
registerExts('audio', ['mp3', 'wav', 'flac', 'aac', 'ogg', 'm4a', 'opus']);
registerExts('video', ['mp4', 'mov', 'mkv', 'webm', 'avi', 'm4v']);
registerExts('pdf', ['pdf']);
registerExts('spreadsheet', ['csv', 'tsv', 'xls', 'xlsx', 'ods', 'numbers']);
registerExts('presentation', ['ppt', 'pptx', 'odp', 'key']);
registerExts('database', ['db', 'sqlite', 'sqlite3', 'sql', 'prisma']);
registerExts('secret', ['pem', 'key', 'p12', 'pfx', 'cer', 'crt', 'der']);

const NAME_KINDS: Record<string, FileIconKind> = {
  dockerfile: 'config',
  makefile: 'config',
  'cmakelists.txt': 'config',
  '.gitignore': 'git',
  '.gitattributes': 'git',
  '.gitmodules': 'git',
  '.env': 'secret',
  'pnpm-lock.yaml': 'lockfile',
  'package-lock.json': 'lockfile',
  'yarn.lock': 'lockfile',
  'bun.lockb': 'lockfile',
  'cargo.lock': 'lockfile',
  'poetry.lock': 'lockfile',
  'gemfile.lock': 'lockfile',
  'composer.lock': 'lockfile',
  'go.sum': 'lockfile',
  license: 'text',
  licence: 'text',
  notice: 'text',
};

export function fileIconKind(name: string): FileIconKind {
  const lower = name.toLowerCase();
  if (lower.startsWith('.env')) return 'secret';
  const byName = NAME_KINDS[lower];
  if (byName) return byName;
  const dot = lower.lastIndexOf('.');
  if (dot <= 0) return 'generic';
  return EXT_KINDS[lower.slice(dot + 1)] ?? 'generic';
}

export function entryIconKind(
  entry: Pick<LocalWorkspaceEntry, 'name' | 'kind'>,
  expanded: boolean,
): FileIconKind {
  if (entry.kind === 'directory') {
    if (isPackageDirName(entry.name)) return 'package';
    return expanded ? 'folder-open' : 'folder';
  }
  if (entry.kind === 'symlink') return 'symlink';
  return fileIconKind(entry.name);
}

/** 预览分面：Markdown 渲染、图片直显、代码高亮只读、其余文本。 */
export type FilePreviewKind = 'markdown' | 'image' | 'code' | 'text' | 'binary';

export function filePreviewKind(
  path: string,
  binary: boolean,
): FilePreviewKind {
  const kind = fileIconKind(path.split(/[\\/]/).pop() ?? path);
  if (kind === 'image') return 'image';
  if (binary) return 'binary';
  if (kind === 'markdown') return 'markdown';
  if (kind === 'code' || kind === 'shell' || kind === 'style'
    || kind === 'config' || kind === 'database') return 'code';
  return 'text';
}

/** 代码高亮语言（高亮器未加载的语言由组件层回退纯文本）。 */
const EXT_LANGUAGES: Record<string, string> = {
  ts: 'typescript', mts: 'typescript', cts: 'typescript',
  tsx: 'tsx', js: 'javascript', mjs: 'javascript', cjs: 'javascript',
  jsx: 'jsx', py: 'python', sh: 'bash', bash: 'bash', zsh: 'bash',
  sql: 'sql', json: 'json', jsonc: 'json', yaml: 'yaml', yml: 'yaml',
  md: 'markdown', markdown: 'markdown', mdx: 'markdown',
  css: 'css', scss: 'css', html: 'html', htm: 'html',
  go: 'go', rs: 'rust', diff: 'diff', patch: 'diff',
};

export function fileLanguage(path: string): string {
  const name = (path.split(/[\\/]/).pop() ?? path).toLowerCase();
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return 'text';
  return EXT_LANGUAGES[name.slice(dot + 1)] ?? 'text';
}

/**
 * 文件树位置：只留左侧 / 右侧两档，默认左侧。位置菜单由这份
 * 清单生成，不在组件里另写一份，避免菜单与布局口径漂移。
 */
export const FILE_TREE_POSITIONS = ['left', 'right'] as const;
export type FileTreePosition = (typeof FILE_TREE_POSITIONS)[number];
export const DEFAULT_FILE_TREE_POSITION: FileTreePosition = 'left';

export interface TreeFilterResult {
  /** 过滤后仍展示的条目路径（含根 '' 与匹配文件的祖先目录）。 */
  visible: Set<string>;
  /** 名称命中的条目数；0 即无匹配空态。 */
  matchCount: number;
}

/**
 * 文件树名称过滤（搜索框输入即过滤）：按条目名子串匹配、大小写
 * 不敏感，不匹配路径。命中文件的祖先目录链保留并自动展开
 * （路径上下文）；目录名命中时其已加载子树整体展示。系统文件与
 * 点文件口径与 visibleEntries 一致，搜索不放行隐藏口径之外的
 * 条目。query 为空返回 null，表示不过滤（全树 + 原展开态）。
 * dirs 只含已加载目录，未加载目录的子树由组件层补加载后重算。
 */
export function filterTreePaths(
  dirs: Readonly<Record<string, readonly LocalWorkspaceEntry[]>>,
  query: string,
  options: VisibleEntriesOptions = {},
): TreeFilterResult | null {
  const needle = query.trim().toLowerCase();
  if (!needle) return null;
  const visible = new Set<string>(['']);
  let matchCount = 0;
  const visited = new Set<string>();
  const visit = (path: string, ancestorMatched: boolean): boolean => {
    if (visited.has(path)) return false;
    visited.add(path);
    let anyVisible = false;
    for (const entry of visibleEntries(dirs[path] ?? [], options)) {
      const nameMatched = entry.name.toLowerCase().includes(needle);
      if (nameMatched) matchCount += 1;
      const isDir = entry.kind === 'directory'
        && !isPackageDirName(entry.name);
      if (isDir) {
        const childVisible = visit(
          entry.path, ancestorMatched || nameMatched,
        );
        if (ancestorMatched || nameMatched || childVisible) {
          visible.add(entry.path);
          anyVisible = true;
        }
      } else if (ancestorMatched || nameMatched) {
        visible.add(entry.path);
        anyVisible = true;
      }
    }
    return anyVisible;
  };
  visit('', false);
  return { visible, matchCount };
}

/** 过滤态下某目录是否有仍展示的直接子条目（决定自动展开）。 */
export function hasVisibleTreeChild(
  dirs: Readonly<Record<string, readonly LocalWorkspaceEntry[]>>,
  visible: ReadonlySet<string>,
  path: string,
  options: VisibleEntriesOptions = {},
): boolean {
  return visibleEntries(dirs[path] ?? [], options)
    .some((entry) => visible.has(entry.path));
}

/**
 * 过滤态回车打开的目标：树序中第一个名称命中的文件（目录命中
 * 不算打开目标）。无命中返回 null。
 */
export function firstTreeFilterMatch(
  dirs: Readonly<Record<string, readonly LocalWorkspaceEntry[]>>,
  query: string,
  options: VisibleEntriesOptions = {},
): string | null {
  const needle = query.trim().toLowerCase();
  if (!needle) return null;
  const visited = new Set<string>();
  const visit = (path: string): string | null => {
    if (visited.has(path)) return null;
    visited.add(path);
    for (const entry of visibleEntries(dirs[path] ?? [], options)) {
      const isDir = entry.kind === 'directory'
        && !isPackageDirName(entry.name);
      if (isDir) {
        const found = visit(entry.path);
        if (found) return found;
      } else if (entry.name.toLowerCase().includes(needle)) {
        return entry.path;
      }
    }
    return null;
  };
  return visit('');
}

/** 打开文件时需要展开的祖先目录链（不含根 ''、不含文件本身）。 */
export function ancestorDirs(path: string): string[] {
  const parts = path.split('/').filter(Boolean);
  const dirs: string[] = [];
  for (let i = 1; i < parts.length; i += 1) {
    dirs.push(parts.slice(0, i).join('/'));
  }
  return dirs;
}

/** 同名文件页签的消歧标题：重名时带父目录名。 */
export function tabTitle(
  path: string,
  allPaths: readonly string[],
): { name: string; parent: string | null } {
  const parts = path.split('/').filter(Boolean);
  const name = parts[parts.length - 1] ?? path;
  const duplicates = allPaths.filter(
    (other) => (other.split('/').filter(Boolean).pop() ?? other) === name,
  ).length > 1;
  return {
    name,
    parent: duplicates && parts.length > 1 ? parts[parts.length - 2] : null,
  };
}

/** 关闭页签后接替的活动页签：优先右侧相邻，其次左侧。 */
export function neighborAfterClose(
  paths: readonly string[],
  closing: string,
): string | null {
  const index = paths.indexOf(closing);
  if (index < 0) return paths[paths.length - 1] ?? null;
  return paths[index + 1] ?? paths[index - 1] ?? null;
}

/**
 * 空态/错误原因分类。文案在 locales，分类口径在此：
 * 未绑定、空目录、无权限、路径不存在、云端只读、通用失败
 * 必须分开说，不用一句「暂无文件」盖住。
 */
export type FilesEmptyReason =
  | 'unbound-local' // 本地会话未绑定文件夹
  | 'unbound-cloud' // 云端会话未绑定仓库
  | 'empty-directory' // 已绑定但目录为空（过滤后为空也算，并明示口径）
  | 'no-permission'
  | 'not-found'
  | 'load-failed';

export function classifyFilesError(error: unknown): FilesEmptyReason {
  const code = (error as { code?: unknown } | null)?.code;
  const message = error instanceof Error ? error.message : String(error ?? '');
  const haystack = `${typeof code === 'string' ? code : ''} ${message}`;
  if (/EACCES|EPERM|PERMISSION|FORBIDDEN|UNAUTHORIZED|\b403\b|permission denied|无权限|没有权限/i
    .test(haystack)) return 'no-permission';
  if (/NOT_FOUND|ENOENT|\b404\b|not found|不存在/i.test(haystack)) {
    return 'not-found';
  }
  if (/NO_BINDING|UNBOUND|未绑定|no .*bound/i.test(haystack)) {
    return 'unbound-cloud';
  }
  return 'load-failed';
}

/**
 * 文件类型彩色图标的色值口径（docs/specs/workspace-panels.md）：常见扩展名与
 * 特殊文件名可辨，本地与云端同一套。色值只作图标前景，文字仍走
 * 主题色；未知类型回落中性灰，不借颜色冒充类型。
 */
const EXT_ICON_COLORS: Record<string, string> = {
  ts: '#3178c6', mts: '#3178c6', cts: '#3178c6', tsx: '#3178c6',
  js: '#d9a514', mjs: '#d9a514', cjs: '#d9a514', jsx: '#d9a514',
  json: '#b58900', jsonc: '#b58900', json5: '#b58900',
  md: '#4a7ebb', markdown: '#4a7ebb', mdx: '#4a7ebb',
  py: '#3776ab', rb: '#cc342d', go: '#00add8', rs: '#dea584',
  java: '#e76f00', kt: '#7f52ff', kts: '#7f52ff', swift: '#f05138',
  c: '#5c7cfa', h: '#5c7cfa', cpp: '#00599c', cc: '#00599c',
  hpp: '#00599c', cs: '#68217a', php: '#777bb4', vue: '#42b883',
  svelte: '#ff3e00', astro: '#ff5d01', html: '#e34c26', htm: '#e34c26',
  css: '#2965f1', scss: '#c6538c', sass: '#c6538c', less: '#1d365d',
  sh: '#4eaa25', bash: '#4eaa25', zsh: '#4eaa25', fish: '#4eaa25',
  ps1: '#5391fe', bat: '#6d8086', cmd: '#6d8086',
  yaml: '#cb171e', yml: '#cb171e', toml: '#9c4221', xml: '#e37933',
  sql: '#e38c00', prisma: '#2d3748', graphql: '#e10098', gql: '#e10098',
  png: '#a371f7', jpg: '#a371f7', jpeg: '#a371f7', gif: '#a371f7',
  webp: '#a371f7', svg: '#ffb13b', avif: '#a371f7', bmp: '#a371f7',
  ico: '#a371f7', heic: '#a371f7', heif: '#a371f7',
  mp3: '#e8590c', wav: '#e8590c', flac: '#e8590c', ogg: '#e8590c',
  m4a: '#e8590c', aac: '#e8590c', opus: '#e8590c',
  mp4: '#d6336c', mov: '#d6336c', mkv: '#d6336c', webm: '#d6336c',
  avi: '#d6336c', m4v: '#d6336c',
  pdf: '#d32f2f', csv: '#2f9e44', tsv: '#2f9e44', xls: '#2f9e44',
  xlsx: '#2f9e44', ods: '#2f9e44',
  ppt: '#e8590c', pptx: '#e8590c', odp: '#e8590c',
  zip: '#b08900', tar: '#b08900', gz: '#b08900', tgz: '#b08900',
  '7z': '#b08900', rar: '#b08900', dmg: '#868e96', iso: '#868e96',
  db: '#1971c2', sqlite: '#1971c2', sqlite3: '#1971c2',
  pem: '#c2255c', key: '#c2255c', p12: '#c2255c', pfx: '#c2255c',
  cer: '#c2255c', crt: '#c2255c',
  txt: '#868e96', log: '#868e96', rst: '#868e96',
  lock: '#868e96', env: '#c2255c',
};

const NAME_ICON_COLORS: Record<string, string> = {
  dockerfile: '#2496ed',
  makefile: '#6d8086',
  'cmakelists.txt': '#064f8c',
  '.gitignore': '#f05033',
  '.gitattributes': '#f05033',
  '.gitmodules': '#f05033',
  'package.json': '#cb3837',
  'tsconfig.json': '#3178c6',
  'pnpm-lock.yaml': '#f69220',
  'pnpm-workspace.yaml': '#f69220',
  'package-lock.json': '#cb3837',
  'yarn.lock': '#2c8ebb',
  'cargo.toml': '#dea584',
  'cargo.lock': '#dea584',
  'go.mod': '#00add8',
  'go.sum': '#00add8',
  license: '#868e96',
  licence: '#868e96',
};

const KIND_ICON_COLORS: Record<FileIconKind, string> = {
  folder: '#d9a514',
  'folder-open': '#d9a514',
  package: '#9775fa',
  symlink: '#15aabf',
  markdown: '#4a7ebb',
  image: '#a371f7',
  code: '#5c7cfa',
  config: '#868e96',
  text: '#868e96',
  archive: '#b08900',
  audio: '#e8590c',
  video: '#d6336c',
  pdf: '#d32f2f',
  spreadsheet: '#2f9e44',
  presentation: '#e8590c',
  database: '#1971c2',
  lockfile: '#868e96',
  secret: '#c2255c',
  git: '#f05033',
  shell: '#4eaa25',
  style: '#2965f1',
  generic: '#adb5bd',
};

/** 图标颜色：特殊文件名 > 扩展名 > 分类回落。name 可传完整路径。 */
export function fileIconColor(
  name: string,
  kind?: FileIconKind,
): string {
  const base = (name.split(/[\\/]/).pop() ?? name).toLowerCase();
  if (base.startsWith('.env')) return NAME_ICON_COLORS['.env'] ?? '#c2255c';
  const byName = NAME_ICON_COLORS[base];
  if (byName) return byName;
  const dot = base.lastIndexOf('.');
  if (dot > 0) {
    const byExt = EXT_ICON_COLORS[base.slice(dot + 1)];
    if (byExt) return byExt;
  }
  return KIND_ICON_COLORS[kind ?? fileIconKind(base)];
}

/** 路径面包屑层级：根（path ''）→ 各级目录 → 文件本身。 */
export interface BreadcrumbSegment {
  label: string;
  /** 工作区相对路径；根为 ''。 */
  path: string;
  isFile: boolean;
}

export function breadcrumbSegments(
  path: string,
  rootLabel: string,
): BreadcrumbSegment[] {
  const parts = path.split('/').filter(Boolean);
  const segments: BreadcrumbSegment[] = [
    { label: rootLabel, path: '', isFile: false },
  ];
  parts.forEach((part, index) => {
    segments.push({
      label: part,
      path: parts.slice(0, index + 1).join('/'),
      isFile: index === parts.length - 1,
    });
  });
  return segments;
}

/** 行号选区归一：任意方向拖选都得到 start <= end（1 起）。 */
export function normalizeLineRange(
  anchor: number,
  focus: number,
): { start: number; end: number } {
  return {
    start: Math.max(1, Math.min(anchor, focus)),
    end: Math.max(1, Math.max(anchor, focus)),
  };
}

/**
 * 引用到对话输入框的文本：路径 + 行号范围，作为普通提示文本随
 * 消息发送，模型在发送内容里直接收到（不依赖隐藏附件通道）。
 */
export function lineReference(
  path: string,
  start: number,
  end: number,
): string {
  const range = normalizeLineRange(start, end);
  return range.start === range.end
    ? `@${path}#L${range.start}`
    : `@${path}#L${range.start}-L${range.end}`;
}

/** 复制路径：本地给绝对路径（分隔符随工作区路径形态），云端无
 *  本地路径时由调用方复制相对路径并明示。 */
export function joinWorkspacePath(workspace: string, relPath: string): string {
  if (!relPath) return workspace;
  const sep = workspace.includes('\\') && !workspace.includes('/')
    ? '\\' : '/';
  let root = workspace;
  while (root.endsWith('/') || root.endsWith('\\')) {
    root = root.slice(0, -1);
  }
  const rel = sep === '\\' ? relPath.replace(/\//g, '\\') : relPath;
  return `${root}${sep}${rel}`;
}

export interface DraftDiffLine {
  type: 'context' | 'addition' | 'deletion';
  content: string;
  oldLineNumber: number | null;
  newLineNumber: number | null;
}

/**
 * 未保存草稿与已保存内容的逐行 diff（LCS，行数上限内精确计算；
 * 超限时回落整段删/增并由调用方明示截断口径）。只用于「显示
 * 更改」的未保存面，不冒充会话改动记录。
 */
export const DRAFT_DIFF_MAX_LINES = 2000;

export function draftDiffLines(
  saved: string,
  draft: string,
): { lines: DraftDiffLine[]; truncated: boolean } {
  const oldLines = saved.split('\n');
  const newLines = draft.split('\n');
  if (oldLines.length > DRAFT_DIFF_MAX_LINES
    || newLines.length > DRAFT_DIFF_MAX_LINES) {
    return { lines: [], truncated: true };
  }
  // LCS 动态规划（行数已封顶，2000×2000 上限可接受）。
  const width = newLines.length + 1;
  const dp = new Uint32Array((oldLines.length + 1) * width);
  for (let i = oldLines.length - 1; i >= 0; i -= 1) {
    for (let j = newLines.length - 1; j >= 0; j -= 1) {
      dp[i * width + j] = oldLines[i] === newLines[j]
        ? dp[(i + 1) * width + j + 1] + 1
        : Math.max(dp[(i + 1) * width + j], dp[i * width + j + 1]);
    }
  }
  const lines: DraftDiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < oldLines.length && j < newLines.length) {
    if (oldLines[i] === newLines[j]) {
      lines.push({
        type: 'context', content: oldLines[i],
        oldLineNumber: i + 1, newLineNumber: j + 1,
      });
      i += 1; j += 1;
    } else if (dp[(i + 1) * width + j] >= dp[i * width + j + 1]) {
      lines.push({
        type: 'deletion', content: oldLines[i],
        oldLineNumber: i + 1, newLineNumber: null,
      });
      i += 1;
    } else {
      lines.push({
        type: 'addition', content: newLines[j],
        oldLineNumber: null, newLineNumber: j + 1,
      });
      j += 1;
    }
  }
  while (i < oldLines.length) {
    lines.push({
      type: 'deletion', content: oldLines[i],
      oldLineNumber: i + 1, newLineNumber: null,
    });
    i += 1;
  }
  while (j < newLines.length) {
    lines.push({
      type: 'addition', content: newLines[j],
      oldLineNumber: null, newLineNumber: j + 1,
    });
    j += 1;
  }
  return { lines, truncated: false };
}

/** diff 展示只保留改动行及其上下文（与改动卡同口径的紧凑面）。 */
export function compactDiffLines(
  lines: readonly DraftDiffLine[],
  context = 3,
): DraftDiffLine[] {
  const keep = new Set<number>();
  lines.forEach((line, index) => {
    if (line.type === 'context') return;
    for (let k = index - context; k <= index + context; k += 1) {
      if (k >= 0 && k < lines.length) keep.add(k);
    }
  });
  return lines.filter((_, index) => keep.has(index));
}
