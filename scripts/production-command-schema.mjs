import ts from 'typescript';
import {readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = path.join(root, 'src/shared/production-command-types.ts');
const target = path.join(root, 'src/shared/production-command-schema.json');
export function generateProductionCommandSchema(source) {
const program = ts.createProgram([source], {strict: true, target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, skipLibCheck: true});
const checker = program.getTypeChecker();
const diagnostics = ts.getPreEmitDiagnostics(program).filter(entry => entry.category === ts.DiagnosticCategory.Error);
if (diagnostics.length) throw new Error(ts.formatDiagnosticsWithColorAndContext(diagnostics, {getCurrentDirectory: () => root, getCanonicalFileName: name => name, getNewLine: () => '\n'}));
const file = program.getSourceFile(source);
const declaration = file.statements.find(node => ts.isInterfaceDeclaration(node) && node.name.text === 'ProductionCommands');
if (!declaration) throw new Error('ProductionCommands declaration not found');
const definitions = {};
const references = new Map();
const opaque = new Set();
const opaqueDeclarations = new Map([
  ['src/shared/frame-types.ts#FrameVideoSegment.textReview', '.*'],
  ['src/shared/frame-types.ts#FrameVideoSegment.executionPlan', '.*'],
  ['src/shared/frame-types.ts#FrameSourceEvidenceReview.invalid.item', ''],
  ['src/shared/production-command-types.ts#AutoEditResult.plan.operations', '[].*'],
  ['src/shared/openfilm-types.ts#OpenFilmProjectInfo.editPlan.operations', '[].*'],
]);

function declarationPath(declaration) {
  const names = [];
  for (let node = declaration; node; node = node.parent) {
    if ((ts.isPropertySignature(node) || ts.isInterfaceDeclaration(node)) && node.name) names.unshift(node.name.getText());
  }
  return `${path.relative(root, declaration.getSourceFile().fileName).split(path.sep).join('/')}#${names.join('.')}`;
}

function validateExtensions(type, route, parents = new Set(), extension) {
  if (type.flags & ts.TypeFlags.Unknown) {
    if (!extension || extension.remaining !== '') throw new Error(`Undeclared opaque transport field at ${route}`);
    opaque.add(extension.field);
    return;
  }
  if (parents.has(type)) return;
  const next = new Set(parents); next.add(type);
  const descend = suffix => extension?.remaining.startsWith(suffix) ? {field: extension.field, remaining: extension.remaining.slice(suffix.length)} : undefined;
  if (type.isUnion()) return type.types.forEach(child => validateExtensions(child, route, next, extension));
  if (checker.isArrayType(type)) return validateExtensions(checker.getTypeArguments(type)[0], `${route}[]`, next, descend('[]'));
  if (!(type.flags & ts.TypeFlags.Object) && !type.isIntersection()) return;
  for (const property of checker.getPropertiesOfType(type)) {
    const declaration = property.valueDeclaration || property.declarations?.[0];
    if (!declaration) continue;
    const field = declarationPath(declaration);
    const remaining = opaqueDeclarations.get(field);
    const allowed = remaining !== undefined ? {field: field + remaining, remaining} : descend(`.${property.name}`);
    validateExtensions(checker.getTypeOfSymbolAtLocation(property, declaration), `${route}.${property.name}`, next, allowed);
  }
  const index = checker.getIndexTypeOfType(type, ts.IndexKind.String);
  if (index) validateExtensions(index, `${route}.*`, next, descend('.*'));
}

function schema(type, route) {
  const flags = type.flags;
  if (flags & ts.TypeFlags.Any) throw new Error(`Unsupported any transport type at ${route}`);
  if (flags & ts.TypeFlags.Unknown) {
    return {};
  }
  if (flags & ts.TypeFlags.Never) return {not: {}};
  if (flags & ts.TypeFlags.Null) return {type: 'null'};
  if (flags & ts.TypeFlags.Undefined) return {type: 'undefined'};
  if (type.isLiteral()) return {const: type.value};
  if (flags & ts.TypeFlags.BooleanLiteral) return {const: type.intrinsicName === 'true'};
  if (flags & ts.TypeFlags.StringLike) return {type: 'string'};
  if (flags & ts.TypeFlags.NumberLike) return {type: 'number'};
  if (flags & ts.TypeFlags.Boolean) return {type: 'boolean'};
  if (type.isUnion()) return {anyOf: type.types.map(child => schema(child, route))};
  if (checker.isArrayType(type)) return {type: 'array', items: schema(checker.getTypeArguments(type)[0], `${route}[]`)};
  if (checker.isTupleType(type)) throw new Error(`Unsupported tuple transport type at ${route}`);
  if (!(flags & ts.TypeFlags.Object) && !type.isIntersection()) throw new Error(`Unsupported transport type: ${checker.typeToString(type)}`);
  if (checker.getSignaturesOfType(type, ts.SignatureKind.Call).length || checker.getSignaturesOfType(type, ts.SignatureKind.Construct).length) throw new Error(`Unsupported callable transport type at ${route}`);
  const previous = references.get(type);
  if (previous) return {$ref: previous};
  const reference = `t${references.size + 1}`;
  references.set(type, reference);
  const properties = {};
  const required = [];
  for (const property of checker.getPropertiesOfType(type)) {
    const declaration = property.valueDeclaration || property.declarations?.[0] || file;
    properties[property.name] = schema(checker.getTypeOfSymbolAtLocation(property, declaration), `${route}.${property.name}`);
    if (!(property.flags & ts.SymbolFlags.Optional)) required.push(property.name);
  }
  const index = checker.getIndexTypeOfType(type, ts.IndexKind.String);
  if (!index && checker.getIndexTypeOfType(type, ts.IndexKind.Number)) throw new Error(`Unsupported numeric map transport type at ${route}`);
  definitions[reference] = {type: 'object', properties, required, ...(index ? {additionalProperties: schema(index, `${route}.*`)} : {})};
  return {$ref: reference};
}

const commands = {};
for (const command of checker.getPropertiesOfType(checker.getTypeAtLocation(declaration))) {
  const type = checker.getTypeOfSymbolAtLocation(command, command.valueDeclaration);
  commands[command.name] = Object.fromEntries(['payload', 'result'].map(field => {
    const property = checker.getPropertyOfType(type, field);
    const fieldType = checker.getTypeOfSymbolAtLocation(property, command.valueDeclaration);
    const index = checker.getIndexTypeOfType(fieldType, ts.IndexKind.String);
    if (fieldType.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown) || index && index.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) throw new Error(`Opaque command boundary at ${command.name}.${field}`);
    validateExtensions(fieldType, `${command.name}.${field}`);
    return [field, schema(fieldType, `${command.name}.${field}`)];
  }));
}
return {commands, definitions, opaqueExtensions: [...opaque].sort()};
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const contract = generateProductionCommandSchema(source);
  console.log('Opaque JSON extension fields:', contract.opaqueExtensions.join(', '));
  const result = JSON.stringify(contract, null, 2) + '\n';
  if (process.argv.includes('--check')) {
    if (await readFile(target, 'utf8') !== result) throw new Error('制作命令结构已变化，请运行 node scripts/production-command-schema.mjs 更新共享结构');
  } else await writeFile(target, result);
}
