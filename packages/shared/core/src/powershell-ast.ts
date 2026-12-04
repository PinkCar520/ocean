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
$result = @{
  schema = 1
  source = $source
  valid = ($errors.Count -eq 0)
  errors = @($errors | ForEach-Object { $_.Message })
  simple = ($null -eq $ast.ParamBlock -and $null -eq $ast.BeginBlock -and $null -eq $ast.ProcessBlock -and $null -eq $ast.DynamicParamBlock -and
    $statements.Count -eq 1 -and $statements[0].GetType().Name -eq 'PipelineAst' -and
    $statements[0].PipelineElements.Count -eq 1 -and $commands.Count -eq 1)
  nodes = @($all | ForEach-Object { $_.GetType().Name })
  tokens = @($tokens | ForEach-Object { $_.Kind.ToString() })
  commands = @($commands | ForEach-Object {
    $cmd = $_
    @{
      name = $cmd.GetCommandName()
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
        }
      })
    }
  })
}
Microsoft.PowerShell.Utility\ConvertTo-Json -InputObject $result -Depth 8 -Compress
`;

export interface PowerShellAstElement {
  kind: string;
  text: string;
  value: string | null;
  parameter: string | null;
  hasArgument: boolean;
}
export interface PowerShellAstEvidence {
  schema: 1;
  source: string;
  valid: boolean;
  simple: boolean;
  errors: string[];
  nodes: string[];
  tokens: string[];
  commands: Array<{ name: string | null; invocationOperator: string; redirections: string[]; elements: PowerShellAstElement[] }>;
}

function stringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string');
}
function nullableString(value: unknown): boolean {
  return value === null || typeof value === 'string';
}
export function decodePowerShellAst(output: string): PowerShellAstEvidence | undefined {
  try {
    if (Buffer.byteLength(output, 'utf8') > MAX_OUTPUT_BYTES) return undefined;
    const x = JSON.parse(output.replace(/^\uFEFF/, ''));
    if (!x || x.schema !== 1 || typeof x.source !== 'string' || typeof x.valid !== 'boolean' || typeof x.simple !== 'boolean' ||
        !stringArray(x.errors) || !stringArray(x.nodes) || !stringArray(x.tokens) || !Array.isArray(x.commands)) return undefined;
    if (!x.commands.every((c: any) => c && nullableString(c.name) && typeof c.invocationOperator === 'string' &&
        stringArray(c.redirections) && Array.isArray(c.elements) && c.elements.every((e: any) =>
          e && typeof e.kind === 'string' && typeof e.text === 'string' && nullableString(e.value) &&
          nullableString(e.parameter) && typeof e.hasArgument === 'boolean'))) return undefined;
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
  const cmd = evidence.commands[0];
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
