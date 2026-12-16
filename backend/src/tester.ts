import type { SyntaxNode } from '@lezer/common';
import { parser as python } from '@lezer/python';
import ts from 'typescript';
import { command } from './process.ts';

export const testerInstructions = `Compare the implementation and existing tests with every acceptance criterion. Fill coverage gaps yourself by creating or extending unit tests, including edge cases, regressions, fixtures and mocks. Never return a ticket solely for missing tests. Use conventional test directories or filenames such as tests/, __mocks__/, *.test.ts or *_test.py. Extend existing tests additively. Added code in an existing test file must not reassign, shadow or patch anything it did not create; if a new test needs that, put it in a new test file. In existing source files other than Python, JavaScript and TypeScript, only append after the current content; if a test cannot be appended, put it in a new test file. Edit only test files in the assigned worktree. Never change production code, remove, skip or weaken tests, or ignore known defects. Leave changes uncommitted. The manager commits and pushes tests to the existing PR branch even for failing tests. Do not run Git mutations, create branches or PRs, or merge.
Run the updated suite after your last edit. If permissions prevent execution, the manager can run a configured testCommand. Report coverage assessed, tests added, results and remaining issues. Include an evidence entry starting with "Suite:" giving the command and actual result when you ran it. Fail for implementation defects with failing test names, expected and actual behavior and reproduction steps. Block if coverage remains insufficient or verification is unavailable. Pass only with sufficient coverage and successful verification.`;

export function isTestPath(path:string) {
  return !path.split('/').includes('..') &&
    /(?:^|\/)(?:tests?|fixtures?|mocks?|__tests__|specs?|__mocks__|__fixtures__)\/|(?:^|\/)(?:test_[^/]+\.py|conftest\.py)$|(?:[._-](?:test|spec|mock|fixture)|Tests?)\.[^/.]+$/.test(path);
}

type Git = (args:string[],cwd:string)=>Promise<string>;

export async function beginTesting(git:Git,cwd:string,branch:string,target:string) {
  if(!branch || branch===target || await git(['branch','--show-current'],cwd)!==branch)
    throw Error('Testing requires the existing feature branch');
  if(await git(['status','--porcelain'],cwd)) throw Error('Testing requires a clean worktree');
  const head=await git(['rev-parse','HEAD'],cwd);
  const remote=await git(['ls-remote','origin',`refs/heads/${branch}`],cwd);
  if(remote.split(/\s/)[0]!==head) throw Error('Feature branch differs from origin. Synchronize before testing.');
  return head;
}

// A diff alone cannot tell whether an unchanged assertion is still reachable.
function addsExit(node:ts.Node):boolean {
  // A new helper or test callback has its own control flow.
  if(ts.isFunctionLike(node)) return false;
  return ts.isReturnStatement(node) || ts.isBreakStatement(node) ||
    ts.isContinueStatement(node) || !!ts.forEachChild(node,addsExit);
}

// Names a statement introduces into its enclosing scope.
function declaredNames(node:ts.Node):string[] {
  const binding=(name:ts.BindingName):string[]=>ts.isIdentifier(name) ? [name.text] :
    name.elements.flatMap(element=>ts.isBindingElement(element) ? binding(element.name) : []);
  if(ts.isVariableStatement(node)) return node.declarationList.declarations.flatMap(d=>binding(d.name));
  if((ts.isFunctionDeclaration(node)||ts.isClassDeclaration(node)||ts.isEnumDeclaration(node)||ts.isModuleDeclaration(node)) && node.name)
    return [node.name.getText()];
  if(ts.isImportEqualsDeclaration(node)) return [node.name.text];
  if(ts.isImportDeclaration(node)) {
    const clause=node.importClause,named=clause?.namedBindings;
    return [clause?.name?.text,...(!named ? [] : ts.isNamespaceImport(named) ? [named.name.text] :
      named.elements.map(element=>element.name.text))].filter((name):name is string=>!!name);
  }
  return [];
}

function referencedNames(node:ts.Node,names=new Set<string>()) {
  if(ts.isIdentifier(node) && !(ts.isPropertyAccessExpression(node.parent) && node.parent.name===node)) names.add(node.text);
  ts.forEachChild(node,child=>{referencedNames(child,names);});
  return names;
}

// Added code may only change what it created, otherwise it can silence existing assertions.
function overridesExisting(added:ts.Statement,block:ts.Node) {
  const used=referencedNames(block);
  if(declaredNames(added).some(name=>used.has(name))) return true;
  const declared=new Set<string>(),owned=new Set<string>();
  const collect=(node:ts.Node)=>{
    if((ts.isVariableDeclaration(node)||ts.isParameter(node)) && ts.isIdentifier(node.name)) {
      declared.add(node.name.text);
      const value=ts.isVariableDeclaration(node) ? node.initializer : undefined;
      if(value && (ts.isObjectLiteralExpression(value)||ts.isArrayLiteralExpression(value)||ts.isNewExpression(value)))
        owned.add(node.name.text);
    }
    ts.forEachChild(node,collect);
  };
  collect(added);

  const isOwned=(node:ts.Node|undefined)=>!!node && ts.isIdentifier(node) && owned.has(node.text);
  const writes=(target:ts.Expression)=>{
    if(ts.isIdentifier(target)) return !declared.has(target.text);
    return !((ts.isPropertyAccessExpression(target)||ts.isElementAccessExpression(target)) && isOwned(target.expression));
  };
  const visit=(node:ts.Node,nested:boolean):boolean=>{
    if(ts.isBinaryExpression(node) && node.operatorToken.kind>=ts.SyntaxKind.FirstAssignment &&
      node.operatorToken.kind<=ts.SyntaxKind.LastAssignment && writes(node.left)) return true;
    if((ts.isPrefixUnaryExpression(node)||ts.isPostfixUnaryExpression(node)) &&
      (node.operator===ts.SyntaxKind.PlusPlusToken||node.operator===ts.SyntaxKind.MinusMinusToken) && writes(node.operand)) return true;
    if(ts.isDeleteExpression(node) && writes(node.expression)) return true;
    if(ts.isCallExpression(node)||ts.isNewExpression(node)) {
      const callee=node.expression.getText(),target=node.arguments?.[0];
      if(/^(?:eval|Function|process\.(?:exit|reallyExit|abort)|expect\.extend|(?:jest|vi)\.(?:mock|doMock|stubGlobal))$/.test(callee)) return true;
      if(/^(?:Object\.(?:assign|definePropert(?:y|ies)|setPrototypeOf)|Reflect\.(?:set|defineProperty|deleteProperty|setPrototypeOf))$/.test(callee) &&
        !(target && (ts.isObjectLiteralExpression(target)||isOwned(target)))) return true;
      // New tests may mock collaborators, but never assertions or code shared with existing tests.
      if(/(?:\bmock\.(?:method|getter|setter)|^(?:jest|vi)\.(?:spyOn|replaceProperty)|^sinon\.(?:stub|replace|spy))$/.test(callee) &&
        !isOwned(target) && (!nested || /^(?:assert|expect)\b/.test(target?.getText()??''))) return true;
    }
    const inside=nested||ts.isFunctionLike(node);
    return !!ts.forEachChild(node,child=>visit(child,inside)||undefined);
  };
  return visit(added,false);
}

function preservesStatements(before:ts.Node,after:ts.Node):boolean {
  if(before.kind!==after.kind) return false;
  if(before.getText()===after.getText()) return true;
  if((ts.isBlock(before)||ts.isSourceFile(before)) && (ts.isBlock(after)||ts.isSourceFile(after))) {
    // Keep existing statements in order and in their original enclosing blocks.
    let index=0;
    for(const statement of after.statements) {
      const original=before.statements[index];
      if(original && preservesStatements(original,statement)) index++;
      else if(addsExit(statement) || overridesExisting(statement,before)) return false;
    }
    return index===before.statements.length;
  }
  const oldChildren=before.getChildren(),newChildren=after.getChildren();
  return oldChildren.length>0 && oldChildren.length===newChildren.length &&
    oldChildren.every((child,i)=>preservesStatements(child,newChildren[i]));
}

function pythonAddsExit(node:SyntaxNode):boolean {
  if(node.name==='FunctionDefinition' || node.name==='LambdaExpression') return false;
  // Even an unreachable yield converts the entire test into a generator.
  if(['return','break','continue','yield'].includes(node.name)) return true;
  for(let child=node.firstChild;child;child=child.nextSibling)
    if(pythonAddsExit(child)) return true;
  return false;
}

// The Python counterpart of overridesExisting.
function pythonOverridesExisting(added:SyntaxNode,block:SyntaxNode,original:string,updated:string) {
  const text=(node:SyntaxNode)=>updated.slice(node.from,node.to);
  const used=new Set<string>();
  const cursor=block.cursor();
  do { if(cursor.name==='VariableName') used.add(original.slice(cursor.from,cursor.to)); }
  while(cursor.next() && cursor.from<block.to);

  const declaration=added.name==='DecoratedStatement' ? added.lastChild! : added;
  const names=['FunctionDefinition','ClassDefinition'].includes(declaration.name) ?
    declaration.getChildren('VariableName').slice(0,1) :
    ['AssignStatement','ImportStatement'].includes(declaration.name) ? declaration.getChildren('VariableName') : [];
  if(names.some(name=>used.has(text(name)))) return true;

  const nodes:SyntaxNode[]=[];
  const collect=(node:SyntaxNode)=>{
    nodes.push(node);
    for(let child=node.firstChild;child;child=child.nextSibling) collect(child);
  };
  collect(added);
  // Literals and class instances created by the added code.
  const owned=new Set(nodes.filter(node=>node.name==='AssignStatement' && node.firstChild?.name==='VariableName' &&
    /=\s*(?:\{|\[|(?:\w+\.)*[A-Z]\w*\()/.test(text(node))).map(node=>text(node.firstChild!)));
  const patches=(target:SyntaxNode)=>{
    if(target.name!=='MemberExpression') return false;
    // Instance state is fine, replacing inherited assertions is not.
    if(/^(?:self|cls)\.(?!assert|fail|skip)\w+$/.test(text(target))) return false;
    return !owned.has(text(target.firstChild!));
  };
  return nodes.some(node=>{
    if(node.name==='ScopeStatement') return true;
    if(node.name==='CallExpression')
      return /^(?:setattr|delattr|exec|eval|globals|exit|quit|sys\.exit|os\._exit)$/.test(text(node.firstChild!));
    if(!['AssignStatement','UpdateStatement','DeleteStatement'].includes(node.name)) return false;
    for(let child=node.firstChild;child && child.name!=='AssignOp' && child.name!=='UpdateOp';child=child.nextSibling)
      if(patches(child)) return true;
    return false;
  });
}

function preservesPythonStatements(original:string,updated:string) {
  const tree=python.parse(updated);
  let valid=true;
  tree.iterate({enter(node){ if(node.type.isError) valid=false; }});

  function matches(before:SyntaxNode,after:SyntaxNode):boolean {
    if(before.name!==after.name) return false;
    if(original.slice(before.from,before.to)===updated.slice(after.from,after.to)) return true;
    if(!before.firstChild) return false;
    // Allow extra statements only in suites, keeping expressions and headers intact.
    const suite=before.name==='Script' || before.name==='Body';
    let expected:SyntaxNode|null=before.firstChild;
    for(let child=after.firstChild;child;child=child.nextSibling) {
      if(expected && matches(expected,child)) expected=expected.nextSibling;
      else if(!suite || pythonAddsExit(child) || pythonOverridesExisting(child,before,original,updated)) return false;
    }
    return !expected;
  }

  return valid && matches(python.parse(original).topNode,tree.topNode);
}

// Without a parser, only text after the existing code is assumed not to bypass it.
function appendsOnly(path:string,original:string,updated:string) {
  if(updated===original) return true;
  if(!updated.startsWith(original)) return false;
  const added=updated.slice(original.length);
  // Go runs these hooks before or instead of the existing tests.
  return /^\r?\n/.test(added) && !(/\.go$/i.test(path) && /\bfunc\s+(?:init|TestMain)\b/.test(added));
}

async function weakensExistingTests(git:Git,cwd:string) {
  const modified=await git(['diff','--cached','--no-renames','--diff-filter=M','--name-only','-z'],cwd);
  for(const path of modified.split('\0').filter(Boolean)) {
    if(/\.py$/i.test(path)) {
      if(!preservesPythonStatements(await git(['show','HEAD:'+path],cwd),await git(['show',':'+path],cwd))) return true;
      continue;
    }
    // Data fixtures may be updated in place.
    if(/\.(?:json|ya?ml|toml|xml|csv|txt|md|html)$/i.test(path)) continue;
    if(!/\.[cm]?[jt]sx?$/i.test(path)) {
      if(!appendsOnly(path,await git(['show','HEAD:'+path],cwd),await git(['show',':'+path],cwd))) return true;
      continue;
    }
    const parse=async(ref:string)=>ts.createSourceFile(path,await git(['show',ref+':'+path],cwd),ts.ScriptTarget.Latest,true);
    if(!preservesStatements(await parse('HEAD'),await parse(''))) return true;
  }
  return false;
}

export async function publishTests(git:Git,cwd:string,branch:string,head:string,id:number,name?:string) {
  if(await git(['branch','--show-current'],cwd)!==branch || await git(['rev-parse','HEAD'],cwd)!==head)
    throw Error('Tester changed the branch or HEAD. Inspect the worktree before retrying.');
  await git(['add','-A'],cwd);
  const paths=(await git(['diff','--cached','--no-renames','--name-only','-z'],cwd)).split('\0').filter(Boolean);
  if(!paths.length) return;
  const invalid=paths.filter(path=>!isTestPath(path));
  const unsafe=await git(['diff','--cached','--no-renames','--diff-filter=DT','--name-only'],cwd);
  const modes=await git(['diff','--cached','--summary'],cwd);
  const patch=await git(['diff','--cached','--no-ext-diff','-U0'],cwd);
  // Node's TestContext parameter can have any name.
  const disablesContext=/^\+.*\.[ \t]*(?:skip|todo)[ \t]*\(/m.test(patch);
  if(invalid.length || unsafe || disablesContext || await weakensExistingTests(git,cwd) || /create mode (120000|160000)|mode change/.test(modes) ||
    /^-(?!-- ).*\b(?:test|it|describe|expect|assert\w*|def test_\w+|func Test\w+)\b/m.test(patch) ||
    /^\+.*(?:\b(?:test|it|describe)\.(?:skip|only|todo)\b|@(?:pytest\.mark\.(?:skip|xfail)|unittest\.skip|Disabled|Ignore)\b)/m.test(patch)) {
    await git(['-c','user.name=DarkFab Agent','-c','user.email=agent@darkfab.local','stash','push','-m',`Rejected tester edits DF-${id}`],cwd);
    throw Error(`Tester edits outside permitted scope or disabling tests were stashed: ${invalid.join(', ')||unsafe||paths.join(', ')}`);
  }
  const author=`${name?.trim()||'DarkFab Agent'} (Tester)`;
  const result=await command('git',['commit','-m',`test: DF-${id} extend unit coverage`],cwd,120000,undefined,undefined,undefined,{
    ...process.env,GIT_AUTHOR_NAME:author,GIT_COMMITTER_NAME:author,
    GIT_AUTHOR_EMAIL:'agent@darkfab.local',GIT_COMMITTER_EMAIL:'agent@darkfab.local'
  });
  if(result.code) throw Error(result.stderr||result.stdout);
  const sha=await git(['rev-parse','HEAD'],cwd);
  await git(['push','origin',`${sha}:refs/heads/${branch}`],cwd);
  return `Tests pushed by ${author} at ${sha}: ${paths.join(', ')}`;
}
