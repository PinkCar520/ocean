import { parseCommandRawSync, PARSE_ABORTED, type Node } from './parser.js';
import { checkSemantics, parseForSecurityFromAst, type SimpleCommand } from './ast.js';
import type { LiteralBashSegment } from './commands.js';

export type CommandOperator = '&&' | '||' | ';' | '|';
export interface ParsedCommandSegment {
  text: string;
  operator?: CommandOperator;
  command: SimpleCommand;
}
export interface ParsedBashCommand {
  originalCommand: string;
  segments: ParsedCommandSegment[];
  pipeSegments: string[];
  outputRedirections: { target: string; operator: '>' | '>>' }[];
}

/** Reference ParsedCommand responsibility: structural operators, original
 * UTF-8 source spans and separate redirect evidence. Unsupported compound
 * structures fail closed. This projection does not confer authority. */
export function parseBashCommandStructure(source: unknown): ParsedBashCommand | undefined {
  if (typeof source !== 'string' || !source.trim() || source.length > 8192 ||
      /[\x00-\x1f\x7f]/.test(source)) return;
  const root = parseCommandRawSync(source);
  if (!root || root === PARSE_ABORTED) return;
  const security = parseForSecurityFromAst(source,root);
  if (security.kind !== 'simple' || !checkSemantics(security.commands).ok) return;
  const operators: {start:number;end:number;operator:CommandOperator}[]=[];
  let leaves=0;
  const walk=(node:Node):boolean=>{
    if (node.type==='command') {leaves++;return true;}
    if (['&&','||',';','|'].includes(node.type)) {
      operators.push({start:node.startIndex,end:node.endIndex,operator:node.type as CommandOperator});
      return true;
    }
    if (node.type==='redirected_statement') {
      // The reference grammar can hoist trailing redirects over lists.
      // The security walker attributes them to the final command.
      const body=node.children.filter(child=>child.type!=='file_redirect');
      return body.length===1 && walk(body[0]);
    }
    if (!['program','list','pipeline'].includes(node.type)) return false;
    return node.children.every(walk);
  };
  if (!walk(root) || leaves!==security.commands.length || leaves!==operators.length+1 || leaves>32) return;
  operators.sort((a,b)=>a.start-b.start);
  const bytes=Buffer.from(source,'utf8');
  const segments:ParsedCommandSegment[]=[];
  const pipeSegments:string[]=[];
  let start=0,pipeStart=0;
  for (const [i,op] of operators.entries()) {
    if(op.start<start || op.end>bytes.length || bytes.subarray(op.start,op.end).toString()!==op.operator) return;
    const text=bytes.subarray(start,op.start).toString('utf8').trim();
    if(!text) return;
    segments.push({text,operator:op.operator,command:security.commands[i]});
    if(op.operator==='|') {
      pipeSegments.push(bytes.subarray(pipeStart,op.start).toString('utf8').trim());
      pipeStart=op.end;
    }
    start=op.end;
  }
  const tail=bytes.subarray(start).toString('utf8').trim();
  if(!tail) return;
  segments.push({text:tail,command:security.commands[segments.length]});
  pipeSegments.push(bytes.subarray(pipeStart).toString('utf8').trim());
  const outputRedirections:ParsedBashCommand['outputRedirections']=[];
  for(const segment of segments) for(const redirect of segment.command.redirects) {
    if(redirect.op==='>' || redirect.op==='>>')
      outputRedirections.push({target:redirect.target,operator:redirect.op});
  }
  return {originalCommand:source,segments,pipeSegments,outputRedirections};
}

/** Compare independent parser evidence including operator order and original
 * segment text, not just argv. Never execute a reconstructed command. */
export function agreesWithBashStructure(source: unknown, literal: readonly LiteralBashSegment[]): boolean {
  const parsed=parseBashCommandStructure(source);
  return !!parsed && parsed.segments.length===literal.length && parsed.segments.every((entry,i)=>{
    const expected=literal[i];
    const redirects=entry.command.redirects.map(r=>({op:r.op,target:r.target,fd:r.fd ?? (r.op==='<'?0:1)}));
    return entry.text===expected.text && entry.operator===expected.operator &&
      !entry.command.envVars.length && JSON.stringify(entry.command.argv)===JSON.stringify(expected.words) &&
      JSON.stringify(redirects)===JSON.stringify(expected.redirects??[]);
  });
}
