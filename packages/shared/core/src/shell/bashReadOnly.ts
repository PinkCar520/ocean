import { GIT_READ_ONLY_COMMANDS, validateFlags } from './readOnlyValidation.js';
import { parseShellCommand } from '../shell-ast.js';
import { literalSearchOperands, literalFindOperands, literalDirectorySearchOperands } from './searchOperands.js';
import { referenceReadOnlyCandidate } from './bash/readOnlyValidation.js';

export type LiteralBashRedirect = { op: '>' | '<' | '>&'; target: string; fd: number };
export type LiteralBashSegment = { text: string; words: string[]; operator?: '&&' | '||' | ';' | '|'; commandText?: string; redirects?: LiteralBashRedirect[] };

/** Reference per-subcommand permission model, bounded to literal AST nodes.
 * Preserve original quoting. Unsupported constructs never inherit a grant. */
export function splitLiteralBash(command: unknown, allowSafeRedirects = false): LiteralBashSegment[] | undefined {
  if (typeof command !== 'string' || !command.trim() || command.length > 8192 ||
      /[\x00-\x1f\x7f]/.test(command) || /[^\S ]/u.test(command) || /[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/u.test(command)) return;
  const segments: LiteralBashSegment[] = [];
  let start = 0, quote = '', redirectStart = -1, redirectEnd = -1;
  let redirects: LiteralBashRedirect[] = [];
  let escapedGroups: number[] = [];
  const add = (end: number, operator?: LiteralBashSegment['operator']) => {
    const text = command.slice(start, end).trim();
    if (redirects.length && command.slice(redirectEnd, end).trim()) return false;
    const commandText = redirects.length ? command.slice(start, redirectStart).trim() : text;
    // The reference treats escaped find grouping as argv, not a shell
    // subshell. Convert only scanner-proven standalone tokens for the
    // independent literal parser; retain original bytes for execution,
    // matching and comparison with the tree-sitter evidence.
    if (escapedGroups.length && !/^find /.test(commandText)) return false;
    let parserText = command.slice(start, redirects.length ? redirectStart : end);
    for (const absolute of [...escapedGroups].reverse()) {
      const offset = absolute - start;
      parserText = parserText.slice(0,offset) + "'" + parserText[offset+1] + "'" + parserText.slice(offset+2);
    }
    const node = parseShellCommand(parserText.trim(), { quotedPatterns: true });
    if (node.type !== 'command' || !node.words.length || segments.length >= 32) return false;
    segments.push({ text, words: node.words, operator, ...(redirects.length ? { commandText, redirects } : {}) });
    redirectStart = redirectEnd = -1;
    redirects = [];
    escapedGroups = [];
    return true;
  };
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (ch === '\\') {
      if (!allowSafeRedirects || quote || redirectStart >= 0 ||
          (i !== start && command[i-1] !== ' ') ||
          !['(',')'].includes(command[i+1] ?? '') ||
          (i+2 < command.length && command[i+2] !== ' ')) return;
      escapedGroups.push(i);
      i++;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = '';
      else if (quote === '"' && (ch === '$' || ch === '\x60')) return;
      continue;
    }
    // Only unquoted, token-boundary suffix redirections. Preserve the raw
    // command for execution and require independent AST equality at the Host.
    if (allowSafeRedirects && (i === start || command[i - 1] === ' ')) {
      const match = /^(?:(?:([12]?)>[ ]*\/dev\/null)|(<[ ]*\/dev\/null)|(2>&1))(?= |$|[|;&])/.exec(command.slice(i));
      if (match) {
        if (redirects.length && command.slice(redirectEnd, i).trim()) return;
        if (redirectStart < 0) redirectStart = i;
        redirects.push(match[3] ? {op:'>&',target:'1',fd:2} :
          match[2] ? {op:'<',target:'/dev/null',fd:0} : {op:'>',target:'/dev/null',fd:match[1] ? Number(match[1]) : 1});
        redirectEnd = i + match[0].length;
        i = redirectEnd - 1;
        continue;
      }
    }
    if (ch === "'" || ch === '"') { quote = ch; continue; }
    if (/[$\x60<>(){}\[\]*?!#~]/.test(ch)) return;
    if (ch === '&' || ch === '|' || ch === ';') {
      const two = command.slice(i, i + 2);
      const op = two === '&&' || two === '||' ? two : ch === '|' || ch === ';' ? ch : undefined;
      if (!op || !add(i, op)) return;
      i += op.length - 1;
      start = i + 1;
    }
  }
  if (quote || !add(command.length)) return;
  return segments;
}
export type BashReadOnly = { paths: string[]; filesOnly?: boolean; git?: boolean; requiresTraversal?: boolean };
const safePath = (v: string) => !!v && !v.startsWith('-') && !v.startsWith('/') &&
  !v.includes(':') && !v.includes('~') && !v.split('/').includes('..') && !/[\x00-\x1f\x7f]/.test(v);
const fileOperands = (values: string[], allowFlags: RegExp, pathAllowed = safePath): string[] | undefined => {
  const paths: string[] = [];
  let options = true;
  for (const v of values) {
    if (options && v === '--') { options = false; continue; }
    if (options && v.startsWith('-')) { if (!allowFlags.test(v)) return; continue; }
    if (!pathAllowed(v)) return;
    paths.push(v);
  }
  return paths;
};

/** Reference shared Git flag map, with a bounded Host path-checked subset.
 * Recursive search and unsupported options remain interactive. */
export function literalBashReadOnly(segment: LiteralBashSegment, hostScopedPaths = false, pipelineInput = false): BashReadOnly | undefined {
  const [exe, ...args] = segment.words;
  const commandText = segment.commandText ?? segment.text;
  if (!/^[a-z]+$/.test(exe) || !(commandText === exe || commandText.startsWith(exe + ' '))) return;
  // Absolute operands and cd are only candidates when a trusted Host
  // validates every effective path. Do not confer authority in the parser.
  const pathAllowed = (value: string) => safePath(value) || (hostScopedPaths &&
    value.startsWith('/') && !value.startsWith('//') && safePath(value.slice(1)));
  if (exe === 'cd' && hostScopedPaths && args.length === 1 && pathAllowed(args[0])) return { paths: args };
  if (['pwd', 'whoami'].includes(exe) && !args.length) return { paths: [] };
  if (exe === 'echo' && args.every(v => /^[a-zA-Z0-9 _=.-]*$/.test(v))) return { paths: [] };
  if (exe === 'ls') {
    const paths = fileOperands(args, /^-[alh1trSFiud]+$/, pathAllowed);
    return paths ? { paths: paths.length ? paths : ['.'] } : undefined;
  }
  if (['cat','wc','head','tail'].includes(exe)) {
    const rest = [...args];
    if (['head','tail'].includes(exe) && rest[0] === '-n' && /^\d{1,7}$/.test(rest[1] ?? '')) rest.splice(0,2);
    const flags = exe === 'cat' ? /^-[nbEsTuv]+$/ : exe === 'wc' ? /^-[clmwL]+$/ : /^-(?:n\d{1,7}|\d{1,7})$/;
    const paths = fileOperands(rest, flags, pathAllowed);
    return paths ? { paths, filesOnly: true } : undefined;
  }
  // Existing reference flag table + bounded operand grammar, rather than
  // treating a known executable name as sufficient permission evidence.
  if (hostScopedPaths && exe === 'sort') {
    const paths = fileOperands(args, /^(?:-[bdfghinrRMsuvVz]+|--(?:reverse|unique|numeric-sort|ignore-case|stable))$/, pathAllowed);
    if (paths && referenceReadOnlyCandidate(commandText, segment.words)) return { paths, filesOnly: true };
    return;
  }
  if (hostScopedPaths && ['stat','realpath','readlink'].includes(exe)) {
    const paths = fileOperands(args, /^(?!)$/, pathAllowed);
    return paths?.length ? { paths } : undefined;
  }
  if (hostScopedPaths && exe === 'diff') {
    const paths = fileOperands(args, /^-[uicqbBw]+$/, pathAllowed);
    return paths?.length === 2 ? { paths, filesOnly: true } : undefined;
  }
  if (hostScopedPaths && ['basename','dirname'].includes(exe) && args.length === 1 && pathAllowed(args[0])) return { paths: [] };
  if (exe === 'grep' || exe === 'rg') return literalSearchOperands(exe, args, pathAllowed, pipelineInput);
  if (exe === 'find') return literalFindOperands(args, pathAllowed);
  if (hostScopedPaths && ['fd','fdfind','tree'].includes(exe)) {
    if (!referenceReadOnlyCandidate(commandText,segment.words)) return;
    return literalDirectorySearchOperands(exe as 'fd'|'fdfind'|'tree',args,pathAllowed);
  }
  if (exe !== 'git') return;
  const [sub, ...rest] = args;
  if (sub === 'remote' && rest.every(v => v === '-v' || v === '--verbose')) return { paths: [], git: true };
  if (sub === 'branch' && rest.every(v => /^(?:-[alrv]+|--list|--all|--remotes|--show-current)$/.test(v))) return { paths: [], git: true };
  if (!['status','diff','log','show'].includes(sub)) return;
  const config = GIT_READ_ONLY_COMMANDS['git ' + sub];
  if (!config) return;
  if (rest.some(v => /^(?:-O|--(?:no-index|ext-diff|textconv|output|relative|word-diff-regex|format|pretty)(?:=|$))/.test(v))) return;
  const normalized = rest.map(v => /^-\d{1,7}$/.test(v) && sub === 'log' ? '--max-count=' + v.slice(1)
    : v === '-sb' || v === '-bs' ? '--short' : /^--porcelain=v[12]$/.test(v) ? '--porcelain' : v);
  if (!validateFlags(normalized, 0, config, { commandName: 'git', rawCommand: segment.text }) ||
      config.additionalCommandIsDangerousCallback?.(segment.text, rest)) return;
  const paths = rest.filter(v => !v.startsWith('-'));
  if (!paths.every(safePath)) return;
  return { paths, git: true };
}
