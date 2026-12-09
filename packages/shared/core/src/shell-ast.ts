import parse from 'bash-parser';
export type ShellNode = { type: 'command'; words: string[] } | { type: 'unsupported'; reason: string };

/** Reference parseForSecurity prechecks: reject parser/shell word-boundary
 * differentials before deriving literal authority. Quoted glob characters
 * can be data; unquoted globs remain executable shell expansion. */
function literalPatternContext(source: string): boolean {
  let quote = '';
  for (const ch of source) {
    if (ch === '\\') return false;
    if (quote) {
      if (ch === quote) quote = '';
      else if (quote === '"' && (ch === '
export function parseShellCommand(source: string, options?: { quotedPatterns?: boolean }): ShellNode {
  if (source.length > 8192 || /[\0\r\n]/.test(source)) return { type: 'unsupported', reason: 'size or control character' };
  if (/[^\S \t]/u.test(source) || /[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/u.test(source))
    return { type: 'unsupported', reason: 'ambiguous shell whitespace' };
  const quotedPatterns = options?.quotedPatterns === true && literalPatternContext(source);
  try {
    const script = parse(source);
    if (script.type !== 'Script' || script.commands?.length !== 1) return { type: 'unsupported', reason: 'compound command' };
    const command = script.commands[0];
    if (command.type !== 'Command' || command.async || command.prefix?.length || !command.name) return { type: 'unsupported', reason: 'nonliteral command' };
    const nodes = [command.name, ...(command.suffix ?? [])];
    if (nodes.some(node => node.type !== 'Word' || node.expansion?.length || typeof node.text !== 'string' || (!quotedPatterns && /[*?\[\]~]/.test(node.text)))) {
      return { type: 'unsupported', reason: 'redirect or expansion' };
    }
    return { type: 'command', words: nodes.map(node => node.text) };
  } catch { return { type: 'unsupported', reason: 'unsupported Bash syntax' }; }
}
 || ch === '\x60')) return false;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
    } else if (/[*?\[\]~$<>(){}#\x60]/.test(ch)) {
      return false;
    }
  }
  return !quote;
}

/** Parse actual Bash syntax; only literal simple commands can be auto-allowed. */
export function parseShellCommand(source: string): ShellNode {
  if (source.length > 8192 || /[\0\r\n]/.test(source)) return { type: 'unsupported', reason: 'size or control character' };
  try {
    const script = parse(source);
    if (script.type !== 'Script' || script.commands?.length !== 1) return { type: 'unsupported', reason: 'compound command' };
    const command = script.commands[0];
    if (command.type !== 'Command' || command.async || command.prefix?.length || !command.name) return { type: 'unsupported', reason: 'nonliteral command' };
    const nodes = [command.name, ...(command.suffix ?? [])];
    if (nodes.some(node => node.type !== 'Word' || node.expansion?.length || typeof node.text !== 'string' || /[*?\[\]~]/.test(node.text))) {
      return { type: 'unsupported', reason: 'redirect or expansion' };
    }
    return { type: 'command', words: nodes.map(node => node.text) };
  } catch { return { type: 'unsupported', reason: 'unsupported Bash syntax' }; }
}


/** Restriction-only evidence from actual nested AST command nodes. Never
 * grant Allow based on this traversal; unresolved arguments stop a prefix. */
export function collectShellRestrictionCommands(source: unknown): string[] {
  if (typeof source !== 'string' || source.length > 8192 || source.includes('\0')) return [];
  try {
    const pending: unknown[] = [parse(source)];
    const visited = new Set<object>();
    const commands = new Set<string>();
    while (pending.length && visited.size < 2048 && commands.size < 64) {
      const value = pending.pop();
      if (!value || typeof value !== 'object' || visited.has(value)) continue;
      visited.add(value);
      const node = value as Record<string, unknown>;
      if (node.type === 'Command' && node.name && typeof node.name === 'object') {
        const args: string[] = [];
        for (const word of [node.name, ...(Array.isArray(node.suffix) ? node.suffix : [])]) {
          if (!word || typeof word !== 'object') break;
          const item = word as Record<string,unknown>;
          if (item.type === 'Redirect') continue;
          if (item.type !== 'Word' || typeof item.text !== 'string' ||
              (Array.isArray(item.expansion) && item.expansion.length)) break;
          args.push(item.text);
        }
        if (args.length && args[0] && !/[\x00-\x1f\x7f]/.test(args.join(' '))) commands.add(args.join(' '));
      }
      // Walk structural objects and CommandExpansion.commandAST, never
      // interpret arbitrary string arguments as shell source.
      for (const [key, child] of Object.entries(node)) {
        if (key !== 'loc' && key !== 'arithmeticAST' && child && typeof child === 'object') pending.push(child);
      }
    }
    return [...commands];
  } catch {
    return [];
  }
}
