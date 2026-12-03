import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

// Deliberately conservative lexical audit: HEX literals and direct palette
// utilities. Semantic tokens are not counted. This is a ratchet, not a CSS AST
// parser or an assertion that every recorded legacy literal is a design defect.
export function countDesignColors(source) {
 const counts = {};
 const add = literal => { counts[literal] = (counts[literal] ?? 0) + 1; };
 for (const match of source.matchAll(/#[a-fA-F0-9]{3,8}\b/g)) add(match[0].toLowerCase());
 for (const match of source.matchAll(/\b(?:bg|text|border|ring|fill|stroke|from|to|via|shadow|outline|decoration|accent|caret|divide|placeholder)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3}\b/g)) add(match[0]);
 return Object.fromEntries(Object.entries(counts).sort());
}

function* files(dir) {
 for (const entry of readdirSync(dir,{withFileTypes:true})) {
  const filename=path.join(dir,entry.name);
  if(entry.isDirectory()) yield* files(filename);
  else if(entry.isFile()&&filename.endsWith('.tsx')&&!/\.(test|spec)\./.test(filename)) yield filename;
 }
}

export function auditDesignColors(root,policy) {
 const observed=new Map();
 const violations=[];
 for(const scope of policy.roots){
  for(const filename of files(path.join(root,scope))){
   const relative=path.relative(root,filename).split(path.sep).join('/');
   observed.set(relative,countDesignColors(readFileSync(filename,'utf8')));
  }
 }
 const all=new Set([...observed.keys(),...Object.keys(policy.records)]);
 for(const relative of [...all].sort()){
  const record=policy.records[relative];
  const actual=observed.get(relative)??{};
  const allowed=record?.literals??{};
  if(record&&(!record.reason||!record.disposition)){
   violations.push({path:relative,kind:'invalid-budget'});
  }
  for(const literal of new Set([...Object.keys(actual),...Object.keys(allowed)])){
   const count=actual[literal]??0, budget=allowed[literal]??0;
   if(count!==budget) violations.push({path:relative,literal,count,budget,kind:count>budget?'growth':'stale-budget'});
  }
 }
 return {scanned:observed.size,violations};
}
