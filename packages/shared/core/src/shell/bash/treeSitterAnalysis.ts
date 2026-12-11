import type { Node } from './parser.js';

type Span={start:number;end:number};
type QuoteSpan=Span&{kind:'single'|'double'|'ansi'|'heredoc'};
export interface QuoteContext {
  withDoubleQuotes:string;
  fullyUnquoted:string;
  unquotedKeepQuoteChars:string;
}
export interface CompoundStructure {
  hasCompoundOperators:boolean;
  hasPipeline:boolean;
  hasSubshell:boolean;
  hasCommandGroup:boolean;
  operators:string[];
  segments:string[];
}
export interface DangerousPatterns {
  hasCommandSubstitution:boolean;
  hasProcessSubstitution:boolean;
  hasParameterExpansion:boolean;
  hasHeredoc:boolean;
  hasComment:boolean;
}
export interface TreeSitterAnalysis {
  quoteContext:QuoteContext;
  compoundStructure:CompoundStructure;
  hasActualOperatorNodes:boolean;
  dangerousPatterns:DangerousPatterns;
}
const slice=(bytes:Buffer,start:number,end:number)=>bytes.subarray(start,end).toString('utf8');
function render(bytes:Buffer,spans:readonly (Span&{replacement?:string})[]):string{
  // Outer spans take precedence over contained spans. Never use UTF-8
  // parser offsets as UTF-16 indices, nor normalize quoted whitespace.
  let cursor=0;const result:string[]=[];
  for(const span of [...spans].sort((a,b)=>a.start-b.start||b.end-a.end)){
    if(span.start<cursor||span.end<span.start||span.end>bytes.length)continue;
    result.push(slice(bytes,cursor,span.start),span.replacement??'');
    cursor=span.end;
  }
  result.push(slice(bytes,cursor,bytes.length));
  return result.join('');
}
export function analyzeCommandTree(root:Node,source:string):TreeSitterAnalysis{
  const bytes=Buffer.from(source,'utf8'),quotes:QuoteSpan[]=[];
  const dangerousPatterns:DangerousPatterns={hasCommandSubstitution:false,hasProcessSubstitution:false,hasParameterExpansion:false,hasHeredoc:false,hasComment:false};
  let actual=false;
  const stack:{node:Node;inDouble:boolean}[]=[{node:root,inDouble:false}];
  while(stack.length){
    const {node,inDouble}=stack.pop()!;
    const add=(kind:QuoteSpan['kind'])=>quotes.push({start:node.startIndex,end:node.endIndex,kind});
    if(node.type==='command_substitution')dangerousPatterns.hasCommandSubstitution=true;
    if(node.type==='process_substitution')dangerousPatterns.hasProcessSubstitution=true;
    if(node.type==='expansion'||node.type==='simple_expansion')dangerousPatterns.hasParameterExpansion=true;
    if(node.type==='comment')dangerousPatterns.hasComment=true;
    if([';','&&','||','list'].includes(node.type))actual=true;
    if(node.type==='raw_string'){add('single');continue;}
    if(node.type==='ansi_c_string'){add('ansi');continue;}
    if(node.type==='string'&&!inDouble)add('double');
    if(node.type==='heredoc_redirect'){
      dangerousPatterns.hasHeredoc=true;
      const delimiter=node.children.find(child=>child.type==='heredoc_start')?.text??'';
      if(/['"\\]/.test(delimiter)){add('heredoc');continue;}
    }
    for(const child of node.children)stack.push({node:child,inDouble:inDouble||node.type==='string'});
  }
  const stripSingles=quotes.filter(q=>q.kind!=='double');
  const delimiters=quotes.filter(q=>q.kind==='double'&&q.end-q.start>=2)
    .flatMap(q=>[{start:q.start,end:q.start+1},{start:q.end-1,end:q.end}]);
  const quoteContext:QuoteContext={
    withDoubleQuotes:render(bytes,[...stripSingles,...delimiters]),
    fullyUnquoted:render(bytes,quotes),
    unquotedKeepQuoteChars:render(bytes,quotes.map(q=>({...q,replacement:q.kind==='single'?"''":q.kind==='double'?'""':q.kind==='ansi'?"$''":''}))),
  };
  const operators:{offset:number;value:string}[]=[],parts:{offset:number;text:string}[]=[];
  let hasPipeline=false,hasSubshell=false,hasCommandGroup=false;
  const pending:Node[]=[root];
  while(pending.length){
    const node=pending.pop()!;
    if(['&&','||',';'].includes(node.type)){operators.push({offset:node.startIndex,value:node.type});continue;}
    if(node.type==='pipeline'){hasPipeline=true;parts.push({offset:node.startIndex,text:node.text});continue;}
    if(node.type==='subshell'){hasSubshell=true;parts.push({offset:node.startIndex,text:node.text});continue;}
    if(node.type==='compound_statement'){hasCommandGroup=true;parts.push({offset:node.startIndex,text:node.text});continue;}
    if(['command','declaration_command','variable_assignment'].includes(node.type)){parts.push({offset:node.startIndex,text:node.text});continue;}
    if(['file_redirect','heredoc_redirect','herestring_redirect'].includes(node.type))continue;
    if(node.type==='program'||node.type==='list'||node.type==='redirected_statement'){
      pending.push(...[...node.children].reverse());continue;
    }
    if(['negated_command','if_statement','while_statement','for_statement','case_statement','function_definition'].includes(node.type)){
      parts.push({offset:node.startIndex,text:node.text});
      // Inspect structural descendants without misclassifying quoted argv.
      const descendants=[...node.children];
      while(descendants.length){
        const child=descendants.pop()!;
        if(child.type==='pipeline')hasPipeline=true;
        if(child.type==='subshell')hasSubshell=true;
        if(child.type==='compound_statement')hasCommandGroup=true;
        if(!['command','raw_string','string','ansi_c_string'].includes(child.type))descendants.push(...child.children);
      }
    }
  }
  operators.sort((a,b)=>a.offset-b.offset);parts.sort((a,b)=>a.offset-b.offset);
  return {quoteContext,compoundStructure:{hasCompoundOperators:operators.length>0,hasPipeline,hasSubshell,hasCommandGroup,
    operators:operators.map(op=>op.value),segments:parts.length?parts.map(p=>p.text):[source]},
    hasActualOperatorNodes:actual,dangerousPatterns};
}
