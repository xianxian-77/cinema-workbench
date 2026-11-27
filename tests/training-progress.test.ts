import {test} from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {generateFilmInBatches, scanTrainingSamples} from '../src/main/core/training-progress';
import {sha256} from '../src/main/core/files';

test('分批训练中断后核对真实草稿，只处理缺失样本；规则归纳单独续跑', async t => {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'training-progress-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const root=path.join(dir,'skill');await fs.mkdir(path.join(root,'references'),{recursive:true});
  const images=await Promise.all(Array.from({length:8},async(_,i)=>{const file=path.join(dir,`${i}.jpg`);await fs.writeFile(file,`image-${i}`);return file;}));
  const rows:object[]=[];
  async function save(inputs:string[]) {
    for(const image of inputs){const id=path.basename(image);await fs.copyFile(image,path.join(root,id));await fs.writeFile(path.join(root,`${id}.md`),'具体图像观察，保存待独立核验。'.repeat(3));rows.push({id,image:id,...Object.fromEntries(['annotated_image','card','composition_card','atmosphere_card','performance_card'].map(k=>[k,`${id}.md`]))});}
    await fs.writeFile(path.join(root,'references/library.json'),JSON.stringify({frames:rows}));
  }
  let calls=0;const signal=new AbortController().signal;
  const options={root,directory:dir,prompt:'训练规则',images,signal,log:()=>{},progress:()=>{}};
  await assert.rejects(generateFilmInBatches({...options,run:async req=>{calls++;assert.equal(req.images?.length,6);await save(req.images!.slice(0,3));throw new Error('中断');}}),/中断/);
  assert.equal((await scanTrainingSamples(root,images)).saved,3);
  const seen:string[][]=[];
  await generateFilmInBatches({...options,run:async req=>{seen.push(req.images||[]);if(req.images)await save(req.images);return{text:'完成',usageTokens:1};}});
  assert.deepEqual(seen,[images.slice(3),[]]);
  assert.equal((await scanTrainingSamples(root,images)).saved,8);
  await fs.unlink(path.join(root,'0.jpg.md'));
  assert.deepEqual((await scanTrainingSamples(root,images)).remaining,[images[0]]);
});

test('排除帧按原图 hash 和原因记录，不能凭旧 ID 跳过新来源', async t => {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'training-excluded-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const root=path.join(dir,'skill');await fs.mkdir(path.join(root,'references'),{recursive:true});
  const image=path.join(dir,'S001-F0001.jpg');await fs.writeFile(image,'真实片头');
  const ledger=path.join(root,'references/排除与纠错.json');
  await fs.writeFile(ledger,JSON.stringify({excluded:[{id:'S001-F0001',reason:'片头'}]}));
  assert.equal((await scanTrainingSamples(root,[image])).remaining.length,1);
  let calls=0;
  await generateFilmInBatches({root,directory:dir,prompt:'观察',images:[image],signal:new AbortController().signal,log(){},progress(){},run:async req=>{
    calls++;
    if(req.images)await fs.writeFile(ledger,JSON.stringify({excluded:[{id:'S001-F0001',sha256:sha256(await fs.readFile(image)),reason:'片头图形，与研究场景无关'}]}));
    return {text:'已记录',usageTokens:1};
  }});
  assert.equal(calls,2);
  const progress=await scanTrainingSamples(root,[image]);assert.equal(progress.saved,0);assert.equal(progress.excluded,1);assert.equal(progress.remaining.length,0);
  await fs.writeFile(image,'另一轮的有效画面');
  assert.equal((await scanTrainingSamples(root,[image])).remaining.length,1);
});
