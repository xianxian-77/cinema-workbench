import ts from 'typescript';
import {readdir, readFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const normalize = filename => filename.split(path.sep).join('/');
const forbiddenTypes = new Map([
  ['src/main/production/contracts.ts#ProductionRuntime', 'ProductionRuntime'],
  ['src/main/core/index.ts#CoreOptions', 'CoreOptions'],
  ['src/main/core/store.ts#Store', 'Store'],
]);

async function sourceFiles(directory) {
  const entries = await readdir(directory, {withFileTypes: true});
  const results = await Promise.all(entries.map(entry => entry.isDirectory() ? sourceFiles(path.join(directory, entry.name)) : /\.[cm]?[jt]sx?$/.test(entry.name) ? [path.join(directory, entry.name)] : []));
  return results.flat().sort();
}

function moduleSpecifiers(source) {
  const modules = [];
  const visit = node => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteralLike(node.moduleSpecifier)) modules.push(node.moduleSpecifier);
    if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteralLike(node.argument.literal)) modules.push(node.argument.literal);
    if (ts.isExternalModuleReference(node) && node.expression && ts.isStringLiteralLike(node.expression)) modules.push(node.expression);
    if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || ts.isIdentifier(node.expression) && node.expression.text === 'require') && node.arguments.length === 1 && ts.isStringLiteralLike(node.arguments[0])) modules.push(node.arguments[0]);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return modules;
}

function literalPick(node, checker) {
  const reference = ts.isQualifiedName(node.parent) ? node.parent.parent : node.parent;
  if (!ts.isTypeReferenceNode(reference)) return false;
  const parent = reference.parent;
  if (!ts.isTypeReferenceNode(parent) || parent.typeName.getText() !== 'Pick' || parent.typeArguments?.[0] !== reference) return false;
  const definition = checker.getSymbolAtLocation(parent.typeName)?.declarations?.[0];
  if (!definition || path.resolve(definition.getSourceFile().fileName) !== path.join(path.dirname(ts.getDefaultLibFilePath({})), 'lib.es5.d.ts')) return false;
  const keys = parent.typeArguments[1];
  const literal = type => ts.isLiteralTypeNode(type) && ts.isStringLiteralLike(type.literal);
  return keys && (literal(keys) || ts.isUnionTypeNode(keys) && keys.types.every(literal)) && checker.getPropertiesOfType(checker.getTypeFromTypeNode(parent)).length < checker.getPropertiesOfType(checker.getTypeFromTypeNode(reference)).length;
}

export async function inspectArchitecture(directory, policy = {legacyCapabilities: {}, owners: {}, complexity: {}}) {
  const filenames = await sourceFiles(path.join(directory, 'src'));
  const config = ts.readConfigFile(path.join(directory, 'tsconfig.json'), ts.sys.readFile);
  const compilerOptions = config.error ? {target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, allowJs: true, skipLibCheck: true} : ts.parseJsonConfigFileContent(config.config, ts.sys, directory).options;
  const program = ts.createProgram(filenames, compilerOptions);
  const checker = program.getTypeChecker();
  const typeCapabilities = new Map();
  const sourcePaths = new Set(filenames.map(filename => path.relative(directory, filename)));
  const sources = program.getSourceFiles().filter(source => sourcePaths.has(path.relative(directory, source.fileName)));
  const graph = new Map(), capabilities = new Map(), metrics = {};
  const issues = [];
  const relative = filename => normalize(path.relative(directory, filename));
  const report = (source, node, rule, message) => issues.push({file: relative(source.fileName), line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1, rule, message});
  for (const source of sources) {
    const file = relative(source.fileName), edges = [];
    for (const specifier of moduleSpecifiers(source)) {
      const resolved = ts.resolveModuleName(specifier.text, source.fileName, compilerOptions, ts.sys).resolvedModule;
      if (resolved && !resolved.isExternalLibraryImport) edges.push({file: relative(resolved.resolvedFileName), node: specifier});
      else if (specifier.text.startsWith('.') && file.startsWith('src/main/')) report(source, specifier, 'unresolved-dependency', `Cannot resolve ${specifier.text}`);
    }
    graph.set(file, edges);
    const uses = new Map();
    let statements = 0, branches = 0;
    const calls = new Set();
    const visit = node => {
      if (ts.isStatement(node) && !ts.isBlock(node)) statements++;
      if (ts.isIfStatement(node) || ts.isConditionalExpression(node) || ts.isCaseClause(node) || ts.isForStatement(node) || ts.isForOfStatement(node) || ts.isWhileStatement(node) || ts.isCatchClause(node)) branches++;
      if (ts.isIdentifier(node)) {
        let symbol = checker.getSymbolAtLocation(node);
        const seen = new Set();
        while (symbol && symbol.flags & ts.SymbolFlags.Alias && !seen.has(symbol)) {seen.add(symbol); symbol = checker.getAliasedSymbol(symbol);}
        for (const declaration of symbol?.declarations || []) {
          const key = `${relative(declaration.getSourceFile().fileName)}#${symbol.name}`;
          const capability = forbiddenTypes.get(key);
          const importBinding = ts.isImportSpecifier(node.parent) || ts.isImportClause(node.parent);
          if (capability && declaration.getSourceFile() !== source && !importBinding && !literalPick(node, checker)) uses.set(capability, node);
        }
        const binding = (ts.isVariableDeclaration(node.parent) || ts.isParameter(node.parent) || ts.isBindingElement(node.parent)) && node.parent.name === node;
        if (binding || ts.isPropertyAccessExpression(node.parent) && node.parent.name === node) {
          const type = checker.getTypeAtLocation(node);
          if (!typeCapabilities.has(type)) {
            const capability = type.symbol?.declarations?.map(declaration => forbiddenTypes.get(`${relative(declaration.getSourceFile().fileName)}#${type.symbol.name}`)).find(Boolean);
            typeCapabilities.set(type, capability);
          }
          const capability = typeCapabilities.get(type);
          if (capability && !type.symbol.declarations.some(declaration => declaration.getSourceFile() === source)) uses.set(capability, node);
        }
      }
      if (ts.isCallExpression(node)) {
        const declaration = checker.getResolvedSignature(node)?.declaration;
        if (declaration?.name) calls.add(`${relative(declaration.getSourceFile().fileName)}#${declaration.name.getText()}`);
      }
      if (ts.isNewExpression(node)) {
        let symbol = checker.getSymbolAtLocation(node.expression);
        if (symbol?.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
        for (const declaration of symbol?.declarations || []) if (declaration.name) calls.add(`${relative(declaration.getSourceFile().fileName)}#${declaration.name.getText()}`);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    // Dynamic import/require of a wide boundary does not need a type annotation to expose it.
    for (const edge of edges) {
      if (edge.file === 'src/main/core/store.ts' && !ts.isImportDeclaration(edge.node.parent) && !uses.has('Store')) uses.set('Store', edge.node);
    }
    if (file.startsWith('src/main/')) {
      capabilities.set(file, [...uses.keys()].sort());
      for (const [capability, node] of uses) if (!(policy.legacyCapabilities[file] || []).includes(capability)) report(source, node, 'wide-capability', `Use an explicit domain port instead of ${capability}`);
    }
    metrics[file] = {statements, branches};
    const budget = policy.complexity?.[file];
    if (budget && (statements > budget.statements || branches > budget.branches)) report(source, source, 'composition-growth', `AST statement/branch budget exceeded: ${statements}/${branches}, budget ${budget.statements}/${budget.branches}; put behavior in its domain owner`);
    const owner = policy.owners?.[file];
    if (owner) {
      for (const edge of edges) if (!owner.dependencies.includes(edge.file)) report(source, edge.node, 'owner-dependency', `Owner cannot depend on ${edge.file}`);
      for (const required of owner.requiredDependencies || []) if (!edges.some(edge => edge.file === required)) report(source, source, 'missing-owner', `Expected delegation to ${required}`);
      for (const required of owner.requiredCalls || []) if (!calls.has(required)) report(source, source, 'missing-owner-call', `Expected a real call to ${required}`);
    }
  }
  for (const file of Object.keys(policy.owners || {})) if (!graph.has(file)) issues.push({file, line: 1, rule: 'missing-owner', message: 'Governed owner file is missing'});
  // Follow reexports and intermediate adapters too; a core -> barrel -> production path is still reversed.
  const productionPath = (file, visited = new Set()) => {
    if (file.startsWith('src/main/production/')) return [file];
    if (visited.has(file)) return;
    visited.add(file);
    for (const edge of graph.get(file) || []) {const tail = productionPath(edge.file, visited); if (tail) return [file, ...tail];}
  };
  for (const source of sources.filter(source => relative(source.fileName).startsWith('src/main/core/'))) {
    for (const edge of graph.get(relative(source.fileName)) || []) {
      const route = productionPath(edge.file);
      if (route) report(source, edge.node, 'core-to-production', `Core cannot depend on production: ${route.join(' -> ')}`);
    }
  }
  for (const [file, allowed] of Object.entries(policy.legacyCapabilities || {})) {
    if (!capabilities.has(file)) {issues.push({file, line: 1, rule: 'stale-exception', message: 'Remove exception for missing file'}); continue;}
    for (const capability of allowed) if (!capabilities.get(file).includes(capability)) issues.push({file, line: 1, rule: 'stale-exception', message: `Remove unused ${capability} exception`});
  }
  return {issues, capabilities: Object.fromEntries([...capabilities].filter(([, uses]) => uses.length)), metrics, dependencies: Object.fromEntries([...graph].map(([file, edges]) => [file, [...new Set(edges.map(edge => edge.file))].sort()]))};
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const policy = JSON.parse(await readFile(path.join(root, 'scripts/architecture-policy.json'), 'utf8'));
  const result = await inspectArchitecture(root, policy);
  for (const issue of result.issues) console.error(`${issue.file}:${issue.line} [${issue.rule}] ${issue.message}`);
  if (result.issues.length) process.exitCode = 1;
  else console.log(`Architecture: ${Object.keys(result.metrics).length} source files; dependency and capability boundaries passed.`);
}
