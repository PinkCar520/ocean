import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { homedir } from 'node:os';
import { dirname } from 'node:path';
import { powerShellPathConfig, powerShellPathParameterKind } from './pathConfig.js';
import { referencePowerShellReadOnly, adaptPowerShellSecurityEvidence } from './readOnlyValidation.js';
import { isSymlinkCreatingCommand } from './modeValidation.js';
import { statementWalker, isRawParsedOutput, transformRawOutput, type RawParsedOutput } from './parser.js';

const execute = promisify(execFile);
const MAX_INPUT_BYTES = 4500;
const MAX_OUTPUT_BYTES = 256 * 1024;

/** Only parse text. The supplied command is data, never evaluated by this process. */
const PARSER_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$source = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:OCEAN_PS_AST_INPUT))
$tokens = $null
$errors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseInput($source, [ref]$tokens, [ref]$errors)
$statements = @($ast.EndBlock.Statements | Where-Object { $null -ne $_ })
$commands = @($ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.CommandAst] }, $true))
$all = @($ast.FindAll({ param($n) $true }, $true))
function Get-OceanLiteralArray($node) {
  if ($node -isnot [System.Management.Automation.Language.ArrayLiteralAst]) { return }
  foreach ($item in $node.Elements) {
    @{ kind = $item.GetType().Name; text = $item.Extent.Text;
      value = if ($item -is [System.Management.Automation.Language.StringConstantExpressionAst]) { $item.Value } else { $null } }
  }
}
$result = @{
  schema = 1
  source = $source
  valid = ($errors.Count -eq 0)
  hasUsingStatements = (@($ast.UsingStatements | Where-Object { $null -ne $_ }).Count -gt 0)
  hasScriptRequirements = ($null -ne $ast.ScriptRequirements)
  errors = @($errors | ForEach-Object { $_.Message })
  simple = ($null -eq $ast.ParamBlock -and $null -eq $ast.BeginBlock -and $null -eq $ast.ProcessBlock -and $null -eq $ast.DynamicParamBlock -and
    $statements.Count -eq 1 -and $statements[0].GetType().Name -eq 'PipelineAst' -and
    $statements[0].PipelineElements.Count -eq 1 -and $commands.Count -eq 1)
  flat = ($null -eq $ast.ParamBlock -and $null -eq $ast.BeginBlock -and $null -eq $ast.ProcessBlock -and $null -eq $ast.DynamicParamBlock -and
    $statements.Count -gt 0 -and @($statements | Where-Object { $_.GetType().Name -ne 'PipelineAst' }).Count -eq 0 -and
    @($statements | ForEach-Object { $_.PipelineElements } | Where-Object { $_.GetType().Name -ne 'CommandAst' }).Count -eq 0 -and
    @($statements | ForEach-Object { $_.PipelineElements }).Count -eq $commands.Count)
  fileRedirections = @($all | Where-Object { $_ -is [System.Management.Automation.Language.FileRedirectionAst] } | ForEach-Object {
    @{ text = $_.Location.Extent.Text; kind = $_.Location.GetType().Name;
      value = if ($_.Location -is [System.Management.Automation.Language.StringConstantExpressionAst]) { $_.Location.Value } else { $null } }
  })
  variables = @($all | Where-Object { $_ -is [System.Management.Automation.Language.VariableExpressionAst] } | ForEach-Object {
    @{ path = $_.VariablePath.UserPath; isSplatted = [bool]$_.Splatted }
  })
  typeLiterals = @($all | Where-Object { $_ -is [System.Management.Automation.Language.TypeExpressionAst] -or $_ -is [System.Management.Automation.Language.TypeConstraintAst] } | ForEach-Object { $_.TypeName.FullName })
  nodes = @($all | ForEach-Object { $_.GetType().Name })
  tokens = @($tokens | ForEach-Object { $_.Kind.ToString() })
  commands = @($commands | ForEach-Object {
    $cmd = $_
    @{
      name = $cmd.GetCommandName()
      text = $cmd.Extent.Text
      start = $cmd.Extent.StartOffset
      end = $cmd.Extent.EndOffset
      invocationOperator = $cmd.InvocationOperator.ToString()
      redirections = @($cmd.Redirections | ForEach-Object { $_.GetType().Name })
      expressionPipelineSources = @(
        if ($cmd.Parent -is [System.Management.Automation.Language.PipelineAst]) {
          foreach ($part in $cmd.Parent.PipelineElements) {
            if ($part -eq $cmd) { break }
            if ($part -is [System.Management.Automation.Language.CommandExpressionAst]) {
              $expr = $part.Expression
              @{ kind = $expr.GetType().Name; text = $expr.Extent.Text;
                value = if ($expr -is [System.Management.Automation.Language.StringConstantExpressionAst]) { $expr.Value } else { $null };
                items = @(Get-OceanLiteralArray $expr) }
            }
          }
        }
      )
      elements = @($cmd.CommandElements | ForEach-Object {
        $element = $_
        @{
          kind = $element.GetType().Name
          text = $element.Extent.Text
          value = if ($element -is [System.Management.Automation.Language.StringConstantExpressionAst]) { $element.Value } else { $null }
          parameter = if ($element -is [System.Management.Automation.Language.CommandParameterAst]) { $element.ParameterName } else { $null }
          hasArgument = ($element -is [System.Management.Automation.Language.CommandParameterAst] -and $null -ne $element.Argument)
          items = @(Get-OceanLiteralArray $element)
          argument = if ($element -is [System.Management.Automation.Language.CommandParameterAst] -and $null -ne $element.Argument) {
            @{ text = $element.Argument.Extent.Text; kind = $element.Argument.GetType().Name;
              value = if ($element.Argument -is [System.Management.Automation.Language.StringConstantExpressionAst]) { $element.Argument.Value } else { $null };
              items = @(Get-OceanLiteralArray $element.Argument) }
          } else { $null }
        }
      })
    }
  })
}
${statementWalker}
Microsoft.PowerShell.Utility\ConvertTo-Json -InputObject $result -Depth 16 -Compress
`;
// Keep the combined source walker out of Windows' 32K argv budget. Only
// fixed, repository-owned script text is decoded as executable script;
// the command to inspect remains a separate data-only environment value.
const PARSER_BOOTSTRAP = "$s = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:OCEAN_PS_AST_SCRIPT)); & ([scriptblock]::Create($s))";

export interface PowerShellLiteralEvidence { kind: string; text: string; value: string | null; items?: PowerShellLiteralEvidence[]; }
export interface PowerShellAstElement {
  kind: string;
  text: string;
  value: string | null;
  parameter: string | null;
  hasArgument: boolean;
  argument?: PowerShellLiteralEvidence | null;
  items?: PowerShellLiteralEvidence[];
}
export interface PowerShellAstEvidence {
  schema: 1;
  source: string;
  reference?: RawParsedOutput;
  valid: boolean;
  simple: boolean;
  flat?: boolean;
  hasUsingStatements?: boolean;
  hasScriptRequirements?: boolean;
  fileRedirections?: PowerShellLiteralEvidence[];
  errors: string[];
  nodes: string[];
  variables?: { path: string; isSplatted: boolean }[];
  typeLiterals?: string[];
  tokens: string[];
  commands: Array<{ name: string | null; text?: string; start?: number; end?: number; invocationOperator: string; redirections: string[]; expressionPipelineSources?: PowerShellLiteralEvidence[]; elements: PowerShellAstElement[] }>;
}

function stringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string');
}
function nullableString(value: unknown): boolean {
  return value === null || typeof value === 'string';
}
function isLiteralEvidence(value: any): value is PowerShellLiteralEvidence {
  const scalar = (v: any) => !!v && typeof v.kind === 'string' && typeof v.text === 'string' && nullableString(v.value);
  return scalar(value) && (value.items === undefined || (Array.isArray(value.items) &&
    value.items.length <= 128 && value.items.every((item: any) => scalar(item) && item.items === undefined)));
}
export function decodePowerShellAst(output: string): PowerShellAstEvidence | undefined {
  try {
    if (Buffer.byteLength(output, 'utf8') > MAX_OUTPUT_BYTES) return undefined;
    const x = JSON.parse(output.replace(/^\uFEFF/, ''));
    if (!x || x.schema !== 1 || typeof x.source !== 'string' || typeof x.valid !== 'boolean' || typeof x.simple !== 'boolean' ||
        (x.flat !== undefined && typeof x.flat !== 'boolean') || !stringArray(x.errors) || !stringArray(x.nodes) || !stringArray(x.tokens) || !Array.isArray(x.commands)) return undefined;
    if (['hasUsingStatements', 'hasScriptRequirements'].some(key => x[key] !== undefined && typeof x[key] !== 'boolean')) return undefined;
    if (x.variables !== undefined && (!Array.isArray(x.variables) || !x.variables.every((v: any) => v && typeof v.path === 'string' && typeof v.isSplatted === 'boolean'))) return undefined;
    if (x.typeLiterals !== undefined && !stringArray(x.typeLiterals)) return undefined;
    if (!x.commands.every((c: any) => c && nullableString(c.name) && typeof c.invocationOperator === 'string' &&
        stringArray(c.redirections) && Array.isArray(c.elements) && c.elements.every((e: any) =>
          e && typeof e.kind === 'string' && typeof e.text === 'string' && nullableString(e.value) &&
          nullableString(e.parameter) && typeof e.hasArgument === 'boolean'))) return undefined;
    if (x.commands.some((c: any) => c.text !== undefined &&
        (typeof c.text !== 'string' || !Number.isInteger(c.start) || !Number.isInteger(c.end) ||
          c.start < 0 || c.end <= c.start || c.end > x.source.length || x.source.slice(c.start, c.end) !== c.text))) return undefined;
    if (x.commands.some((c: any) => c.expressionPipelineSources !== undefined &&
        (!Array.isArray(c.expressionPipelineSources) || !c.expressionPipelineSources.every(isLiteralEvidence)))) return undefined;
    if (x.fileRedirections !== undefined && (!Array.isArray(x.fileRedirections) || !x.fileRedirections.every(isLiteralEvidence))) return undefined;
    if (x.commands.some((c: any) => c.elements.some((e: unknown) => {
      if (!isLiteralEvidence(e)) return true;
      const argument = (e as PowerShellLiteralEvidence & { argument?: unknown }).argument;
      return argument !== undefined && argument !== null && !isLiteralEvidence(argument);
    }))) return undefined;
    if (x.reference !== undefined) {
      if (!isRawParsedOutput(x.reference, x.source) || x.reference.valid !== x.valid) return undefined;
      // Reject loss of native CommandAst coverage in the reference walker.
      const parsed = transformRawOutput(x.reference);
      const referenceTexts = parsed.statements.flatMap(s => [...s.commands, ...(s.nestedCommands ?? [])])
        .filter(c => c.elementType === 'CommandAst').map(c => c.text).sort();
      const nativeTexts = x.commands.map((c: any) => c.text).sort();
      if (JSON.stringify(referenceTexts) !== JSON.stringify(nativeTexts)) return undefined;
    }
    return x as PowerShellAstEvidence;
  } catch { return undefined; }
}

export async function parseNativePowerShell(command: string, executable: string, cwd: string, signal?: AbortSignal): Promise<PowerShellAstEvidence | undefined> {
  if (typeof command !== 'string' || !command.trim() || Buffer.byteLength(command, 'utf8') > MAX_INPUT_BYTES || command.includes('\0') || signal?.aborted) return undefined;
  try {
    const { stdout } = await execute(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand',
      Buffer.from(PARSER_BOOTSTRAP, 'utf16le').toString('base64')], {
      cwd, windowsHide: true, timeout: 5000, maxBuffer: MAX_OUTPUT_BYTES, signal,
      env: { ...process.env, OCEAN_PS_AST_INPUT: Buffer.from(command, 'utf8').toString('base64'), OCEAN_PS_AST_SCRIPT: Buffer.from(PARSER_SCRIPT, 'utf8').toString('base64') },
      encoding: 'utf8',
    });
    const evidence = decodePowerShellAst(stdout);
    return evidence?.source === command && evidence.reference ? evidence : undefined;
  } catch { return undefined; }
}

/** Positive AST proof for a narrow read-only command family. Any unrecognized
 * node, alias, redirection, expansion, script or parameter is ineligible. */
export function nativePowerShellReadOnlyPaths(evidence: PowerShellAstEvidence | undefined): readonly string[] | undefined {
  if (!evidence?.valid || evidence.errors.length || !evidence.simple || evidence.commands.length !== 1) return undefined;
  const allowedNodes = new Set(['ScriptBlockAst', 'NamedBlockAst', 'PipelineAst', 'CommandAst',
    'StringConstantExpressionAst', 'CommandParameterAst']);
  if (!evidence.nodes.length || evidence.nodes.some(node => !allowedNodes.has(node)) ||
      evidence.tokens.some(token => ['StopParsing', 'Comment', 'LineContinuation', 'Semi', 'NewLine', 'Pipe', 'Ampersand', 'Dot'].includes(token))) return undefined;
  return literalReadOnlyPaths(evidence.commands[0]);
}

function literalReadOnlyPaths(cmd: PowerShellAstEvidence['commands'][number]): readonly string[] | undefined {
  if (!cmd.name || cmd.invocationOperator !== 'Unknown' || cmd.redirections.length || !cmd.elements.length) return undefined;
  const [first, ...args] = cmd.elements;
  if (first.kind !== 'StringConstantExpressionAst' || first.text !== first.value ||
      first.value?.toLowerCase() !== cmd.name.toLowerCase()) return undefined;
  const name = cmd.name.toLowerCase();
  const param = (e: PowerShellAstElement, expected: string) => e.kind === 'CommandParameterAst' && !e.hasArgument &&
    e.parameter?.toLowerCase() === expected && e.text.toLowerCase() === '-' + expected;
  if (name === 'get-location') return args.length === 0 ? [] : undefined;
  if (name === 'get-childitem' && (args.length === 0 || (args.length === 1 && param(args[0], 'name')))) return [];
  if (!['get-item', 'get-content', 'get-childitem'].includes(name) || args.length !== 2 || !param(args[0], 'literalpath')) return undefined;
  const arg = args[1];
  if (arg.kind !== 'StringConstantExpressionAst' || typeof arg.value !== 'string' || !arg.value.trim() ||
      arg.value.length > 512 || /[\r\n\0*?[\]~:$]/.test(arg.value) || /^[\\/]/.test(arg.value) ||
      arg.value.split(/[\\/]/).some(part => part === '..' || /[ .]$/.test(part) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)) ||
      !(arg.text === arg.value || arg.text === "'" + arg.value.replace(/'/g, "''") + "'")) return undefined;
  return [arg.value];
}


export interface PowerShellReadOnlySegment {
  text: string;
  name: string;
  paths: readonly string[];
  outputOnly: boolean;
}

/** Every direct pipeline element must independently pass the positive proof.
 * Nested expressions, control flow and redirections cannot inherit a prefix. */
export function nativePowerShellReadOnlySegments(evidence: PowerShellAstEvidence | undefined): readonly PowerShellReadOnlySegment[] | undefined {
  if (!evidence?.valid || evidence.errors.length || !evidence.flat || !evidence.commands.length || !referencePowerShellReadOnly(evidence)) return undefined;
  const allowedNodes = new Set(['ScriptBlockAst', 'NamedBlockAst', 'PipelineAst', 'CommandAst',
    'StringConstantExpressionAst', 'CommandParameterAst']);
  if (!evidence.nodes.length || evidence.nodes.some(node => !allowedNodes.has(node)) ||
      evidence.tokens.some(token => ['StopParsing', 'Comment', 'LineContinuation', 'Ampersand', 'Dot'].includes(token))) return undefined;
  const segments: PowerShellReadOnlySegment[] = [];
  let lastEnd = 0;
  for (const cmd of evidence.commands) {
    if (!cmd.name || !cmd.text || cmd.start === undefined || cmd.end === undefined || cmd.start < lastEnd ||
        evidence.source.slice(cmd.start, cmd.end) !== cmd.text) return undefined;
    const separator = evidence.source.slice(lastEnd, cmd.start);
    if (!/^[\s;|]*$/.test(separator)) return undefined;
    lastEnd = cmd.end;
    const name = cmd.name.toLowerCase();
    const outputOnly = ['out-null', 'out-string', 'out-host'].includes(name) &&
      cmd.invocationOperator === 'Unknown' && !cmd.redirections.length && cmd.elements.length === 1 &&
      cmd.elements[0].kind === 'StringConstantExpressionAst' && cmd.elements[0].text === cmd.elements[0].value &&
      cmd.elements[0].value?.toLowerCase() === name;
    // Pipeline binding can supply otherwise implicit paths or parameters.
    // Only zero-argument output sinks may consume earlier pipeline values.
    if (separator.includes('|') && !outputOnly) return undefined;
    const paths = outputOnly ? [] : literalReadOnlyPaths(cmd);
    if (!paths) return undefined;
    segments.push({ text: cmd.text, name, paths, outputOnly });
  }
  if (!/^[\s;]*$/.test(evidence.source.slice(lastEnd)) || segments.every(segment => segment.outputOnly)) return undefined;
  return segments;
}


/** Degraded parser mode: fragments may only contribute Deny, never Allow.
 * False positives are preferable to silently downgrading a configured deny. */
function stripAssignPrefix(value: string): string {
  if (!value.startsWith('$')) return value;
  let i = 1;
  while (i < value.length && /[\w:]/.test(value[i])) i++;
  if (i === 1) return value;
  let j = i;
  while (j < value.length && (value[j] === ' ' || value[j] === '\t')) j++;
  if ('+-*/%'.includes(value[j] ?? '')) j++;
  else if (value.startsWith('??', j)) j += 2;
  while (j < value.length && (value[j] === ' ' || value[j] === '\t')) j++;
  if (value[j] !== '=') return value;
  j++;
  while (j < value.length && /\s/.test(value[j])) j++;
  return value.slice(j);
}
export function powerShellDenyFragments(source: string): readonly string[] {
  const normalized = source.replace(/`[\r\n]+\s*/g, '').replace(/`/g, '');
  return [...new Set([source, ...normalized.split(/[;|\r\n{}()&]+/)].map(fragment => {
    let value = fragment.trim();
    for (let i = 0; i < 32; i++) {
      const next = stripAssignPrefix(value);
      if (next === value) break;
      value = next;
    }
    value = value.replace(/^[.&]\s+/, '');
    return value.replace(/^(['"])([^\s'"]+)\1(?=\s|$)/, '$2');
  }).filter(Boolean))];
}

export interface PowerShellPathAccess { operation: 'read' | 'write'; target: string; denyOnly?: true; removal?: true; }
export interface PowerShellPathAnalysis { accesses: PowerShellPathAccess[]; ambiguous: boolean; }


/** Extract literal targets including arrays and positional source/destination.
 * Ambiguous bindings still contribute all known path checks; they never prove
 * that a script is safe. */
export function analyzePowerShellPaths(evidence: PowerShellAstEvidence): PowerShellPathAnalysis {
  const accesses: PowerShellPathAccess[] = [];
  // Reference modeValidation compound link guard: a newly created link
  // changes the path namespace for subsequent commands. Never use guessed
  // paths through it as positive evidence; still retain explicit deny checks.
  const commands = adaptPowerShellSecurityEvidence(evidence).statements.flatMap(statement => [...statement.commands, ...(statement.nestedCommands ?? [])]);
  let ambiguous = commands.length > 1 && commands.some(isSymlinkCreatingCommand);
  const values = (value: PowerShellLiteralEvidence | null | undefined): string[] => {
    const items = value?.kind === 'ArrayLiteralAst' ? value.items ?? [] : value ? [value] : [];
    if (!items.length) ambiguous = true;
    return items.flatMap(item => {
      if (item.kind !== 'StringConstantExpressionAst' || typeof item.value !== 'string' || !item.value.trim()) {
        ambiguous = true; return [];
      }
      return [item.value];
    });
  };
  const add = (operation: 'read' | 'write', targets: readonly string[], removal = false, denyOnly = false) => {
    for (const target of targets) accesses.push({ operation, target, ...(removal && { removal: true as const }), ...(denyOnly && { denyOnly: true as const }) });
  };
  for (const cmd of evidence.commands) {
    const rawName = cmd.name?.toLowerCase().split('\\').pop() ?? '';
    const { canonical: name, config } = powerShellPathConfig(rawName);
    if (['set-location', 'push-location', 'pop-location', 'new-psdrive', 'remove-psdrive', 'cd', 'chdir', 'sl', 'pushd', 'popd'].includes(name))
      ambiguous = true;
    if (!config) continue;
    const operation = config.operationType === 'read' ? 'read' : 'write';
    const isRemoval = name === 'remove-item';
    // Reference checkPathConstraintsForStatement: expression pipeline sources
    // cannot establish path safety. Known literals still reach the deny pass.
    for (const expression of cmd.expressionPipelineSources ?? []) {
      ambiguous = true;
      add(operation, values(expression), isRemoval, true);
    }
    const args = cmd.elements.slice(1);
    const positional: PowerShellLiteralEvidence[] = [];
    let source: string[] = [], destination: string[] = [], leaf: string[] = [];
    let sourceBound = false, destinationBound = false, leafBound = false;
    const dual = ['copy-item', 'move-item', 'compress-archive', 'expand-archive'].includes(name);
    let namedUri = false;
    const checkValue = (value: PowerShellLiteralEvidence | null | undefined) => {
      if (!value || (value.kind !== 'StringConstantExpressionAst' && value.kind !== 'ConstantExpressionAst')) ambiguous = true;
    };
    for (let i = 0; i < args.length; i++) {
      const element = args[i];
      if (element.kind !== 'CommandParameterAst') { positional.push(element); continue; }
      const parameter = element.parameter?.toLowerCase() ?? '';
      const kind = powerShellPathParameterKind(config, parameter);
      const destinationParam = dual && ['destination', 'destinationpath'].some(p => p.startsWith(parameter));
      const leafParam = kind === 'leaf' || (name === 'rename-item' && parameter.length > 0 && 'newname'.startsWith(parameter));
      const take = () => element.hasArgument ? element.argument :
        args[i + 1] && args[i + 1].kind !== 'CommandParameterAst' ? args[++i] : undefined;
      if (kind === 'path' || leafParam) {
        const argument = take();
        if (element.hasArgument && hasComplexColonValue(argument?.text ?? '')) ambiguous = true;
        const targets = values(argument);
        if (!config.pathParams.includes('-' + parameter) && !leafParam) ambiguous = true;
        if (leafParam) { leafBound = true; leaf.push(...targets); }
        else if (destinationParam) { destinationBound = true; destination.push(...targets); }
        else { sourceBound = true; source.push(...targets); }
      } else if (kind === 'switch') {
        if (element.hasArgument) ambiguous = true;
      } else if (kind === 'value') {
        if (parameter && 'uri'.startsWith(parameter)) namedUri = true;
        const argument = take();
        if (element.hasArgument && hasComplexColonValue(argument?.text ?? '')) ambiguous = true;
        checkValue(argument);
      } else {
        // Reference: unknown parameters require Ask; colon-bound literals
        // still contribute to path-level Deny, never to an automatic grant.
        ambiguous = true;
        if (element.hasArgument) add(operation, values(element.argument), isRemoval, true);
      }
    }
    if (!namedUri && config.positionalSkip) {
      for (const item of positional.splice(0, config.positionalSkip)) checkValue(item);
    }
    if (!config.pathParams.length && positional.length) ambiguous = true;
    if (!sourceBound && positional.length && config.pathParams.length) source = values(positional.shift());
    if (dual && !destinationBound && positional.length) destination = values(positional.shift());
    if ((name === 'rename-item' || name === 'new-item') && !leafBound && positional.length) leaf = values(positional.shift());
    // Preserve Ocean's known source/destination roles; reference's extra
    // positional paths are restrictive candidates for other cmdlets.
    if (!['set-content', 'add-content', 'set-item', 'new-item', 'rename-item'].includes(name) && config.pathParams.length)
      for (const item of positional) source.push(...values(item));
    add(operation, source, isRemoval);
    // Archive cmdlets read their sources before writing their destination.
    // Keep the existing conservative source-write check as defense in depth;
    // it must not replace the distinct Read deny/ask decision.
    if (dual) add('read', source);
    add('write', destination);
    if (leaf.length) {
      if (!source.length && name === 'new-item') add('write', leaf.filter(item => !/[/\\:]/.test(item) && item !== '.' && item !== '..'), false, true);
      // Leaf names are relative to source (new-item: directory; rename-item:
      // source parent). Keep these ambiguous until Host-specific resolution.
      ambiguous = true;
      for (const base of source) for (const item of leaf) {
        if (/[/\\:]/.test(item) || item === '.' || item === '..') continue;
        const normalized = base.replace(/\\/g, '/');
        const parent = name === 'rename-item' ? normalized.slice(0, normalized.lastIndexOf('/') + 1) : normalized.replace(/\/$/, '') + '/';
        add('write', [parent + item]);
      }
    }
    if ((dual && !destination.length) || (operation === 'write' && !config.optionalWrite && !source.length && !destination.length)) ambiguous = true;
  }
  for (const target of evidence.fileRedirections ?? []) add('write', values(target).filter(value => !/^\$null$/i.test(value)));
  if (evidence.nodes.includes('FileRedirectionAst') && !evidence.fileRedirections?.length) ambiguous = true;
  return { accesses, ambiguous };
}

// Reference pathValidation.ts helpers, preserved directly; only the removal
// names are namespaced to the existing Ocean PowerShell module.
const GLOB_PATTERN_REGEX = /[*?[\]]/;

export function hasComplexColonValue(rawValue: string): boolean {
  return (
    rawValue.includes(',') ||
    rawValue.startsWith('(') ||
    rawValue.startsWith('[') ||
    rawValue.includes('`') ||
    rawValue.includes('@(') ||
    rawValue.startsWith('@{') ||
    rawValue.includes('$')
  )
}

function expandTilde(filePath: string): string {
  if (
    filePath === '~' ||
    filePath.startsWith('~/') ||
    filePath.startsWith('~\\')
  ) {
    return homedir() + filePath.slice(1)
  }
  return filePath
}

export function isDangerousPowerShellRemovalRawPath(filePath: string): boolean {
  const expanded = expandTilde(filePath.replace(/^['"]|['"]$/g, '')).replace(
    /\\/g,
    '/',
  )
  return isDangerousPowerShellRemovalPath(expanded)
}

function getGlobBaseDirectory(filePath: string): string {
  const globMatch = filePath.match(GLOB_PATTERN_REGEX)
  if (!globMatch || globMatch.index === undefined) {
    return filePath
  }
  const beforeGlob = filePath.substring(0, globMatch.index)
  const lastSepIndex = Math.max(
    beforeGlob.lastIndexOf('/'),
    beforeGlob.lastIndexOf('\\'),
  )
  if (lastSepIndex === -1) return '.'
  return beforeGlob.substring(0, lastSepIndex + 1) || '/'
}

const WINDOWS_DRIVE_ROOT_REGEX = /^[A-Za-z]:\/?$/
const WINDOWS_DRIVE_CHILD_REGEX = /^[A-Za-z]:\/[^/]+$/

/**
 * Checks if a resolved path is dangerous for removal operations (rm/rmdir).
 * Dangerous paths are:
 * - Wildcard '*' (removes all files in directory)
 * - Any path ending with '/*' or '\*' (e.g., /path/to/dir/*, C:\foo\*)
 * - Root directory (/)
 * - Home directory (~)
 * - Direct children of root (/usr, /tmp, /etc, etc.)
 * - Windows drive root (C:\, D:\) and direct children (C:\Windows, C:\Users)
 */
export function isDangerousPowerShellRemovalPath(resolvedPath: string): boolean {
  // Callers pass both slash forms; collapse runs so C:\\Windows (valid in
  // PowerShell) doesn't bypass the drive-child check.
  const forwardSlashed = resolvedPath.replace(/[\\/]+/g, '/')

  if (forwardSlashed === '*' || forwardSlashed.endsWith('/*')) {
    return true
  }

  const normalizedPath =
    forwardSlashed === '/' ? forwardSlashed : forwardSlashed.replace(/\/$/, '')

  if (normalizedPath === '/') {
    return true
  }

  if (WINDOWS_DRIVE_ROOT_REGEX.test(normalizedPath)) {
    return true
  }

  const normalizedHome = homedir().replace(/[\\/]+/g, '/')
  if (normalizedPath === normalizedHome) {
    return true
  }

  // Direct children of root: /usr, /tmp, /etc (but not /usr/local)
  const parentDir = dirname(normalizedPath)
  if (parentDir === '/') {
    return true
  }

  if (WINDOWS_DRIVE_CHILD_REGEX.test(normalizedPath)) {
    return true
  }

  return false
}

/** Reference validatePath's lexical guards adapted to Ocean's Host boundary.
 * Review candidates are deny-only: never probe providers or network paths,
 * expand a wildcard or grant a permission based on a guessed path.
 */
export function classifyPowerShellPath(target: string, platform: NodeJS.Platform = process.platform,
  operation: 'read' | 'write' = 'read'):
  { kind: 'filesystem' | 'review' | 'network'; candidate?: string } {
  if (/[\r\n\0]/.test(target)) return { kind: 'review' };
  const clean = expandTilde(target).replace(/\\/g, '/');
  if (clean.startsWith('//') || /DavWWWRoot|@SSL@/i.test(clean)) return { kind: 'network' };
  // Both guesses are purely lexical, including after escape removal. No
  // recursive provider stripping, which could obscure an UNC/PSDrive target.
  if (clean.includes('`') || clean.includes('::')) {
    const guess = clean.includes('`') ? clean.replace(/`/g, '') : clean.slice(clean.indexOf('::') + 2);
    if (guess.includes('::') || guess === clean) return { kind: 'review' };
    const checked = classifyPowerShellPath(guess, platform, operation);
    return checked.kind === 'filesystem' ? { kind: 'review', candidate: checked.candidate } : { kind: 'review' };
  }
  if (clean.includes('$') || clean.includes('%') || clean.startsWith('~')) return { kind: 'review' };
  const providerPathRegex = platform === 'win32' ? /^[a-z0-9]{2,}:/i : /^[a-z0-9]+:/i;
  if (providerPathRegex.test(clean) ||
      (clean.includes(':') && !(platform === 'win32' && /^[a-z]:\//i.test(clean) && !clean.slice(2).includes(':'))))
    return { kind: 'review' };
  if (GLOB_PATTERN_REGEX.test(clean)) {
    if (operation === 'write') return { kind: 'review' };
    const candidate = clean.split('/').includes('..') ? clean : getGlobBaseDirectory(clean);
    return { kind: 'review', candidate };
  }
  // Ocean keeps tilde-derived paths restrictive until Host authorization
  // explicitly supports home directories.
  if (target === '~' || /^~[\\/]/.test(target)) return { kind: 'review', candidate: clean };
  return { kind: 'filesystem', candidate: clean };
}
