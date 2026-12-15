declare module 'shell-quote' {
  export type ControlOperator = '||'|'&&'|';;'|'|&'|'<('|'>('| '>>'|'>&'|'&'|';'|'('|')'|'|'|'<'|'>'|'<<<'|'<<'|'<<-'|'&>'|'&>>'|'>|'|'<&'|'<>'|';&'|';;&';
  export type ParseEntry=string|{op:ControlOperator}|{op:'glob';pattern:string}|{comment:string};
  export function quote(args:readonly string[]):string;
  export function parse(command:string,env?:Record<string,string|undefined>|((key:string)=>string|undefined)):ParseEntry[];
}
