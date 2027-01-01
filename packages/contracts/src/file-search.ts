/**
 * Files tree search contract shared by the Desktop host, the
 * Gateway bound-workspace reader and the UI: one ignore caliber
 * (.gitignore semantics plus common dependency/build directories)
 * and one result shape, so local and cloud search identically.
 * Ignore rules only govern search traversal; the file tree itself
 * never hides ignored entries.
 */

export interface FileSearchEntry {
  name: string;
  /** Workspace-relative path, forward slashes. */
  path: string;
  kind: 'directory' | 'file' | 'symlink' | 'other';
  sizeBytes?: number;
  mtimeMs?: number;
}

export interface FileSearchRequest {
  query: string;
  /** Apply .gitignore + common-directory ignores (default on). */
  respectIgnore: boolean;
  /** Dot entries participate in search (mirrors the tree toggle). */
  showDotFiles: boolean;
}

export interface FileSearchResult {
  query: string;
  /** Matches plus their ancestor directories (and the subtree of a
   *  matched directory), tree-ordered. Only hits cross the wire. */
  entries: FileSearchEntry[];
  /** Entries whose name matched the query. */
  matchCount: number;
  /** True when matches exceeded the return cap; the UI states the
   *  result is partial instead of presenting it as complete. */
  truncated: boolean;
  /** Directories that could not be read during traversal. */
  unreadableDirs: number;
}

/** Return cap for one search; exceeding it sets `truncated`. */
export const FILE_SEARCH_MAX_ENTRIES = 2000;

/**
 * Dependency/build directories search skips by default even without
 * a .gitignore entry. A .gitignore negation can re-include them.
 */
export const COMMON_IGNORED_DIRS: readonly string[] = [
  'node_modules', 'bower_components', 'dist', 'build', 'out',
  'target', 'coverage', '.next', '.nuxt', '.turbo', '.cache',
  '.parcel-cache', '__pycache__', '.venv', 'venv', 'vendor',
  '.gradle', '.terraform',
];

interface IgnoreRule {
  /** Directory the rule file lives in, '' for workspace root. */
  base: string;
  negated: boolean;
  dirOnly: boolean;
  /** Pattern anchored to `base` (contains a slash besides trailing). */
  anchored: boolean;
  regex: RegExp;
}

function escapeRegExpChar(char: string): string {
  return /[.+^${}()|[\]\\]/.test(char) ? `\\${char}` : char;
}

/** Translate one gitignore glob (already stripped of ! and /) to regex. */
function globToRegExp(pattern: string): RegExp {
  let source = '';
  for (let i = 0; i < pattern.length; i += 1) {
    const char = pattern[i];
    if (char === '*') {
      if (pattern[i + 1] === '*') {
        // `**/` matches zero or more directories; `/**` everything
        // below; a bare `**` matches across separators.
        if (pattern[i + 2] === '/') {
          source += '(?:[^/]+/)*';
          i += 2;
        } else if (i > 0 && pattern[i - 1] === '/' && i + 2 === pattern.length) {
          // `foo/**` ignores foo itself and everything below it.
          source = `${source.slice(0, -1)}(?:/.*)?`;
          i += 1;
        } else {
          source += '.*';
          i += 1;
        }
      } else {
        source += '[^/]*';
      }
    } else if (char === '?') {
      source += '[^/]';
    } else if (char === '[') {
      let j = i + 1;
      if (pattern[j] === '!' || pattern[j] === '^') j += 1;
      if (pattern[j] === ']') j += 1;
      while (j < pattern.length && pattern[j] !== ']') j += 1;
      if (j >= pattern.length) {
        source += '\\[';
      } else {
        let body = pattern.slice(i + 1, j);
        if (body.startsWith('!')) body = `^${body.slice(1)}`;
        source += `[${body.replace(/\\/g, '\\\\')}]`;
        i = j;
      }
    } else if (char === '\\' && i + 1 < pattern.length) {
      source += escapeRegExpChar(pattern[i + 1]);
      i += 1;
    } else {
      source += escapeRegExpChar(char);
    }
  }
  return new RegExp(`^${source}$`);
}

function parseRule(base: string, rawLine: string): IgnoreRule | null {
  let line = rawLine.replace(/\r$/, '');
  // Trailing spaces are ignored unless escaped with a backslash.
  line = line.replace(/(?<!\\)[ \t]+$/, '').replace(/\\([ \t])$/, '$1');
  if (!line || line.startsWith('#')) return null;
  let negated = false;
  if (line.startsWith('!')) {
    negated = true;
    line = line.slice(1);
  } else if (line.startsWith('\\!') || line.startsWith('\\#')) {
    line = line.slice(1);
  }
  if (!line) return null;
  let dirOnly = false;
  if (line.endsWith('/')) {
    dirOnly = true;
    line = line.slice(0, -1);
  }
  if (!line) return null;
  let anchored = false;
  if (line.startsWith('/')) {
    anchored = true;
    line = line.slice(1);
  } else if (line.slice(0, -1).includes('/')) {
    anchored = true;
  }
  if (!line) return null;
  return {
    base, negated, dirOnly, anchored,
    regex: globToRegExp(line),
  };
}

/**
 * Incremental .gitignore matcher: feed each directory's .gitignore
 * as traversal reaches it (deeper files override shallower ones,
 * later lines override earlier ones, negations re-include).
 */
export class GitignoreMatcher {
  private rules: IgnoreRule[] = [];

  constructor(private readonly commonDirs: boolean = true) {}

  addFile(base: string, content: string): void {
    for (const line of content.split('\n')) {
      const rule = parseRule(base, line);
      if (rule) this.rules.push(rule);
    }
  }

  /** Whether `path` (workspace-relative) is ignored. A path under
   *  an ignored directory stays ignored: re-including it requires
   *  negating the directory itself. */
  isIgnored(path: string, isDirectory: boolean): boolean {
    const parts = path.split('/');
    for (let i = 1; i < parts.length; i += 1) {
      if (this.verdict(parts.slice(0, i).join('/'), true)) return true;
    }
    return this.verdict(path, isDirectory);
  }

  private verdict(path: string, isDirectory: boolean): boolean {
    let ignored = false;
    if (this.commonDirs && isDirectory) {
      const name = path.split('/').pop() ?? path;
      if (COMMON_IGNORED_DIRS.includes(name)) ignored = true;
    }
    for (const rule of this.rules) {
      if (this.matches(rule, path, isDirectory)) {
        ignored = !rule.negated;
      }
    }
    return ignored;
  }

  private matches(rule: IgnoreRule, path: string, isDirectory: boolean): boolean {
    if (rule.dirOnly && !isDirectory) return false;
    let rel = path;
    if (rule.base) {
      if (path === rule.base) return false;
      if (!path.startsWith(`${rule.base}/`)) return false;
      rel = path.slice(rule.base.length + 1);
    }
    if (rule.anchored) return rule.regex.test(rel);
    // Unanchored patterns match the basename at any depth below base.
    const name = rel.split('/').pop() ?? rel;
    return rule.regex.test(name);
  }
}

/** Package directories are tree leaves; search does not descend. */
const PACKAGE_DIR_SUFFIXES = [
  '.xcodeproj', '.xcworkspace', '.app', '.bundle', '.framework',
  '.appex', '.kext', '.plugin', '.docset', '.playground',
  '.photoslibrary', '.musiclibrary', '.tvlibrary', '.imovielibrary',
  '.fcpbundle', '.logicx', '.band', '.numbers', '.pages', '.key',
  '.sketch', '.fig',
];

export function isSearchPackageDirName(name: string): boolean {
  const lower = name.toLowerCase();
  return PACKAGE_DIR_SUFFIXES.some((suffix) => lower.endsWith(suffix));
}

/**
 * Assemble the wire result from every visible entry found during
 * traversal: keep name matches, their ancestors and matched
 * directories' subtrees; count matches; cap with an explicit
 * truncated flag. Shared so local/cloud assemble identically.
 */
export function assembleFileSearchResult(
  query: string,
  allEntries: readonly FileSearchEntry[],
  unreadableDirs: number,
): FileSearchResult {
  const needle = query.trim().toLowerCase();
  const byPath = new Map(allEntries.map((entry) => [entry.path, entry]));
  const keep = new Set<string>();
  let matchCount = 0;
  const matchedDirs: string[] = [];
  for (const entry of allEntries) {
    if (!entry.name.toLowerCase().includes(needle)) continue;
    matchCount += 1;
    keep.add(entry.path);
    if (entry.kind === 'directory'
      && !isSearchPackageDirName(entry.name)) {
      matchedDirs.push(entry.path);
    }
    const parts = entry.path.split('/');
    for (let i = 1; i < parts.length; i += 1) {
      keep.add(parts.slice(0, i).join('/'));
    }
  }
  if (matchedDirs.length > 0) {
    for (const entry of allEntries) {
      if (keep.has(entry.path)) continue;
      if (matchedDirs.some((dir) => entry.path.startsWith(`${dir}/`))) {
        keep.add(entry.path);
      }
    }
  }
  const entries = [...keep]
    .map((path) => byPath.get(path))
    .filter((entry): entry is FileSearchEntry => Boolean(entry))
    .sort((a, b) => a.path.localeCompare(b.path, undefined, {
      numeric: true, sensitivity: 'base',
    }) || a.path.localeCompare(b.path));
  return {
    query,
    entries: entries.slice(0, FILE_SEARCH_MAX_ENTRIES),
    matchCount,
    truncated: entries.length > FILE_SEARCH_MAX_ENTRIES,
    unreadableDirs,
  };
}
