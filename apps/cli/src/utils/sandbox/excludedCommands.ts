import { parseShellPermissionRule, matchShellWildcardPattern, parseShellCommand, collectShellRestrictionCommands, analyzeReferenceBash } from '@ocean/core';

// Adapted from reference BashTool/bashPermissions.ts and shouldUseSandbox.ts.
// Matching is a convenience classifier, not proof that a command is safe.
const BINARY_HIJACK_VARS = /^(LD_|DYLD_|PATH$)/;
function stripCommentLines(command: string): string {
  const lines = command.split('\n')
  const nonCommentLines = lines.filter(line => {
    const trimmed = line.trim()
    // Keep lines that are not empty and don't start with #
    return trimmed !== '' && !trimmed.startsWith('#')
  })

  // If all lines were comments/empty, return original
  if (nonCommentLines.length === 0) {
    return command
  }

  return nonCommentLines.join('\n')
}

export function stripAllLeadingEnvVars(
  command: string,
  blocklist?: RegExp,
): string {
  // Broader value pattern for deny-rule stripping. Handles:
  //
  // - Standard assignment (FOO=bar), append (FOO+=bar), array (FOO[0]=bar)
  // - Single-quoted values: '[^'\n\r]*' — bash suppresses all expansion
  // - Double-quoted values with backslash escapes: "(?:\\.|[^"$`\\\n\r])*"
  //   In bash double quotes, only \$, \`, \", \\, and \newline are special.
  //   Other \x sequences are harmless, so we allow \. inside double quotes.
  //   We still exclude raw $ and ` (without backslash) to block expansion.
  // - Unquoted values: excludes shell metacharacters, allows backslash escapes
  // - Concatenated segments: FOO='x'y"z" — bash concatenates adjacent segments
  //
  // SECURITY: Trailing whitespace MUST be [ \t]+ (horizontal only), NOT \s+.
  //
  // The outer * matches one atomic unit per iteration: a complete quoted
  // string, a backslash-escape pair, or a single unquoted safe character.
  // The inner double-quote alternation (?:...|...)* is bounded by the
  // closing ", so it cannot interact with the outer * for backtracking.
  //
  // Note: $ is excluded from unquoted/double-quoted value classes to block
  // dangerous forms like $(cmd), ${var}, and $((expr)). This means
  // FOO=$VAR is not stripped — adding $VAR matching creates ReDoS risk
  // (CodeQL #671) and $VAR bypasses are low-priority.
  const ENV_VAR_PATTERN =
    /^([A-Za-z_][A-Za-z0-9_]*(?:\[[^\]]*\])?)\+?=(?:'[^'\n\r]*'|"(?:\\.|[^"$`\\\n\r])*"|\\.|[^ \t\n\r$`;|&()<>\\\\'"])*[ \t]+/

  let stripped = command
  let previousStripped = ''

  while (stripped !== previousStripped) {
    previousStripped = stripped
    stripped = stripCommentLines(stripped)

    const m = stripped.match(ENV_VAR_PATTERN)
    if (!m) continue
    if (blocklist?.test(m[1]!)) break
    stripped = stripped.slice(m[0].length)
  }

  return stripped.trim()
}

function stripSafeWrappers(command: string): string {
  const SAFE_WRAPPER_PATTERNS = [
    // timeout: enumerate GNU long flags — no-value (--foreground,
    // --preserve-status, --verbose), value-taking in both =fused and
    // space-separated forms (--kill-after=5, --kill-after 5, --signal=TERM,
    // --signal TERM). Short: -v (no-arg), -k/-s with separate or fused value.
    // SECURITY: flag VALUES use allowlist [A-Za-z0-9_.+-] (signals are
    // TERM/KILL/9, durations are 5/5s/10.5). Previously [^ \t]+ matched
    // $ ( ) ` | ; & — `timeout -k$(id) 10 ls` stripped to `ls`, matched
    // Bash(ls:*), while bash expanded $(id) during word splitting BEFORE
    // timeout ran. Contrast ENV_VAR_PATTERN below which already allowlists.
    /^timeout[ \t]+(?:(?:--(?:foreground|preserve-status|verbose)|--(?:kill-after|signal)=[A-Za-z0-9_.+-]+|--(?:kill-after|signal)[ \t]+[A-Za-z0-9_.+-]+|-v|-[ks][ \t]+[A-Za-z0-9_.+-]+|-[ks][A-Za-z0-9_.+-]+)[ \t]+)*(?:--[ \t]+)?\d+(?:\.\d+)?[smhd]?[ \t]+/,
    /^time[ \t]+(?:--[ \t]+)?/,
    // SECURITY: keep in sync with checkSemantics wrapper-strip (ast.ts
    // ~:1990-2080) AND stripWrappersFromArgv (pathValidation.ts ~:1260).
    // Previously this pattern REQUIRED `-n N`; checkSemantics already handled
    // bare `nice` and legacy `-N`. Asymmetry meant checkSemantics exposed the
    // wrapped command to semantic checks but deny-rule matching and the cd+git
    // gate saw the wrapper name. `nice rm -rf /` with Bash(rm:*) deny became
    // ask instead of deny; `cd evil && nice git status` skipped the bare-repo
    // RCE gate. PR #21503 fixed stripWrappersFromArgv; this was missed.
    // Now matches: `nice cmd`, `nice -n N cmd`, `nice -N cmd` (all forms
    // checkSemantics strips).
    /^nice(?:[ \t]+-n[ \t]+-?\d+|[ \t]+-\d+)?[ \t]+(?:--[ \t]+)?/,
    // stdbuf: fused short flags only (-o0, -eL). checkSemantics handles more
    // (space-separated, long --output=MODE), but we fail-closed on those
    // above so not over-stripping here is safe. Main need: `stdbuf -o0 cmd`.
    /^stdbuf(?:[ \t]+-[ioe][LN0-9]+)+[ \t]+(?:--[ \t]+)?/,
    /^nohup[ \t]+(?:--[ \t]+)?/,
  ] as const
  let stripped = command;
  let previous = '';
  while (stripped !== previous) {
    previous = stripped;
    for (const pattern of SAFE_WRAPPER_PATTERNS) stripped = stripped.replace(pattern, '');
  }
  return stripped.trim();
}

/** Bounded lexical subset of reference splitCommand_DEPRECATED. Quoted
 * separators are retained. Unsupported syntax never authorizes an exemption. */
function splitCandidates(command: string): string[] {
  const parts = [command.trim()];
  let quote = '', start = 0;
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (c === '\\' && quote !== "'") { i++; continue; }
    if (quote) { if (c === quote) quote = ''; continue; }
    if (c === "'" || c === '"' || c.charCodeAt(0) === 96) { quote = c; continue; }
    if (';&|\n\r'.includes(c)) {
      const part = command.slice(start, i).trim();
      if (part) parts.push(part);
      start = i + 1;
    }
  }
  if (!quote && start) parts.push(command.slice(start).trim());
  return [...new Set(parts.filter(Boolean))];
}

/** Restriction-only candidates, adapted from reference BashTool
 * bashPermissions.ts and pathValidation.ts. Reuse existing lexical splitting
 * and wrapper/env stripping. Never use these lossy candidates for Allow. */
export function bashRestrictionCandidates(command: unknown): string[] {
  if (typeof command !== 'string' || command.length > 8192) return [];
  const seen = new Set<string>();
  const reference = analyzeReferenceBash(command);
  const referenceCommands = reference.kind === 'simple'
    ? reference.commands.flatMap(item => [item.command.text, item.argv.join(' '), item.command.argv.join(' ')]) : [];
  const pending = [...splitCandidates(command), ...collectShellRestrictionCommands(command), ...referenceCommands];
  for (let i = 0; i < pending.length; i++) {
    if (seen.size >= 128) break;
    const cmd = pending[i].trim();
    if (!cmd || seen.has(cmd)) continue;
    seen.add(cmd);
    // Unlike sandbox exclusions, explicit restrictions also apply when
    // an assignment changes executable resolution (e.g. PATH).
    pending.push(stripAllLeadingEnvVars(cmd), stripSafeWrappers(cmd));
    const parsed = parseShellCommand(cmd);
    if (parsed.type !== 'command') continue;
    const words = parsed.words;
    if (!words.length || words.some(word => !word || /[\x00-\x1f\x7f]/.test(word))) continue;
    pending.push(words.join(' '));
    const [exe, ...args] = words;
    if (exe === 'command') {
      let j = 0;
      if (args[j] === '-p') j++;
      if (args[j] === '--') j++;
      if (args[j] && !args[j].startsWith('-')) pending.push(args.slice(j).join(' '));
    }
    if (exe === 'env') {
      let j = 0;
      while (j < args.length) {
        const arg = args[j];
        if (arg === '--') { j++; break; }
        if (arg === '-i' || arg === '-v' || arg === '--ignore-environment') { j++; continue; }
        if ((arg === '-u' || arg === '--unset') && /^[A-Za-z_][A-Za-z0-9_]*$/.test(args[j+1] ?? '')) { j += 2; continue; }
        if (/^(?:--unset=[A-Za-z_][A-Za-z0-9_]*|[A-Za-z_][A-Za-z0-9_]*=.*)$/.test(arg)) { j++; continue; }
        break;
      }
      if (args[j] && !args[j].startsWith('-')) pending.push(args.slice(j).join(' '));
    }
    if (exe === 'stdbuf') {
      let j = 0;
      while (j < args.length) {
        if (/^-[ioe]$/.test(args[j]) && /^[A-Za-z0-9]+$/.test(args[j+1] ?? '')) { j += 2; continue; }
        if (/^(?:-[ioe][A-Za-z0-9]+|--(?:input|output|error)=[A-Za-z0-9]+)$/.test(args[j])) { j++; continue; }
        break;
      }
      if (args[j] === '--') j++;
      if (j && args[j] && !args[j].startsWith('-')) pending.push(args.slice(j).join(' '));
    }
  }
  return [...seen];
}

export function containsExcludedCommand(command: string, patterns: readonly string[]): boolean {
  if (!patterns.length) return false;
  if (command.length > 8192 || patterns.length > 128) throw new Error('Sandbox exclusion matching limit exceeded');
  for (const subcommand of splitCandidates(command)) {
    const candidates = [subcommand];
    const seen = new Set(candidates);
    for (let i = 0; i < candidates.length; i++) {
      if (candidates.length > 64) throw new Error('Sandbox exclusion matching limit exceeded');
      const cmd = candidates[i];
      for (const next of [stripAllLeadingEnvVars(cmd, BINARY_HIJACK_VARS), stripSafeWrappers(cmd)]) {
        if (next && !seen.has(next)) { seen.add(next); candidates.push(next); }
      }
    }
    for (const pattern of patterns) {
      const rule = parseShellPermissionRule(pattern);
      for (const cand of candidates) {
        if (rule.type === 'prefix' && (cand === rule.prefix || cand.startsWith(rule.prefix + ' '))) return true;
        if (rule.type === 'exact' && cand === rule.command) return true;
        if (rule.type === 'wildcard' && matchShellWildcardPattern(rule.pattern, cand)) return true;
      }
    }
  }
  return false;
}
