/** Skill prompt argument substitution; never evaluates a shell command.
 * parseArgumentNames and generateProgressiveArgumentHint are ported from
 * the reference argumentSubstitution.ts. Ocean's text tokenizer keeps
 * variable syntax literal and does not require a shell-quote dependency. */
export function parseArguments(args: string): string[] {
  if (!args || !args.trim()) return [];
  const tokens: string[] = [];
  let token = '', quote: '"' | "'" | undefined, started = false;
  const flush = () => { if (started) tokens.push(token); token = ''; started = false; };
  for (let i = 0; i < args.length; i++) {
    const ch = args[i];
    if (ch === '\\' && quote !== "'") {
      if (i + 1 === args.length) return args.split(/\s+/).filter(Boolean);
      token += args[++i]; started = true; continue;
    }
    if (quote) {
      if (ch === quote) quote = undefined; else token += ch;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; started = true; continue; }
    if (/\s/.test(ch)) { flush(); continue; }
    token += ch; started = true;
  }
  if (quote) return args.split(/\s+/).filter(Boolean);
  flush();
  return tokens;
}

export function parseArgumentNames(
  argumentNames: string | string[] | undefined,
): string[] {
  if (!argumentNames) {
    return []
  }

  // Filter out empty strings and numeric-only names (which conflict with $0, $1 shorthand)
  const isValidName = (name: string): boolean =>
    typeof name === 'string' && name.trim() !== '' && !/^\d+$/.test(name)

  if (Array.isArray(argumentNames)) {
    return argumentNames.filter(isValidName)
  }
  if (typeof argumentNames === 'string') {
    return argumentNames.split(/\s+/).filter(isValidName)
  }
  return []
}

/**
 * Generate argument hint showing remaining unfilled args.
 * @param argNames - Array of argument names from frontmatter
 * @param typedArgs - Arguments the user has typed so far
 * @returns Hint string like "[arg2] [arg3]" or undefined if all filled
 */
export function generateProgressiveArgumentHint(
  argNames: string[],
  typedArgs: string[],
): string | undefined {
  const remaining = argNames.slice(typedArgs.length)
  if (remaining.length === 0) return undefined
  return remaining.map(name => `[${name}]`).join(' ')
}

/** Reference placeholder semantics, with one-pass literal replacement.
 * Argument text is data, not another template or executable script. */
export function substituteArguments(
  content: string,
  args: string | undefined,
  appendIfNoPlaceholder = true,
  argumentNames: string[] = [],
): string {
  if (args === undefined || args === null) return content;
  const parsedArgs = parseArguments(args);
  const names = new Map(argumentNames.map((name, index) => [name, index]));
  // Escape regex metacharacters in user-supplied frontmatter names.
  const escaped = [...names.keys()].filter(name => name && name !== 'ARGUMENTS')
    .sort((a, b) => b.length - a.length)
    .map(name => name.replace(/[.*+?^$\{\}()|[\]\\]/g, '\\$&'));
  const pattern = new RegExp('\\$ARGUMENTS\\[(\\d+)\\]|\\$(\\d+)(?!\\w)|\\$ARGUMENTS(?![\\[\\w])' +
    (escaped.length ? '|\\$(' + escaped.join('|') + ')(?![\\[\\w])' : ''), 'g');
  let matched = false;
  const result = content.replace(pattern, (match, indexed, short, named) => {
    matched = true;
    if (indexed !== undefined || short !== undefined) return parsedArgs[Number(indexed ?? short)] ?? '';
    // With no named capture group, the third callback argument is the
    // match offset, not a name. The full placeholder always uses raw args.
    if (match === '$ARGUMENTS') return args;
    if (typeof named === 'string') return parsedArgs[names.get(named)!] ?? '';
    return args;
  });
  return !matched && appendIfNoPlaceholder && args ? result + '\n\nARGUMENTS: ' + args : result;
}
