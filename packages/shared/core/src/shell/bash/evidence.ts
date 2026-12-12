import type { SimpleCommand } from './ast.js';
import { analyzeBashSecurity } from './bashSecurity.js';
import { PATH_EXTRACTORS, COMMAND_OPERATION_TYPE, stripWrappersFromArgv, type PathCommand } from './pathValidation.js';
import { referenceReadOnlyCandidate, referenceFiniteReadOperands } from './readOnlyValidation.js';
export { referenceBashCreatePaths } from './modeValidation.js';
import { referenceBashTransferOperands } from './modeValidation.js';
import { analyzeSed } from './sedValidation.js';
import { literalSearchOperands, literalFindOperands, literalDirectorySearchOperands } from '../searchOperands.js';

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
    // Reuse the same option/operand grammar as the read-only classifier.
    // Here paths are restriction evidence, so absolute or external paths
    // are retained for the Host to validate, not treated as a grant.
    const operand=(value:string)=>!!value&&value!=='-';
    const search= name==='grep'||name==='rg' ? literalSearchOperands(name,argv.slice(1),operand)
      : name==='find' ? literalFindOperands(argv.slice(1),operand)
      : argv[0]==='fd'||argv[0]==='fdfind'||argv[0]==='tree' ? literalDirectorySearchOperands(argv[0],argv.slice(1),operand)
      : undefined;
    const finiteRead=referenceFiniteReadOperands(argv);
    const transfer=referenceBashTransferOperands(argv);
    if(transfer){
      for(const source of transfer.sources)paths.push({path:source,operation:transfer.kind==='cp'?'read':'write'});
      paths.push({path:transfer.destination,operation:'write'});
    } else if(finiteRead){
      for(const value of finiteRead.paths)paths.push({path:value,operation:'read'});
    } else if(search){
      for(const value of search.paths)paths.push({path:value,operation:'read'});
    } else if (sed) {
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

