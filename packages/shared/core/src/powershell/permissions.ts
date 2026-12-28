/** Reference powershellPermissions.ts: post-parse guard collection and
 * ordered decision reduction. Existing Ocean policy/path ports remain the
 * authoritative host adapters, not a separate permission engine.
 */
import { powerShellDenyFragments, isDangerousPowerShellRemovalRawPath, type PowerShellAstEvidence, type PowerShellReadOnlySegment } from './ast.js';
import { adaptPowerShellSecurityEvidence, adaptFlatPowerShellEvidence, PS_TOKENIZER_DASH_CHARS, resolveToCanonical, isSafeOutputCommand, isCwdChangingCmdlet, argLeaksValue, isAllowlistedCommand, isProvablySafeStatement, deriveSecurityFlags, type ParsedCommandElement, type ParsedPowerShellCommand } from './readOnlyValidation.js';
import { referencePowerShellSecurity } from './security.js';
import { referencePowerShellGitSafety } from './gitSafety.js';
import { checkPermissionMode, isSymlinkCreatingCommand } from './modeValidation.js';
import { suggestionForExactCommand } from './ruleMatching.js';
import type { PermissionUpdate } from '../shell/ruleMatching.js';
import type { AutoPolicies, PermissionMode } from '../permission-policy.js';
import { resolve } from 'node:path';
const POWERSHELL_TOOL_NAME = 'PowerShell';
import { containsVulnerableUncPath } from '../shell/readOnlyValidation.js';

export type PowerShellPermissionDecision = { behavior: 'deny' | 'ask' | 'allow' | 'passthrough'; message?: string };
type PermissionResult = PowerShellPermissionDecision & { updatedInput?: { command: string }; decisionReason?: { type: 'other'; reason: string } | { type: 'rule'; rule: unknown }; suggestions?: PermissionUpdate[] };
function createPermissionRequestMessage(_tool: string, reason?: { type: 'other'; reason: string }): string { return reason?.reason ?? 'PowerShell command requires approval'; }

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

export type EvaluatePathRule = (operation: 'read' | 'write', path: string) => { action: 'allow' | 'deny' | 'ask'; source: string };

/** Literal path candidates recoverable without an AST: quoted strings and
 * bare tokens that look like paths. Used only to preserve explicit path
 * deny rules when native parsing fails; never to grant anything. */
export function powerShellFallbackPathCandidates(command: string): string[] {
  const candidates = new Set<string>();
  const add = (raw: string) => {
    let value = raw.trim();
    while (value && '([{'.includes(value[0])) value = value.slice(1);
    while (value && ')]};,'.includes(value[value.length - 1])) value = value.slice(0, -1);
    value = value.replace(/^FileSystem::/i, '');
    if (!value || value.startsWith('$') || PS_TOKENIZER_DASH_CHARS.has(value[0] ?? '')) return;
    candidates.add(value);
  };
  for (const match of command.matchAll(/'([^']*)'|"([^"]*)"/g)) add(match[1] ?? match[2] ?? '');
  for (const token of command.replace(/'[^']*'|"[^"]*"/g, ' ').split(/[\s|;&,(){}[\]]+/)) {
    if (/[./\\]/.test(token)) add(token);
  }
  return [...candidates];
}

/** Reference parse-failed restriction scan; no exact Allow escape hatch.
 * Path deny rules are checked against literal candidates so a parse
 * failure or timeout cannot downgrade an explicit deny to ask. */
export function collectPowerShellFallbackDecisions(
  input: { command: string }, evaluate: EvaluateRule,
  pathCheck?: { cwd: string; evaluatePath?: EvaluatePathRule },
): PowerShellPermissionDecision[] {
  const decisions: PowerShellPermissionDecision[] = [];
  if (pathCheck?.evaluatePath) {
    for (const candidate of powerShellFallbackPathCandidates(input.command)) {
      const target = resolve(pathCheck.cwd, candidate.replace(/[\\/]/g, '/'));
      if (pathCheck.evaluatePath('read', target).action === 'deny' ||
          pathCheck.evaluatePath('write', target).action === 'deny') {
        decisions.push({ behavior: 'deny', message: 'Path denied by rule' });
        break;
      }
    }
  }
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
    if (element.elementType !== 'CommandAst') continue;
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


type SubCommandInfo = {
  text: string
  element: ParsedCommandElement
  statement: ParsedPowerShellCommand['statements'][number] | null
  isSafeOutput: boolean
}

/**
 * Extract sub-commands that need independent permission checking from a parsed command.
 * Safe output cmdlets (Format-Table, Select-Object, etc.) are flagged but NOT
 * filtered out — step 4.4 still checks deny rules against them (deny always
 * wins), step 5 skips them for approval collection (they inherit the permission
 * of the preceding command).
 *
 * Also includes nested commands from control flow statements (if, for, foreach, etc.)
 * to ensure commands hidden inside control flow are checked.
 *
 * Returns sub-command info including both text and the parsed element for accurate
 * suggestion generation.
 */
function getSubCommandsForPermissionCheck(
  parsed: ParsedPowerShellCommand,
  originalCommand: string,
): SubCommandInfo[] {
  if (!parsed.valid) {
    // Return a fallback element for unparsed commands
    return [
      {
        text: originalCommand,
        element: {
          name: parsed.evidence.commands[0]?.name ?? '',
          nameType: 'unknown',
          elementType: 'CommandAst',
          args: [],
          elementTypes: [], children: [],
          text: originalCommand,
        },
        statement: null,
        isSafeOutput: false,
      },
    ]
  }

  const subCommands: SubCommandInfo[] = []

  // Check direct commands in pipelines
  for (const statement of parsed.statements) {
    for (const cmd of statement.commands) {
      // Only check actual commands (CommandAst), not expressions
      if (cmd.elementType !== 'CommandAst') {
        continue
      }
      subCommands.push({
        text: cmd.text,
        element: cmd,
        statement,
        // SECURITY: nameType gate — scripts\\Out-Null strips to Out-Null and
        // would match SAFE_OUTPUT_CMDLETS, but PowerShell runs the .ps1 file.
        // isSafeOutput: true causes step 5 to filter this command out of the
        // approval list, so it would silently execute. See isAllowlistedCommand.
        // SECURITY: args.length === 0 gate — Out-Null -InputObject:(1 > /etc/x)
        // was filtered as safe-output (name-only) → step-5 subCommands empty →
        // auto-allow → redirection inside paren writes file. Only zero-arg
        // Out-String/Out-Null/Out-Host invocations are provably safe.
        isSafeOutput:
          cmd.nameType !== 'application' &&
          isSafeOutputCommand(cmd.name) &&
          cmd.args.length === 0,
      })
    }

    // Also check nested commands from control flow statements
    if (statement.nestedCommands) {
      for (const cmd of statement.nestedCommands) {
        subCommands.push({
          text: cmd.text,
          element: cmd,
          statement,
          isSafeOutput:
            cmd.nameType !== 'application' &&
            isSafeOutputCommand(cmd.name) &&
            cmd.args.length === 0,
        })
      }
    }
  }

  if (subCommands.length > 0) {
    return subCommands
  }

  // Fallback for commands with no sub-commands
  return [
    {
      text: originalCommand,
      element: {
        name: parsed.evidence.commands[0]?.name ?? '',
        nameType: 'unknown',
        elementType: 'CommandAst',
        args: [],
        elementTypes: [], children: [],
        text: originalCommand,
      },
      statement: null,
      isSafeOutput: false,
    },
  ]
}
/** Source Step 5 and exact-allow candidate. Positive decisions require
 * independent Host path and policy authorization; flat proof is mandatory.
 * Host rule callback must return passthrough for a default Ask.
 */
export function referencePowerShellPermissionCandidate(
  input: { command: string }, evidence: PowerShellAstEvidence, cwd: string,
  evaluate: EvaluateRule,
  policy: { mode: PermissionMode; autoPolicies?: AutoPolicies } = { mode: 'manual' },
  exactMatchResult?: PowerShellPermissionDecision,
): PermissionResult {
  const parsed = adaptFlatPowerShellEvidence(evidence);
  if (!parsed || parsed.evidence.source !== input.command) return { behavior: 'ask', message: 'Complete AST proof required' };
  const command = input.command;
  const toolPermissionContext = { mode: policy.mode, autoPolicies: policy.autoPolicies };
  const allSubCommands = getSubCommandsForPermissionCheck(parsed, command);
  const hasCdSubCommand = allSubCommands.length > 1 && allSubCommands.some(({element}) => isCwdChangingCmdlet(element.name));
  const hasSymlinkCreate = allSubCommands.length > 1 && allSubCommands.some(({element}) => isSymlinkCreatingCommand(element));
  const checkHostRule = (sub: { command: string }): PermissionResult => {
    const rule = evaluate({ ...input, ...sub });
    if (rule.action === 'ask' && rule.source === 'default') return { behavior: 'passthrough' };
    return { behavior: rule.action };
  };
  // Exact Allow is only a candidate after the same reference guards.
  if (exactMatchResult?.behavior === 'allow' && allSubCommands[0] !== undefined &&
    allSubCommands.every(sc => sc.element.nameType !== 'application' && !argLeaksValue(sc.text, sc.element))) {
    return exactMatchResult;
  }
  // 5. Pipeline/statement splitting: check each sub-command independently.
  // This prevents a prefix rule like "Get-Process:*" from silently allowing
  // piped commands like "Get-Process | Stop-Process -Force".
  // Note: deny rules are already checked above (4.4), so this loop handles
  // ask rules, explicit allow rules, and read-only allowlist fallback.

  // Filter out safe output cmdlets (Format-Table, etc.) — they were checked
  // for deny rules in step 4.4 but shouldn't need independent approval here.
  // Also filter out cd/Set-Location to CWD (model habit, Bash parity).
  const subCommands = allSubCommands.filter(({ element, isSafeOutput }) => {
    if (isSafeOutput) {
      return false
    }
    // SECURITY: nameType gate — sixth location. Filtering out of the approval
    // list is a form of auto-allow. scripts\\Set-Location . would match below
    // (stripped name 'Set-Location', arg '.' → CWD) and be silently dropped,
    // then scripts\\Set-Location.ps1 executes with no prompt. Keep 'application'
    // commands in the list so they reach isAllowlistedCommand (which rejects them).
    if (element.nameType === 'application') {
      return true
    }
    const canonical = resolveToCanonical(element.name)
    if (canonical === 'set-location' && element.args.length > 0) {
      // SECURITY: use PS_TOKENIZER_DASH_CHARS, not ASCII-only startsWith('-').
      // `Set-Location –Path .` (en-dash) would otherwise treat `–Path` as the
      // target, resolve it against cwd (mismatch), and keep the command in the
      // approval list — correct. But `Set-Location –LiteralPath evil` with
      // en-dash would find `–LiteralPath` as "target", mismatch cwd, stay in
      // list — also correct. The risk is the inverse: a Unicode-dash parameter
      // being treated as the positional target. Use the tokenizer dash set.
      const target = element.args.find(
        a => a.length === 0 || !PS_TOKENIZER_DASH_CHARS.has(a[0]!),
      )
      if (target && resolve(cwd, target) === cwd) {
        return false
      }
    }
    return true
  })

  // Note: cd+git compound guard already ran at step 4.42. If we reach here,
  // either there's no cd or no git in the compound.

  const subCommandsNeedingApproval: string[] = []
  // Statements whose sub-commands were PUSHED to subCommandsNeedingApproval
  // in the step-5 loop below. The fail-closed gate (after the loop) only
  // pushes statements NOT tracked here — prevents duplicate suggestions where
  // both "Get-Process" (sub-command) AND "$x = Get-Process" (full statement)
  // appear.
  //
  // SECURITY: track on PUSH only, not on loop entry.
  // If a statement's only sub-commands `continue` via user allow rules
  // (L1113), marking it seen at loop-entry would make the fail-closed gate
  // skip it — auto-allowing invisible non-CommandAst content like bare
  // `$env:SECRET` inside control flow. Example attack: user approves
  // Get-Process, then `if ($true) { Get-Process; $env:SECRET }` — Get-Process
  // is allow-ruled (continue, no push), $env:SECRET is VariableExpressionAst
  // (not a sub-command), statement marked seen → gate skips → auto-allow →
  // secret leaks. Tracking on push only: statement stays unseen → gate fires
  // → ask.
  const statementsSeenInLoop = new Set<
    ParsedPowerShellCommand['statements'][number]
  >()

  for (const { text: subCmd, element, statement } of subCommands) {
    // Check deny rules FIRST - user explicit rules take precedence over allowlist
    const subInput = { command: subCmd }
    const subResult = checkHostRule(subInput)

    if (subResult.behavior === 'deny') {
      return {
        behavior: 'deny',
        message: `Permission to use ${POWERSHELL_TOOL_NAME} with command ${command} has been denied.`,
        decisionReason: subResult.decisionReason,
      }
    }

    if (subResult.behavior === 'ask') {
      if (statement !== null) {
        statementsSeenInLoop.add(statement)
      }
      subCommandsNeedingApproval.push(subCmd)
      continue
    }

    // Explicitly allowed by a user rule — BUT NOT for applications/scripts.
    // SECURITY: INPUT-side stripModulePrefix is unconditional, so
    // `scripts\Get-Content /etc/shadow` strips to 'Get-Content' and matches
    // an allow rule `Get-Content:*`. Without the nameType guard, continue
    // skips all checks and the local script runs. nameType is classified from
    // the RAW name pre-strip — `scripts\Get-Content` → 'application' (has `\`).
    // Module-qualified cmdlets also classify 'application' — fail-safe over-fire.
    // An application should NEVER be auto-allowed by a cmdlet allow rule.
    if (
      subResult.behavior === 'allow' &&
      element.nameType !== 'application' &&
      !hasSymlinkCreate
    ) {
      // SECURITY: User allow rule asserts the cmdlet is safe, NOT that
      // arbitrary variable expansion through it is safe. A user who allows
      // PowerShell(Write-Output:*) did not intend to auto-allow
      // `Write-Output $env:ANTHROPIC_API_KEY`. Apply the same argLeaksValue
      // gate that protects the built-in allowlist path below — rejects
      // Variable/Other/ScriptBlock/SubExpression elementTypes and colon-bound
      // expression children. (security finding #32)
      //
      // SECURITY: Also skip when the compound contains a symlink-creating
      // command (finding — symlink+read gap). New-Item -ItemType SymbolicLink
      // can redirect subsequent reads to arbitrary paths. The built-in
      // allowlist path (below) and the Auto accept-edits path both gate on
      // !hasSymlinkCreate; the user-rule path must too.
      if (argLeaksValue(subCmd, element)) {
        if (statement !== null) {
          statementsSeenInLoop.add(statement)
        }
        subCommandsNeedingApproval.push(subCmd)
        continue
      }
      continue
    }
    if (subResult.behavior === 'allow') {
      // nameType === 'application' with a matching allow rule: the rule was
      // written for a cmdlet, but this is a script/executable masquerading.
      // Don't continue; fall through to approval (NOT deny — the user may
      // actually want to run `scripts\Get-Content` and will see a prompt).
      if (statement !== null) {
        statementsSeenInLoop.add(statement)
      }
      subCommandsNeedingApproval.push(subCmd)
      continue
    }

    // SECURITY: fail-closed gate. Do NOT take the allowlist shortcut unless
    // the parent statement is a PipelineAst where every element is a
    // CommandAst. This subsumes the previous hasExpressionSource check
    // (expression sources are one way a statement fails the gate) and also
    // rejects assignments, chain operators, control flow, and any future
    // AST type by construction. Examples this blocks:
    //   'env:SECRET_API_KEY' | Get-Content  — CommandExpressionAst element
    //   $x = Get-Process                   — AssignmentStatementAst
    //   Get-Process && Get-Service         — PipelineChainAst
    // Explicit user allow rules (above) run before this gate but apply their
    // own argLeaksValue check; both paths now gate argument elementTypes.
    //
    // SECURITY: Also skip when the compound contains a cwd-changing cmdlet
    // (finding #27 — cd+read gap). isAllowlistedCommand validates Get-Content
    // in isolation, but `Set-Location ~; Get-Content ./.ssh/id_rsa` runs
    // Get-Content from ~, not from the validator's cwd. Path validation saw
    // /project/.ssh/id_rsa; runtime reads ~/.ssh/id_rsa. Same gate as the
    // checkPermissionMode call below and the checkPathConstraints threading.
    if (
      statement !== null &&
      !hasCdSubCommand &&
      !hasSymlinkCreate &&
      isProvablySafeStatement(statement) &&
      isAllowlistedCommand(element, subCmd)
    ) {
      continue
    }

    // Check per-sub-command Auto accept-edits policy (BashTool parity).
    // Delegate to checkPermissionMode on a single-statement AST so that ALL
    // of its guards apply: expression pipeline sources (non-CommandAst elements),
    // security flags (subexpressions, script blocks, assignments, splatting, etc.),
    // and the ACCEPT_EDITS_ALLOWED_CMDLETS allowlist. This keeps one source of
    // truth for what makes a statement safe under the Auto accept-edits policy — any future
    // hardening of checkPermissionMode automatically applies here.
    //
    // Pass parsed.variables (not []) so splatting from any statement in the
    // compound command is visible. Conservative: if we can't tell which statement
    // a splatted variable affects, assume it affects all of them.
    //
    // SECURITY: Skip this auto-allow path when the compound contains a
    // cwd-changing command (Set-Location/Push-Location/Pop-Location). The
    // synthetic single-statement AST strips compound context, so
    // checkPermissionMode cannot see the cd in other statements. Without this
    // gate, `Set-Location ./.claude; Set-Content ./settings.json '...'` would
    // pass: Set-Content is checked in isolation, matches ACCEPT_EDITS_ALLOWED_CMDLETS,
    // and auto-allows — but PowerShell runs it from the changed cwd, writing to
    // .claude/settings.json (a Claude config file the path validator didn't check).
    // This matches BashTool's compoundCommandHasCd guard.
    if (statement !== null && !hasCdSubCommand && !hasSymlinkCreate) {
      const subModeResult = checkPermissionMode(
        { command: subCmd },
        {
          ...parsed,
          valid: true,
          statements: [statement],
        },
        toolPermissionContext,
      )
      if (subModeResult.behavior === 'allow') {
        continue
      }
    }

    // Not allowlisted, no mode auto-allow, and no explicit rule — needs approval
    if (statement !== null) {
      statementsSeenInLoop.add(statement)
    }
    subCommandsNeedingApproval.push(subCmd)
  }

  // SECURITY: fail-closed gate (second half). The step-5 loop above only
  // iterates sub-commands that getSubCommandsForPermissionCheck surfaced
  // AND survived the safe-output filter. Statements that produce zero
  // CommandAst sub-commands (bare $env:SECRET) or whose only sub-commands
  // were filtered as safe-output ($env:X | Out-String) never enter the loop.
  // Without this, they silently auto-allow on empty subCommandsNeedingApproval.
  //
  // Only push statements NOT tracked above: if the loop PUSHED any
  // sub-command from a statement, the user will see a prompt. Pushing the
  // statement text too creates a duplicate suggestion where accepting the
  // sub-command rule does not prevent re-prompting.
  // If all sub-commands `continue`d (allow-ruled / allowlisted / mode-allowed)
  // the statement is NOT tracked and the gate re-checks it below — this is
  // the fail-closed property.
  for (const stmt of parsed.statements) {
    if (!isProvablySafeStatement(stmt) && !statementsSeenInLoop.has(stmt)) {
      subCommandsNeedingApproval.push(stmt.commands.map(cmd => cmd.text).join(' | ') || command)
    }
  }

  if (subCommandsNeedingApproval.length === 0) {
    // SECURITY: empty-list auto-allow is only safe when there's nothing
    // unverifiable. If the pipeline has script blocks, every safe-output
    // cmdlet was filtered at :1032, but the block content wasn't verified —
    // non-command AST nodes (AssignmentStatementAst etc.) are invisible to
    // getAllCommands. `Where-Object {$true} | Sort-Object {$env:PATH='evil'}`
    // would auto-allow here. hasAssignments is top-level-only (parser.ts:1385)
    // so it doesn't catch nested assignments either. Prompt instead.
    if (deriveSecurityFlags(parsed).hasScriptBlocks) {
      return {
        behavior: 'ask',
        message: createPermissionRequestMessage(POWERSHELL_TOOL_NAME),
        decisionReason: {
          type: 'other',
          reason:
            'Pipeline consists of output-formatting cmdlets with script blocks — block content cannot be verified',
        },
      }
    }
    return {
      behavior: 'allow',
      updatedInput: input,
      decisionReason: {
        type: 'other',
        reason: 'All pipeline commands are individually allowed',
      },
    }
  }

  // 6. Some sub-commands need approval — build suggestions
  const decisionReason = {
    type: 'other' as const,
    reason: 'This command requires approval',
  }

  const pendingSuggestions: PermissionUpdate[] = []
  for (const subCmd of subCommandsNeedingApproval) {
    pendingSuggestions.push(...suggestionForExactCommand(subCmd))
  }

  return {
    behavior: 'passthrough',
    message: createPermissionRequestMessage(
      POWERSHELL_TOOL_NAME,
      decisionReason,
    ),
    decisionReason,
    suggestions: pendingSuggestions,
  }
}
