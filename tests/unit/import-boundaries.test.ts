// Tier 1: parse imports using Bun's scanner; catch static/dynamic dependency escapes.
import { test, expect } from 'bun:test';
import ts from 'typescript';
import{resolve,relative,dirname}from'node:path';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
// Bun's TSX scanner reports synthesized React require calls; inspect source imports with the TS parser.
function tsxImports(source:string){const names:Array<{path:string}>=[];const visit=(node:ts.Node)=>{if((ts.isImportDeclaration(node)||ts.isExportDeclaration(node))&&node.moduleSpecifier&&ts.isStringLiteral(node.moduleSpecifier))names.push({path:node.moduleSpecifier.text});if(ts.isCallExpression(node)&&(node.expression.kind===ts.SyntaxKind.ImportKeyword||ts.isIdentifier(node.expression)&&node.expression.text==='require')&&node.arguments[0]&&ts.isStringLiteral(node.arguments[0]))names.push({path:node.arguments[0].text});ts.forEachChild(node,visit);};visit(ts.createSourceFile('source.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX));return names;}
const root=fileURLToPath(new URL('../../',import.meta.url));
test('libraries have one import owner and core runtime APIs stay behind wrappers',async()=>{
  const scans={js:new Bun.Transpiler({loader:'js'}),ts:new Bun.Transpiler({loader:'ts'}),tsx:new Bun.Transpiler({loader:'tsx',autoImportJSX:false})};

  const owners: Record<string, string>={'vite':'client/vite.config.ts','@vitejs/plugin-react':'client/vite.config.ts','@playwright/test':'e2e/lib/playwright.ts','hono':'core/lib/http.ts','zod':'core/lib/validate.ts','drizzle-orm':'core/lib/db.ts','otpauth':'core/lib/totp.ts','file-type':'core/lib/filetype.ts','postgres':'adapters/database/postgres.adapter.ts','@electric-sql/pglite':'tests/helpers/embedded.ts','@node-rs/argon2':'core/lib/password.ts'};
  const files=[...new Bun.Glob('**/*.{js,ts,tsx}').scanSync({cwd:root})].filter(path=>!path.replaceAll('\\','/').startsWith('node_modules/')&&!path.replaceAll('\\','/').startsWith('.local/')&&!path.replaceAll('\\','/').startsWith('dist/')&&!path.replaceAll('\\','/').startsWith('test-results/')&&!path.replaceAll('\\','/').startsWith('playwright-report/'));
  for(const path of files){
    const normalized=path.replaceAll('\\','/');
    const source=await readFile(root+path,'utf8');
    if((normalized.startsWith('client/src/')||/^modules\/[^/]+\/client\//.test(normalized))){
      const sourceFile=ts.createSourceFile(path,source,ts.ScriptTarget.Latest,true,path.endsWith('.tsx')?ts.ScriptKind.TSX:ts.ScriptKind.TS);
      const checkBrowser=(node:ts.Node)=>{
       if((ts.isImportDeclaration(node)||ts.isExportDeclaration(node))&&node.moduleSpecifier&&ts.isStringLiteral(node.moduleSpecifier)){
        const clause=ts.isImportDeclaration(node)?node.importClause:undefined;
        const typeOnly=ts.isExportDeclaration(node)?node.isTypeOnly:clause?.isTypeOnly||clause?.namedBindings&&ts.isNamedImports(clause.namedBindings)&&!clause.name&&clause.namedBindings.elements.length>0&&clause.namedBindings.elements.every(e=>e.isTypeOnly);
        const spec=node.moduleSpecifier.text;
        if(!typeOnly&&spec.startsWith('.')){const target=relative(root,resolve(dirname(root+path),spec)).replaceAll('\\','/');expect(target.startsWith('client/src/')||/^modules\/[^/]+\/client\//.test(target)).toBe(true);}
        if(!typeOnly)expect(spec.startsWith('node:')||spec.startsWith('bun:')).toBe(false);
       }
       ts.forEachChild(node,checkBrowser);
      };checkBrowser(sourceFile);
    }
    for(const {path:specifier} of (path.endsWith('.tsx')?tsxImports(source):scans[path.endsWith('.ts')?'ts':'js'].scanImports(source))){
      const dependency=Object.keys(owners).find(name=>specifier===name||specifier.startsWith(name+'/'));
      if(dependency)expect(normalized).toBe(owners[dependency]);

    if(normalized.startsWith('core/')&&!normalized.startsWith('core/lib/'))expect(specifier.startsWith('bun:')||specifier.startsWith('node:')).toBe(false);
    }
    if(normalized.startsWith('core/')&&!normalized.startsWith('core/lib/'))expect(/\b(?:Bun|process|Buffer)\s*[.(]/.test(source)).toBe(false);
  }
});
