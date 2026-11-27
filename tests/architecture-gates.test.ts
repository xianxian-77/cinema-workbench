import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, rm, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

const architecture = import(pathToFileURL(path.resolve('scripts/check-architecture.mjs')).href);
type Issue = {file: string; rule: string; message: string};

test('architecture AST detects aliased, namespace, type, dynamic, require and barrel boundary violations', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'studio-architecture-'));
  t.after(() => rm(directory, {recursive: true, force: true}));
  const files: Record<string, string> = {
    'src/main/core/store.ts': 'export class Store {get(){} put(){} query(){}}',
    'src/main/core/index.ts': 'export interface CoreOptions {secrets: string; dataDir: string}',
    'src/main/production/contracts.ts': 'export interface ProductionRuntime {a(): void; b(): void; c(): void}',
    'src/main/core/alias.ts': "import type {ProductionRuntime as Hidden} from '../production/./contracts'; export type Use = Hidden;",
    'src/main/core/type.ts': "export type Use = import('../production/contracts').ProductionRuntime;",
    'src/main/core/dynamic.ts': "export const load = () => import('../production/contracts');",
    'src/main/core/require.ts': "export const load = () => require('../production/contracts');",
    'src/main/core/reexport.ts': "export type {ProductionRuntime as Hidden} from '../production/contracts';",
    'src/main/core/reexport-star.ts': "export * from '../production/contracts';",
    'src/main/core/import-equals.ts': "import Runtime = require('../production/contracts'); export type Use = Runtime.ProductionRuntime;",
    'src/main/core/barrel.ts': "import type {Hidden} from '../barrel'; export type Use = Hidden;",
    'src/main/barrel.ts': "export type {ProductionRuntime as Hidden} from './production/contracts';",
    'src/main/production/aliased.ts': "import type {Hidden} from '../barrel'; export const work = (port: Hidden) => port.a();",
    'src/main/production/namespace.ts': "import type * as Runtime from './contracts'; export const work = (port: Runtime.ProductionRuntime) => port.a();",
    'src/main/production/type.ts': "export type Port = import('./contracts').ProductionRuntime;",
    'src/main/production/narrow.ts': "import type {ProductionRuntime} from './contracts'; export function work(port: Pick<ProductionRuntime, 'a'>) {port.a();}",
    'src/main/production/fake-pick.ts': "import type {ProductionRuntime} from './contracts'; type Pick<T, _Keys> = T; export type Port = Pick<ProductionRuntime, 'a'>;",
    'src/main/production/all-pick.ts': "import type {ProductionRuntime} from './contracts'; export type Port = Pick<ProductionRuntime, 'a'|'b'|'c'>;",
    'src/main/production/options.ts': "import type {CoreOptions as Options} from '../core'; export type Port = Options;",
    'src/main/production/storage.ts': "export const load = () => import('../core/store');",
    'src/main/production/storage-require.ts': "export const load = () => require('../core/store');",
    'src/main/production/provider.ts': "export function legacy(): import('./contracts').ProductionRuntime {throw Error('fixture');}",
    'src/main/production/inferred.ts': "import {legacy} from './provider'; const port = legacy(); export const work = () => port.a();",
    'src/main/production/indirect.ts': "import {legacy} from './provider'; type Indirect = ReturnType<typeof legacy>; export const work = (port: Indirect) => port.a();",
    'src/main/production/owner.ts': 'export function owned() {}',
    'src/main/production/entry.ts': "import {owned} from './owner'; export const alias = owned;",
  };
  for (const [file, text] of Object.entries(files)) {const target = path.join(directory, file); await mkdir(path.dirname(target), {recursive: true}); await writeFile(target, text);}
  const {inspectArchitecture} = await architecture;
  const policy = {legacyCapabilities: {}, owners: {'src/main/production/entry.ts': {dependencies: ['src/main/production/owner.ts'], requiredCalls: ['src/main/production/owner.ts#owned']}}, complexity: {'src/main/production/entry.ts': {statements: 0, branches: 0}}};
  const result = await inspectArchitecture(directory, policy);
  const has = (file: string, rule: string) => result.issues.some((issue: Issue) => issue.file === `src/main/${file}.ts` && issue.rule === rule);
  for (const name of ['alias', 'type', 'dynamic', 'require', 'reexport', 'reexport-star', 'import-equals', 'barrel']) assert.ok(has(`core/${name}`, 'core-to-production'), name);
  for (const name of ['aliased', 'namespace', 'type', 'fake-pick', 'all-pick', 'options', 'storage', 'storage-require', 'inferred', 'indirect']) assert.ok(has(`production/${name}`, 'wide-capability'), name);
  assert.equal(has('production/narrow', 'wide-capability'), false, 'a genuine explicit Pick port can be used without a broad-runtime exception');
  assert.ok(has('production/entry', 'missing-owner-call'), 'importing an owner without calling it is not delegation');
  assert.ok(has('production/entry', 'composition-growth'));
  assert.equal(has('production/entry', 'owner-dependency'), false);
  await writeFile(path.join(directory, 'src/main/production/entry.ts'), "import {owned} from './owner'; export const work = () => owned();");
  delete (policy.complexity as Record<string, unknown>)['src/main/production/entry.ts'];
  const delegated = await inspectArchitecture(directory, policy);
  assert.ok(!delegated.issues.some((issue: Issue) => issue.file.endsWith('/entry.ts')), 'a real call through the permitted module satisfies ownership');
  policy.owners['src/main/production/entry.ts'].dependencies = [];
  const denied = await inspectArchitecture(directory, policy);
  assert.ok(denied.issues.some((issue: Issue) => issue.file.endsWith('/entry.ts') && issue.rule === 'owner-dependency'));
  const stale = await inspectArchitecture(directory, {
    legacyCapabilities: {'src/main/production/missing.ts': ['Store'], 'src/main/production/owner.ts': ['Store']},
    owners: {'src/main/production/missing.ts': {dependencies: []}}, complexity: {},
  });
  assert.equal(stale.issues.filter((issue: Issue) => issue.rule === 'stale-exception').length, 2);
  assert.ok(stale.issues.some((issue: Issue) => issue.rule === 'missing-owner' && issue.file.endsWith('/missing.ts')));
});
