import { parseForSecurityFromAst, checkSemantics, type SimpleCommand } from './ast.js';
import { parseCommandRawSync, PARSE_ABORTED, type Node } from './parser.js';

export type BashSecurityEvidence =
  | {kind:'simple';root:Node;commands:SimpleCommand[]}
  | {kind:'review';stage:'input'|'parser'|'ast'|'semantics';reason:string};

/** Single security-analysis entry point, using the existing reference-derived
 * parser and semantic checks. No legacy fallback can authorize an invocation
 * if parsing aborts or the semantic evidence is incomplete.
 *
 * This is the deterministic AST path; legacy heredoc, dynamic commands and
 * platform-specific exception handling remain review-only. */
export function analyzeBashSecurity(command:unknown):BashSecurityEvidence {
  if(typeof command!=='string'||!command||command.length>10000)
    return {kind:'review',stage:'input',reason:'Invalid Bash command'};
  const root=parseCommandRawSync(command);
  if(root===null)return {kind:'review',stage:'parser',reason:'Reference parser unavailable'};
  if(root===PARSE_ABORTED)return {kind:'review',stage:'parser',reason:'Reference parser aborted'};
  const result=parseForSecurityFromAst(command,root);
  if(result.kind!=='simple')return {kind:'review',stage:'ast',reason:result.kind==='too-complex'?result.reason:'Parser unavailable'};
  const semantics=checkSemantics(result.commands);
  if(!semantics.ok)return {kind:'review',stage:'semantics',reason:semantics.reason};
  return {kind:'simple',root,commands:result.commands};
}
