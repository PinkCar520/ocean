import { parseShellCommand } from '../../shell-ast.js';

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
