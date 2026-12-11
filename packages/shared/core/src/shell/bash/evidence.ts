import type { SimpleCommand } from './ast.js';
import { analyzeBashSecurity } from './bashSecurity.js';
import { PATH_EXTRACTORS, COMMAND_OPERATION_TYPE, stripWrappersFromArgv, type PathCommand } from './pathValidation.js';
import { referenceReadOnlyCandidate } from './readOnlyValidation.js';
export { referenceBashCreatePaths } from './modeValidation.js';
import { analyzeSed } from './sedValidation.js';

export type ReferenceBashAccess = { path: string; operation: 'read' | 'write' | 'create' };
export type ReferenceBashCommand = { command: SimpleCommand; argv: string[]; paths: ReferenceBashAccess[]; readOnlyCandidate: boolean };
export type ReferenceBashEvidence = { kind: 'simple'; commands: ReferenceBashCommand[] } | { kind: 'review'; reason: string };

/** Reference AST/semantics are a second independent gate. The existing
 * literal executor contract is not widened on an unrecognized construct.
 * Path extractors are restriction evidence, not a blanket root grant. */
export function analyzeReferenceBash(command: unknown): ReferenceBashEvidence {
  const result=analyzeBashSecurity(command);
  if(result.kind!=='simple')return {kind:'review',reason:result.reason};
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

