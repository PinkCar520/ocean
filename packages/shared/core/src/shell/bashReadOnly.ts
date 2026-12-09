import { GIT_READ_ONLY_COMMANDS, validateFlags } from './readOnlyValidation.js';
import { parseShellCommand } from '../shell-ast.js';

export type LiteralBashSegment = { text: string; words: string[]; operator?: '&&' | '||' | ';' | '|' };

/** Reference per-subcommand permission model, bounded to literal AST nodes.
 * Preserve original quoting. Unsupported constructs never inherit a grant. */
export function splitLiteralBash(command: unknown): LiteralBashSegment[] | undefined {
  if (typeof command !== 'string' || !command.trim() || command.length > 8192 ||
      /[\x00-\x1f\x7f\\]/.test(command)) return;
  const segments: LiteralBashSegment[] = [];
  let start = 0, quote = '';
  const add = (end: number, operator?: LiteralBashSegment['operator']) => {
    const text = command.slice(start, end).trim();
    const node = parseShellCommand(text);
    if (node.type !== 'command' || !node.words.length || segments.length >= 32) return false;
    segments.push({ text, words: node.words, operator });
    return true;
  };
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (quote) {
      if (ch === quote) quote = '';
      else if (quote === '"' && (ch === '$' || ch === '\x60')) return;
      continue;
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
export type BashReadOnly = { paths: string[]; filesOnly?: boolean; git?: boolean };
const safePath = (v: string) => !!v && !v.startsWith('-') && !v.startsWith('/') &&
  !v.includes(':') && !v.includes('~') && !v.split('/').includes('..') && !/[\x00-\x1f\x7f]/.test(v);
const fileOperands = (values: string[], allowFlags: RegExp): string[] | undefined => {
  const paths: string[] = [];
  let options = true;
  for (const v of values) {
    if (options && v === '--') { options = false; continue; }
    if (options && v.startsWith('-')) { if (!allowFlags.test(v)) return; continue; }
    if (!safePath(v)) return;
    paths.push(v);
  }
  return paths;
};

/** Reference shared Git flag map, with a bounded Host path-checked subset.
 * Recursive search and unsupported options remain interactive. */
export function literalBashReadOnly(segment: LiteralBashSegment): BashReadOnly | undefined {
  const [exe, ...args] = segment.words;
  if (!/^[a-z]+$/.test(exe) || !(segment.text === exe || segment.text.startsWith(exe + ' '))) return;
  if (['pwd', 'whoami'].includes(exe) && !args.length) return { paths: [] };
  if (exe === 'echo' && args.every(v => /^[a-zA-Z0-9 _=.-]*$/.test(v))) return { paths: [] };
  if (exe === 'ls') {
    const paths = fileOperands(args, /^-[alh1trSFiud]+$/);
    return paths ? { paths: paths.length ? paths : ['.'] } : undefined;
  }
  if (['cat','wc','head','tail'].includes(exe)) {
    const rest = [...args];
    if (['head','tail'].includes(exe) && rest[0] === '-n' && /^\d{1,7}$/.test(rest[1] ?? '')) rest.splice(0,2);
    const flags = exe === 'cat' ? /^-[nbEsTuv]+$/ : exe === 'wc' ? /^-[clmwL]+$/ : /^-(?:n\d{1,7}|\d{1,7})$/;
    const paths = fileOperands(rest, flags);
    return paths ? { paths, filesOnly: true } : undefined;
  }
  if (exe === 'grep' || exe === 'rg') {
    let i = 0;
    while (i < args.length && /^-[inHFlwcq]+$/.test(args[i])) i++;
    if (args[i] === '--') i++;
    const pattern = args[i++];
    if (!pattern || pattern.startsWith('-')) return;
    const paths = args.slice(i);
    if (paths.length && paths.every(safePath)) return { paths, filesOnly: true };
    return;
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
