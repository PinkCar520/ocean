/** Reference powershellPermissions.ts: post-parse guard collection and
 * ordered decision reduction. Existing Ocean policy/path ports remain the
 * authoritative host adapters, not a separate permission engine.
 */
import { powerShellDenyFragments, isDangerousPowerShellRemovalRawPath, type PowerShellAstEvidence, type PowerShellReadOnlySegment } from './ast.js';
import { adaptPowerShellSecurityEvidence, PS_TOKENIZER_DASH_CHARS, resolveToCanonical } from './readOnlyValidation.js';
import { referencePowerShellSecurity } from './security.js';
import { referencePowerShellGitSafety } from './gitSafety.js';
import { containsVulnerableUncPath } from '../shell/readOnlyValidation.js';

export type PowerShellPermissionDecision = { behavior: 'deny' | 'ask' | 'allow' | 'passthrough'; message?: string };
type PermissionResult = PowerShellPermissionDecision;

/** Reference collect-then-reduce precedence; first of each behavior wins. */
export function reducePowerShellDecisions<T extends PowerShellPermissionDecision>(decisions: readonly T[]): T | undefined {
  const deniedDecision = decisions.find(d => d.behavior === 'deny')
  if (deniedDecision !== undefined) {
    return deniedDecision
  }
  const askDecision = decisions.find(d => d.behavior === 'ask')
  if (askDecision !== undefined) {
    return askDecision
  }
  const allowDecision = decisions.find(d => d.behavior === 'allow')
  if (allowDecision !== undefined) {
    return allowDecision
  }
  return undefined
}

/** Reference pre/post-parse security and resolved-argument guard branches.
 * No positive authorization is granted by these checks.
 */
export async function collectPowerShellGuardDecisions(evidence: PowerShellAstEvidence, cwd: string): Promise<PowerShellPermissionDecision[]> {
  const decisions: PermissionResult[] = [];
  if (containsVulnerableUncPath(evidence.source)) {
    decisions.push({ behavior: 'ask', message: 'Command contains a UNC path that could trigger network requests' });
  }
  const safetyResult = referencePowerShellSecurity(evidence);
  if (safetyResult.behavior !== 'passthrough') {
    decisions.push({ behavior: 'ask', message: safetyResult.message ?? 'This command contains patterns that could pose security risks and requires approval' });
  }
  if (evidence.hasUsingStatements) {
    decisions.push({ behavior: 'ask', message: 'Command contains a using statement that may load external code (module or assembly)' });
  }
  if (evidence.hasScriptRequirements) {
    decisions.push({ behavior: 'ask', message: 'Command contains a #Requires directive that may trigger module loading' });
  }
  const parsed = adaptPowerShellSecurityEvidence(evidence);
  const NON_FS_PROVIDER_PATTERN =
    /^(?:[\w.]+\\)?(env|hklm|hkcu|function|alias|variable|cert|wsman|registry)::?/i
  function extractProviderPathFromArg(arg: string): string {
    // Handle colon parameter syntax: -Path:env:HOME → extract 'env:HOME'.
    // SECURITY: PowerShell's tokenizer accepts en-dash/em-dash/horizontal-bar
    // (U+2013/2014/2015) as parameter prefixes. `–Path:env:HOME` (en-dash)
    // must also strip the `–Path:` prefix or NON_FS_PROVIDER_PATTERN won't
    // match (pattern is `^(env|...):` which fails on `–Path:env:...`).
    let s = arg
    if (s.length > 0 && PS_TOKENIZER_DASH_CHARS.has(s[0]!)) {
      const colonIdx = s.indexOf(':', 1) // skip the leading dash
      if (colonIdx > 0) {
        s = s.substring(colonIdx + 1)
      }
    }
    // Strip backtick escapes before matching: `Registry`::HKLM\...` has a
    // backtick before `::` that the PS tokenizer removes at runtime but that
    // would otherwise prevent the ^-anchored pattern from matching.
    return s.replace(/`/g, '')
  }
  function providerOrUncDecisionForArg(arg: string): PermissionResult | null {
    const value = extractProviderPathFromArg(arg)
    if (NON_FS_PROVIDER_PATTERN.test(value)) {
      return {
        behavior: 'ask',
        message: `Command argument '${arg}' uses a non-filesystem provider path and requires approval`,
      }
    }
    if (containsVulnerableUncPath(value)) {
      return {
        behavior: 'ask',
        message: `Command argument '${arg}' contains a UNC path that could trigger network requests`,
      }
    }
    return null
  }
  providerScan: for (const statement of parsed.statements) {
    for (const cmd of statement.commands) {
      if (cmd.elementType !== 'CommandAst') continue
      for (const arg of cmd.args) {
        const decision = providerOrUncDecisionForArg(arg)
        if (decision !== null) {
          decisions.push(decision)
          break providerScan
        }
      }
    }
    if (statement.nestedCommands) {
      for (const cmd of statement.nestedCommands) {
        for (const arg of cmd.args) {
          const decision = providerOrUncDecisionForArg(arg)
          if (decision !== null) {
            decisions.push(decision)
            break providerScan
          }
        }
      }
    }
  }
  if (await referencePowerShellGitSafety(evidence, cwd)) {
    decisions.push({ behavior: 'ask', message: 'Git repository safety requires approval' });
  }
  if (evidence.fileRedirections?.length) {
    decisions.push({ behavior: 'ask', message: 'Command contains file redirections that could write to arbitrary paths' });
  }
  return decisions;
}

/** Host rule adapter: keeps the live managed/session policy authoritative. */
type EvaluateRule = (input: Record<string, unknown>) => { action: 'allow' | 'deny' | 'ask'; source: string };

/** Reference parse-failed restriction scan; no exact Allow escape hatch. */
export function collectPowerShellFallbackDecisions(input: { command: string }, evaluate: EvaluateRule): PowerShellPermissionDecision[] {
  const decisions: PowerShellPermissionDecision[] = [];
  for (const command of powerShellDenyFragments(input.command)) {
    const firstTok = command.split(/\s+/)[0] ?? '';
    if (resolveToCanonical(firstTok) === 'remove-item') {
      for (const arg of command.split(/\s+/).slice(1)) {
        if (PS_TOKENIZER_DASH_CHARS.has(arg[0] ?? '')) continue;
        if (isDangerousPowerShellRemovalRawPath(arg)) decisions.push({ behavior: 'deny', message: 'Dangerous system path removal' });
      }
    }
    if (evaluate({ ...input, command }).action === 'deny') decisions.push({ behavior: 'deny' });
  }
  decisions.push({ behavior: 'ask' });
  return decisions;
}

/** Reference per-subcommand deny/ask collection, using raw and canonical
 * command forms. Preserve Ocean's explicit full-script allow coverage gate.
 * A subcommand's default Ask is not an explicit deny/ask rule.
 */
export function collectPowerShellRuleDecisions(
  input: { command: string }, evidence: PowerShellAstEvidence, evaluate: EvaluateRule,
  segments?: readonly PowerShellReadOnlySegment[],
): PowerShellPermissionDecision[] {
  const decisions: PowerShellPermissionDecision[] = [];
  const full = evaluate(input);
  if (full.action === 'deny' || (full.action === 'ask' && full.source !== 'default')) {
    decisions.push({ behavior: full.action });
  }
  const parsed = adaptPowerShellSecurityEvidence(evidence);
  for (const element of parsed.statements.flatMap(s => [...s.commands, ...(s.nestedCommands ?? [])])) {
    if (!element.text || !element.name) { decisions.push({ behavior: 'ask' }); continue; }
    const canonicalSubCmd = element.name !== '' ? [element.name, ...element.args].join(' ') : null;
    const raw = evaluate({ ...input, command: element.text });
    const canonical = canonicalSubCmd === null ? raw : evaluate({ ...input, command: canonicalSubCmd });
    if (raw.action === 'deny' || canonical.action === 'deny') {
      decisions.push({ behavior: 'deny' });
    } else if ((raw.action === 'ask' && raw.source !== 'default') ||
        (canonical.action === 'ask' && canonical.source !== 'default') ||
        (raw.action === 'ask' && full.action === 'allow' && !segments?.some(segment => segment.text === element.text && segment.outputOnly))) {
      decisions.push({ behavior: 'ask' });
    }
  }
  return decisions;
}
