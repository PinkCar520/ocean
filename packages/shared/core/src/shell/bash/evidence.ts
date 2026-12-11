import { parseForSecurityFromAst, checkSemantics, type SimpleCommand } from './ast.js';
import { parseCommandRawSync } from './parser.js';
import { PATH_EXTRACTORS, COMMAND_OPERATION_TYPE, stripWrappersFromArgv, type PathCommand } from './pathValidation.js';
import { referenceReadOnlyCandidate } from './readOnlyValidation.js';
import { referenceBashModeCandidate } from './modeValidation.js';
import { analyzeSed } from './sedValidation.js';

export type ReferenceBashAccess = { path: string; operation: 'read' | 'write' | 'create' };
export type ReferenceBashCommand = { command: SimpleCommand; argv: string[]; paths: ReferenceBashAccess[]; readOnlyCandidate: boolean };
export type ReferenceBashEvidence = { kind: 'simple'; commands: ReferenceBashCommand[] } | { kind: 'review'; reason: string };

/** Reference AST/semantics are a second independent gate. The existing
 * literal executor contract is not widened on an unrecognized construct.
 * Path extractors are restriction evidence, not a blanket root grant. */
export function analyzeReferenceBash(command: unknown): ReferenceBashEvidence {
  if (typeof command !== 'string' || !command || command.length > 10000) return {kind:'review',reason:'Invalid Bash command'};
  const root = parseCommandRawSync(command);
  if (root === null) return {kind:'review',reason:'Reference parser unavailable'};
  const result = parseForSecurityFromAst(command, root);
  if (result.kind !== 'simple') return {kind:'review',reason:result.kind === 'too-complex' ? result.reason : 'Parser unavailable'};
  const semantics = checkSemantics(result.commands);
  if (!semantics.ok) return {kind:'review',reason:semantics.reason};
  const commands: ReferenceBashCommand[] = [];
  for (const item of result.commands) {
    const argv = stripWrappersFromArgv(item.argv);
    const name = argv[0] as PathCommand;
    const paths: ReferenceBashAccess[] = [];
    const sed = argv[0] === 'sed' ? analyzeSed(argv) : undefined;
    if (sed) {
      for (const value of sed.paths) paths.push({path:value,operation:sed.kind==='edit'?'write':'read'});
    } else if (name && Object.hasOwn(PATH_EXTRACTORS,name)) {
      for (const value of PATH_EXTRACTORS[name](argv.slice(1))) {
        if (value && value !== '-') paths.push({path:value,operation:COMMAND_OPERATION_TYPE[name]});
      }
    }
    for (const redirect of item.redirects) {
      if (redirect.op === '>' || redirect.op === '>>' || redirect.op === '>|' || redirect.op === '&>' || redirect.op === '&>>')
        paths.push({path:redirect.target,operation:'write'});
      if (redirect.op === '<') paths.push({path:redirect.target,operation:'read'});
    }
    commands.push({command:item,argv,paths,readOnlyCandidate:referenceReadOnlyCandidate(item.text,argv)});
  }
  return {kind:'simple',commands};
}

/** Adapt acceptEdits to a proven literal nonrecursive create subset.
 * Other reference mode candidates still require full mutation-path
 * validation; the mode must never bypass an explicit Ask or Deny. */
export function referenceBashCreatePaths(mode: string, argv: readonly string[]): string[] | undefined {
  if (!referenceBashModeCandidate(mode,argv)) return;
  const [exe,...args] = argv;
  if (exe !== 'mkdir' && exe !== 'touch') return;
  const paths: string[] = [];
  let options = true;
  for (const arg of args) {
    if (options && arg === '--') { options = false; continue; }
    if (options && arg.startsWith('-')) {
      if (exe === 'mkdir' && arg === '-p') continue;
      return;
    }
    if (!arg || arg.startsWith('-') || arg.startsWith('/') || arg.includes('~') || /[\x00-\x1f\x7f\\:*?[\]{}$]/.test(arg) ||
        arg.split('/').some(part => part === '..')) return;
    paths.push(arg);
  }
  return paths.length ? paths : undefined;
}
