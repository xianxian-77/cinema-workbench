import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {writeFile} from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import {recoverVideoReferences} from '../src/main/production/frame/video-reference-frame';
import {framePreparationFixture} from './helpers/frame-preparation';

test('旧取帧按实际文件哈希恢复，忽略孤儿及坏图，并在跨方案与并发打开时去重', async t => {
  const {runtime, root} = await framePreparationFixture(t);
  const project = runtime.getProject('p');
  const [program] = project.frame!.programs;
  async function png(color: string) {
    const bytes = await sharp({create:{width:17,height:9,channels:3,background:color}}).png().toBuffer();
    const imageHash = createHash('sha256').update(bytes).digest('hex');
    const filename = path.join(root, imageHash + '.png');
    await writeFile(filename, bytes);
    return {seconds:1.2, mediaHash:'fixture-video', imageHash, path:filename};
  }
  const [a, b, orphan] = await Promise.all(['red','blue','green'].map(png));
  // The selected plan has no captures. A duplicate occurrence includes an unavailable file path.
  const previous = structuredClone(program);
  previous.id = 'previous';
  previous.segments[0].continuityFrames = {missing:{...a,path:path.join(root,'deleted.png')},a};
  previous.segments[1].continuityFrames = {b,wrong:{...orphan,path:b.path}};
  const duplicate = {...structuredClone(previous),id:'duplicate'};
  project.frame!.programs.push(previous,duplicate);
  runtime.saveProject(project);
  const result = await Promise.all([1,2].map(() => recoverVideoReferences(runtime,{projectId:'p'})));
  assert.equal(result.reduce((sum, item) => sum + item.added, 0),2);
  const saved = runtime.getProject('p');
  assert.deepEqual(saved.frame, project.frame);
  const assets = saved.assets.filter(asset=>asset.sourceKey?.startsWith('video-frame:'));
  assert.deepEqual(assets.map(asset=>asset.sourceKey),[a,b].map(frame=>'video-frame:'+frame.imageHash));
  assert.deepEqual(assets.map(asset=>asset.atmospherePanel!.rect),[a,b].map(()=>({left:0,top:0,width:17,height:9})));
  assert.deepEqual(await recoverVideoReferences(runtime,{projectId:'p'}),{added:0});
  assert.deepEqual(runtime.getProject('p').assets,saved.assets);
});

test('恢复旧取帧时并发修改的正文和接续选择优先', async t => {
  const {runtime,root} = await framePreparationFixture(t);
  const project = runtime.getProject('p'), [program] = project.frame!.programs;
  const output = path.join(root,'prior.png');
  const png = await sharp({create:{width:8,height:8,channels:3,background:'black'}}).png().toBuffer();
  await writeFile(output,png);
  program.segments[0].continuityFrames = {task:{path:output,seconds:1,imageHash:createHash('sha256').update(png).digest('hex'),mediaHash:'video'}};
  runtime.saveProject(project);
  const host = {...runtime,resolveAsset:async (id:string,filename:string) => {
    const current = runtime.getProject(id);
    current.script = '用户刚保存的正文。';
    delete current.frame!.programs[0].segments[0].continuityFrames;
    runtime.saveProject(current);
    return runtime.resolveAsset(id,filename);
  }};
  assert.deepEqual(await recoverVideoReferences(host,{projectId:'p'}),{added:0});
  assert.equal(runtime.getProject('p').script,'用户刚保存的正文。');
  assert.deepEqual(runtime.getProject('p').assets, project.assets);
});
