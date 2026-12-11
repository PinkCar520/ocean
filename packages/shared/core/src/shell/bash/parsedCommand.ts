import type { Node } from './parser.js';
import type { SimpleCommand } from './ast.js';
import { analyzeBashSecurity } from './bashSecurity.js';
import { inspectBashSyntax, collectBashSyntax, removeOutputRedirectSpans, type OutputRedirection, type BashSyntaxEvidence, type LiteralBashSegment } from './commands.js';
import { analyzeCommandTree, type TreeSitterAnalysis } from './treeSitterAnalysis.js';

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
  const security=analyzeBashSecurity(source);
  if(security.kind!=='simple')return;
  const root=security.root;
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


/** ParsedCommand contract: structural inspection is distinct from permission
 * certification. Complex commands retain original source and AST evidence,
 * even when the narrow authorization parser declines them. */
export interface IParsedCommand{
  readonly originalCommand:string;
  toString():string;
  getPipeSegments():string[];
  withoutOutputRedirections():string;
  getOutputRedirections():OutputRedirection[];
  getTreeSitterAnalysis():TreeSitterAnalysis|null;
  getRestrictionCommands():string[];
  hasDangerousRedirection():boolean;
}
class StructuralParsedCommand implements IParsedCommand{
  private readonly bytes:Buffer;
  private readonly analysis:TreeSitterAnalysis|null;
  constructor(readonly originalCommand:string,private readonly syntax:BashSyntaxEvidence|undefined){
    this.bytes=Buffer.from(originalCommand,'utf8');
    this.analysis=syntax&&!syntax.hasParseError?analyzeCommandTree(syntax.root,originalCommand):null;
  }
  toString(){return this.originalCommand;}
  getPipeSegments(){
    const positions=this.syntax?.pipePositions??[];
    if(!positions.length||!this.analysis)return [this.originalCommand];
    let cursor=0;const parts:string[]=[];
    for(const position of positions){
      const part=this.bytes.subarray(cursor,position).toString('utf8').trim();
      if(part)parts.push(part);
      cursor=position+1;
    }
    const tail=this.bytes.subarray(cursor).toString('utf8').trim();
    if(tail)parts.push(tail);
    return parts.length?parts:[this.originalCommand];
  }
  withoutOutputRedirections(){
    if(!this.syntax||this.syntax.hasDangerousRedirection||!this.syntax.outputRedirections.length)return this.originalCommand;
    return removeOutputRedirectSpans(this.originalCommand,this.syntax.outputRedirections);
  }
  getOutputRedirections(){
    return (this.syntax?.outputRedirections??[]).map(({target,operator})=>({target,operator}));
  }
  getTreeSitterAnalysis(){return this.analysis?structuredClone(this.analysis):null;}
  getRestrictionCommands(){return [...new Set(this.syntax?.commandNodes??[])];}
  hasDangerousRedirection(){return !this.syntax||this.syntax.hasDangerousRedirection;}
}
export function buildParsedCommandFromRoot(source:string,root:Node):IParsedCommand{
  return new StructuralParsedCommand(source,collectBashSyntax(source,root));
}
let last: {source:string;parsed:IParsedCommand}|undefined;
export function inspectParsedCommand(source:unknown):IParsedCommand|null{
  if(typeof source!=='string'||!source.trim()||source.length>10000||source.includes('\0'))return null;
  if(last?.source===source)return last.parsed;
  const parsed=new StructuralParsedCommand(source,inspectBashSyntax(source));
  last={source,parsed};
  return parsed;
}
export const ParsedCommand={
  async parse(source:string):Promise<IParsedCommand|null>{return inspectParsedCommand(source);},
};
