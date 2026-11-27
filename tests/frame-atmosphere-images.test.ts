import test from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {prepareAtmospherePlanningImages} from '../src/main/production/frame/atmosphere-images';

test('氛围图预处理缓存缩略图，小图保持原图，取消不留下临时文件', async t => {
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'atmosphere-images-'));
  t.after(()=>fs.rm(directory,{recursive:true,force:true}));
  const source=path.join(directory,'large.png');
  const small=path.join(directory,'small.webp');
  const cache=path.join(directory,'cache');
  await sharp({create:{width:1600,height:1200,channels:3,background:'#528c73'}}).png().toFile(source);
  await sharp({create:{width:1,height:1,channels:3,background:'#528c73'}}).webp().toFile(small);

  const first=await prepareAtmospherePlanningImages([source,small],cache);
  assert.match(first[0].path,/atmosphere-planning-v1-[a-f0-9]{64}\.webp$/);
  assert.equal(first[1].path,small);
  assert.ok((await sharp(first[0].path).metadata()).width!<=720);
  assert.deepEqual(await prepareAtmospherePlanningImages([source,small],cache),first);
  assert.deepEqual(await fs.readdir(cache),[path.basename(first[0].path)]);

  const controller=new AbortController();
  controller.abort();
  await assert.rejects(prepareAtmospherePlanningImages([source],cache,controller.signal),{name:'AbortError'});
  assert.deepEqual(await fs.readdir(cache),[path.basename(first[0].path)]);
});
