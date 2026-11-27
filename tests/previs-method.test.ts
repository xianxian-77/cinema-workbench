import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {readSkillRules} from '../src/main/core/skill-rules';
import {readPrevisMethod} from '../src/main/production/previs-method';

test('white-model tasks retain their frozen method when the direct image route changes its writing guide',async t=>{
  const root=await mkdtemp(path.join(tmpdir(),'previs-method-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const refs=path.join(root,'references');
  await mkdir(refs);
  await writeFile(path.join(root,'SKILL.md'),'# 白模\n');
  await writeFile(path.join(refs,'prompt-handoff.md'),'# 回流\n');
  const shared=path.join(refs,'shared-video-writing.md'), dedicated=path.join(refs,'previs-video-writing.md');
  await writeFile(shared,'# 冻结时的成文要求\n');
  const original=await readSkillRules(root);
  await writeFile(shared,'# 主线图片路线新要求\n');
  await assert.rejects(readPrevisMethod(root),/白模提示词回流方法缺失/);
  await writeFile(dedicated,'# 冻结时的成文要求\n');
  assert.equal(await readPrevisMethod(root),original);
  await writeFile(dedicated,'# 白模方法实质修改\n');
  assert.notEqual(await readPrevisMethod(root),original);
});
