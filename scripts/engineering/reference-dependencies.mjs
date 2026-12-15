import ts from 'typescript';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const prefix = 'restored-src/src/';
const recovery = 'migration/capabilities/reference-recovery/';
const production = 'apps/cli/src/';
// Only explicitly reconstructed files qualify as production candidates.
const promoted = new Set(["types/notebook.ts","types/message.ts","types/tools.ts","types/utils.ts","constants/querySource.ts"]);
const source = /\.[cm]?[jt]sx?$/;
const sort = (a,b) => a < b ? -1 : a > b ? 1 : 0;
const slash = p => p.split(path.sep).join('/');
const literal = n => n && (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n));

/** Read-only audit. Explicit type syntax is evidence, not a claim about erased
 * mixed imports. Dynamic computed imports and build flags are not resolved. */
export function auditReference(tracked, read) {
  const files = [...new Set(tracked)].filter(p => p.startsWith(prefix) && source.test(p)).sort(sort);
  const known = new Set(tracked);
  const missing = new Map();
  const edges = [];
  const computed = [];
  const diagnostics = [];
  function candidates(base) {
    const stem = base.replace(/\.(?:mjs|cjs|js|jsx|mts|cts|ts|tsx)$/, '');
    const suffixes = base.endsWith('.mjs') ? ['.mts','.d.mts','.mjs'] :
      base.endsWith('.cjs') ? ['.cts','.d.cts','.cjs'] : ['.ts','.tsx','.d.ts','.js','.jsx','.json'];
    return [...new Set([base,...suffixes.map(s=>stem+s),...suffixes.map(s=>base+'/index'+s)])];
  }
  for (const file of files) {
    const ast = ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, true);
    for (const error of ast.parseDiagnostics ?? []) {
      diagnostics.push({file, code:error.code, message:ts.flattenDiagnosticMessageText(error.messageText,'\n')});
    }
    function record(spec, kind, node) {
      if (!spec.startsWith('.') && !spec.startsWith('src/')) return;
      const base = path.posix.normalize(spec.startsWith('src/') ? 'restored-src/'+spec : path.posix.join(path.posix.dirname(file),spec));
      const line = ast.getLineAndCharacterOfPosition(node.getStart(ast)).line+1;
      if (!base.startsWith(prefix)) {
        edges.push({file,line,spec,kind,target:null,status:'outside-reference'});
        return;
      }
      const choices = candidates(base);
      const target = choices.find(p=>known.has(p));
      const row = {file,line,spec,kind,target:target??null,status:target?'present':'missing'};
      edges.push(row);
      if (target) return;
      const key = base.replace(/\.(?:mjs|cjs|js|jsx|mts|cts|ts|tsx)$/,'');
      const item = missing.get(key) ?? {path:key,importers:[],reconstruction:[]};
      item.importers.push({file,line,spec,kind});
      const relative = choices.map(p=>p.slice(prefix.length));
      const reconstructed = relative.flatMap(p=>[recovery+p,...(promoted.has(p)?[production+p]:[])]);
      item.reconstruction = [...new Set([...item.reconstruction,...reconstructed.filter(p=>known.has(p))])].sort(sort);
      missing.set(key,item);
    }
    function visit(node) {
      if (ts.isImportDeclaration(node) && literal(node.moduleSpecifier)) {
        const clause=node.importClause;
        const bindings=clause?.namedBindings;
        const typeOnly=clause?.isTypeOnly || (!clause?.name && bindings && ts.isNamedImports(bindings) && bindings.elements.length>0 && bindings.elements.every(e=>e.isTypeOnly));
        record(node.moduleSpecifier.text,typeOnly?'type-only':'value-or-mixed',node);
      } else if (ts.isExportDeclaration(node) && literal(node.moduleSpecifier)) {
        const clause=node.exportClause;
        const typeOnly=node.isTypeOnly || (clause && ts.isNamedExports(clause) && clause.elements.length>0 && clause.elements.every(e=>e.isTypeOnly));
        record(node.moduleSpecifier.text,typeOnly?'type-only':'value-or-mixed',node);
      } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && literal(node.argument.literal)) {
        record(node.argument.literal.text,'type-only',node);
      } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference) && literal(node.moduleReference.expression)) {
        record(node.moduleReference.expression.text,node.isTypeOnly?'type-only':'value-or-mixed',node);
      } else if (ts.isCallExpression(node) && (node.expression.kind===ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text==='require'))) {
        if (literal(node.arguments[0])) record(node.arguments[0].text,'dynamic-literal',node);
        else computed.push({file,line:ast.getLineAndCharacterOfPosition(node.getStart(ast)).line+1});
      }
      ts.forEachChild(node,visit);
    }
    visit(ast);
  }
  const modules=[...missing.values()].sort((a,b)=>sort(a.path,b.path)).map(m=>({
    ...m,classification:m.importers.every(e=>e.kind==='type-only')?'explicit-type-only':'runtime-or-unclassified',
    distinctImporters:new Set(m.importers.map(e=>e.file)).size,
  }));
  return {sourceFiles:files.length,localEdges:edges.length,missingModules:modules,computedImports:computed,parseDiagnostics:diagnostics,outsideReference:edges.filter(e=>e.status==='outside-reference')};
}

const self=fileURLToPath(import.meta.url);
if(process.argv[1] && path.resolve(process.argv[1])===self) {
  const root=path.resolve(path.dirname(self),'../..');
  const tracked=execFileSync('git',['ls-files','-z'],{cwd:root,encoding:'utf8',maxBuffer:32*1024*1024}).split('\0').filter(Boolean).map(slash);
  const report=auditReference(tracked,p=>readFileSync(path.join(root,p),'utf8'));
  process.stdout.write(JSON.stringify(report,null,2)+'\n');
}
