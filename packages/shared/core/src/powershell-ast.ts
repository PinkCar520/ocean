import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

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
Microsoft.PowerShell.Utility\ConvertTo-Json -InputObject $result -Depth 12 -Compress
`;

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
  valid: boolean;
  simple: boolean;
  flat?: boolean;
  fileRedirections?: PowerShellLiteralEvidence[];
  errors: string[];
  nodes: string[];
  tokens: string[];
  commands: Array<{ name: string | null; text?: string; start?: number; end?: number; invocationOperator: string; redirections: string[]; elements: PowerShellAstElement[] }>;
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
    if (!x.commands.every((c: any) => c && nullableString(c.name) && typeof c.invocationOperator === 'string' &&
        stringArray(c.redirections) && Array.isArray(c.elements) && c.elements.every((e: any) =>
          e && typeof e.kind === 'string' && typeof e.text === 'string' && nullableString(e.value) &&
          nullableString(e.parameter) && typeof e.hasArgument === 'boolean'))) return undefined;
    if (x.commands.some((c: any) => c.text !== undefined &&
        (typeof c.text !== 'string' || !Number.isInteger(c.start) || !Number.isInteger(c.end) ||
          c.start < 0 || c.end <= c.start || c.end > x.source.length || x.source.slice(c.start, c.end) !== c.text))) return undefined;
    if (x.fileRedirections !== undefined && (!Array.isArray(x.fileRedirections) || !x.fileRedirections.every(isLiteralEvidence))) return undefined;
    if (x.commands.some((c: any) => c.elements.some((e: unknown) => {
      if (!isLiteralEvidence(e)) return true;
      const argument = (e as PowerShellLiteralEvidence & { argument?: unknown }).argument;
      return argument !== undefined && argument !== null && !isLiteralEvidence(argument);
    }))) return undefined;
    return x as PowerShellAstEvidence;
  } catch { return undefined; }
}

export async function parseNativePowerShell(command: string, executable: string, cwd: string, signal?: AbortSignal): Promise<PowerShellAstEvidence | undefined> {
  if (typeof command !== 'string' || !command.trim() || Buffer.byteLength(command, 'utf8') > MAX_INPUT_BYTES || command.includes('\0') || signal?.aborted) return undefined;
  try {
    const { stdout } = await execute(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand',
      Buffer.from(PARSER_SCRIPT, 'utf16le').toString('base64')], {
      cwd, windowsHide: true, timeout: 5000, maxBuffer: MAX_OUTPUT_BYTES, signal,
      env: { ...process.env, OCEAN_PS_AST_INPUT: Buffer.from(command, 'utf8').toString('base64') },
      encoding: 'utf8',
    });
    const evidence = decodePowerShellAst(stdout);
    return evidence?.source === command ? evidence : undefined;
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
  if (!evidence?.valid || evidence.errors.length || !evidence.flat || !evidence.commands.length) return undefined;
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
export function powerShellDenyFragments(source: string): readonly string[] {
  const normalized = source.replace(/`[\r\n]+\s*/g, '').replace(/`/g, '');
  return [...new Set([source, ...normalized.split(/[;|\r\n{}()&]+/)].map(fragment => {
    let value = fragment.trim();
    for (let i = 0; i < 32; i++) {
      const next = value.replace(/^\$[\w:]+\s*(?:=|\+=|-=|\*=|\/=)\s*/, '');
      if (next === value) break;
      value = next;
    }
    value = value.replace(/^[.&]\s+/, '');
    return value.replace(/^(['"])([^\s'"]+)\1(?=\s|$)/, '$2');
  }).filter(Boolean))];
}

const PATH_COMMANDS: Readonly<Record<string, 'read' | 'write'>> = Object.freeze({
  'get-content': 'read', 'get-item': 'read', 'get-childitem': 'read', 'test-path': 'read',
  'resolve-path': 'read', 'get-filehash': 'read', 'import-csv': 'read',
  'set-content': 'write', 'add-content': 'write', 'clear-content': 'write', 'remove-item': 'write',
  'new-item': 'write', 'copy-item': 'write', 'move-item': 'write', 'rename-item': 'write',
  'out-file': 'write', 'tee-object': 'write', 'export-csv': 'write', 'export-clixml': 'write',
});
const PATH_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  cat: 'get-content', gc: 'get-content', type: 'get-content', gi: 'get-item',
  ls: 'get-childitem', dir: 'get-childitem', gci: 'get-childitem',
  sc: 'set-content', ac: 'add-content', clc: 'clear-content',
  rm: 'remove-item', ri: 'remove-item', del: 'remove-item', erase: 'remove-item',
  rd: 'remove-item', rmdir: 'remove-item', cp: 'copy-item', cpi: 'copy-item',
  mv: 'move-item', mi: 'move-item', rni: 'rename-item', ni: 'new-item',
});
export interface PowerShellPathAccess { operation: 'read' | 'write'; target: string; }
export interface PowerShellPathAnalysis { accesses: PowerShellPathAccess[]; ambiguous: boolean; }

const PATH_PARAMS = ['path', 'literalpath', 'pspath', 'lp', 'filepath', 'destination', 'newname'];
const COMMON_SWITCHES = ['force', 'recurse', 'name', 'hidden', 'directory', 'file', 'readonly', 'system',
  'verbose', 'debug', 'whatif', 'confirm', 'passthru', 'append', 'noclobber', 'nonewline', 'raw', 'asbytestream'];
const COMMON_VALUES = ['filter', 'include', 'exclude', 'credential', 'encoding', 'stream', 'totalcount',
  'tail', 'readcount', 'value', 'inputobject', 'width', 'depth', 'erroraction', 'errorvariable',
  'warningaction', 'warningvariable', 'informationaction', 'informationvariable', 'outvariable', 'outbuffer',
  'pipelinevariable', 'progressaction', 'itemtype', 'type', 'algorithm', 'delimiter', 'variable'];
function pathParameter(name: string): string | undefined {
  // Prefix matching contributes restrictive checks only, never allow authority.
  return PATH_PARAMS.includes(name) ? name : PATH_PARAMS.find(p => name.length > 0 && p.startsWith(name));
}

/** Extract literal targets including arrays and positional source/destination.
 * Ambiguous bindings still contribute all known path checks; they never prove
 * that a script is safe. */
export function analyzePowerShellPaths(evidence: PowerShellAstEvidence): PowerShellPathAnalysis {
  const accesses: PowerShellPathAccess[] = [];
  let ambiguous = false;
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
  const add = (operation: 'read' | 'write', targets: readonly string[]) => {
    for (const target of targets) accesses.push({ operation, target });
  };
  for (const cmd of evidence.commands) {
    const rawName = cmd.name?.toLowerCase().split('\\').pop() ?? '';
    const name = Object.hasOwn(PATH_ALIASES, rawName) ? PATH_ALIASES[rawName] : rawName;
    if (['set-location', 'push-location', 'pop-location', 'new-psdrive', 'remove-psdrive', 'cd', 'chdir', 'sl', 'pushd', 'popd'].includes(name))
      ambiguous = true;
    if (!Object.hasOwn(PATH_COMMANDS, name)) continue;
    const operation = PATH_COMMANDS[name];
    const args = cmd.elements.slice(1);
    const positional: PowerShellLiteralEvidence[] = [];
    let source: string[] = [], destination: string[] = [], leaf: string[] = [];
    let sourceBound = false, destinationBound = false, leafBound = false;
    const dual = ['copy-item', 'move-item'].includes(name);
    for (let i = 0; i < args.length; i++) {
      const element = args[i];
      if (element.kind !== 'CommandParameterAst') { positional.push(element); continue; }
      const parameter = element.parameter?.toLowerCase() ?? '';
      const matched = pathParameter(parameter);
      const leafParam = matched === 'newname' || (name === 'new-item' && parameter === 'name');
      if (matched || leafParam) {
        const next = element.hasArgument ? element.argument : args[i + 1]?.kind !== 'CommandParameterAst' ? args[++i] : undefined;
        const targets = values(next);
        if (parameter !== matched && !leafParam) ambiguous = true;
        if (leafParam) { leafBound = true; leaf.push(...targets); }
        else if (matched === 'destination') { destinationBound = true; destination.push(...targets); }
        else { sourceBound = true; source.push(...targets); }
      } else if (COMMON_SWITCHES.includes(parameter)) {
        if (element.hasArgument) ambiguous = true;
      } else if (COMMON_VALUES.includes(parameter)) {
        if (!element.hasArgument && args[i + 1]?.kind !== 'CommandParameterAst') i++;
      } else {
        // Unknown or abbreviated non-path parameters can consume positionals.
        // Keep candidate paths for restrictions but do not prove binding.
        ambiguous = true;
      }
    }
    if (!sourceBound && positional.length) source = values(positional.shift());
    if (dual && !destinationBound && positional.length) destination = values(positional.shift());
    if (name === 'rename-item' && !leafBound && positional.length) leaf = values(positional.shift());
    add(operation, source);
    if (name === 'copy-item' || name === 'move-item') add('read', source);
    add('write', destination);
    if (leaf.length) {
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
    if ((dual && !destination.length) || (operation === 'write' && !source.length && !destination.length)) ambiguous = true;
  }
  for (const target of evidence.fileRedirections ?? []) add('write', values(target));
  if (evidence.nodes.includes('FileRedirectionAst') && !evidence.fileRedirections?.length) ambiguous = true;
  return { accesses, ambiguous };
}

/** Provider-qualified paths can contribute deny guesses only. Never resolve
 * UNC/network locations or non-filesystem PSDrives on the host. */
export function classifyPowerShellPath(target: string, platform: NodeJS.Platform = process.platform):
  { kind: 'filesystem' | 'review' | 'network'; candidate?: string } {
  const clean = target.replace(/\\/g, '/');
  if (clean.startsWith('//') || /DavWWWRoot|@SSL@/i.test(clean)) return { kind: 'network' };
  if (clean.includes('::')) {
    const tail = clean.slice(clean.indexOf('::') + 2);
    const candidate = classifyPowerShellPath(tail, platform);
    return candidate.kind === 'filesystem' ? { kind: 'review', candidate: candidate.candidate } : { kind: 'review' };
  }
  if (/[\r\n\0*?[\]~$]/.test(clean)) return { kind: 'review' };
  if (clean.includes(':') && !(platform === 'win32' && /^[a-z]:\//i.test(clean) && !clean.slice(2).includes(':')))
    return { kind: 'review' };
  return { kind: 'filesystem', candidate: clean };
}
