import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

const root = path.resolve('.');
const generator = import(pathToFileURL(path.join(root, 'scripts/production-command-schema.mjs')).href);

test('production schema generation is deterministic', async () => {
  const {generateProductionCommandSchema} = await generator;
  const source = path.join(root, 'src/shared/production-command-types.ts');
  const first = JSON.stringify(generateProductionCommandSchema(source), null, 2) + '\n';
  assert.equal(JSON.stringify(generateProductionCommandSchema(source), null, 2) + '\n', first);
});

test('schema generation rejects opaque boundaries, undeclared extensions and unsupported type constructs', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'studio-schema-generation-'));
  t.after(() => rm(directory, {recursive: true, force: true}));
  const source = path.join(directory, 'commands.ts');
  const {generateProductionCommandSchema} = await generator;
  for (const [type, error] of [
    ['unknown', /Opaque command boundary/],
    ['Record<string, unknown>', /Opaque command boundary/],
    ['{nested: any}', /Unsupported any/],
    ['{nested: unknown}', /Undeclared opaque/],
    ['{nested: [string, number?]}', /Unsupported tuple/],
    ['{nested: () => string}', /Unsupported callable/],
    ['{nested: Record<number, string>}', /Unsupported numeric map/],
  ] as const) {
    await writeFile(source, `export interface ProductionCommands {'fixture': {payload: ${type}; result: string}}`);
    assert.throws(() => generateProductionCommandSchema(source), error, type);
  }
  await writeFile(source, `import type {FrameVideoSegment} from ${JSON.stringify(path.join(root, 'src/shared/frame-types'))}; type JsonExtension = NonNullable<FrameVideoSegment['textReview']>; export interface ProductionCommands {'fixture': {payload: {}; result: {segment: FrameVideoSegment; undeclared: JsonExtension}}}`);
  assert.throws(() => generateProductionCommandSchema(source), /Undeclared opaque.*undeclared/, 'Reusing an allowed JSON extension type cannot make another path opaque');
  await writeFile(source, `export interface ProductionCommands {'fixture': {payload: {}; result: {textReview: Record<string, unknown>}}}`);
  assert.throws(() => generateProductionCommandSchema(source), /Undeclared opaque.*textReview/, 'Matching a permitted field name does not grant another declaration opaque transport');
});
