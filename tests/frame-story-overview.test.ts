import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {validateFrameSchema} from '../src/main/production/frame/content-validation';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../resources/frame/content/script-breakdown');
test('synopsis remains optional for old breakdowns and length guidance cannot reject otherwise usable results',()=>{
  const schema=JSON.parse(readFileSync(path.join(root,'assets/output.schema.json'),'utf8'));
  const legacy=JSON.parse(readFileSync(path.join(root,'examples/output.json'),'utf8'));
  validateFrameSchema(legacy,schema);
  for(const synopsis of ['两虫争糕。','场景与事件。'.repeat(45)]) {
    validateFrameSchema({...legacy,synopsis},schema);
  }
  assert.throws(()=>validateFrameSchema({...legacy,synopsis:{invented:'object'}},schema));
});
