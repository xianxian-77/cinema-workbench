import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,truncate,writeFile} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {previsCameraSamples,preparePrevisHandoff,previsSceneForEvidence} from '../src/main/production/previs-camera-samples';
import type {PrevisScene,PrevisTransformKey} from '../src/shared/previs-render-types';

test('model evidence describes baked tracks at the submitted frames while retaining the original animation',()=>{
  const keys:PrevisTransformKey[]=Array.from({length:240},(_,i)=>({frame:i+1,position:[i/100,0,0],rotation:[0,0,0],scale:[1,1,1]}));
  const scene:PrevisScene={version:'1.0',fps:24,frameCount:240,width:1280,height:720,unitScale:1,notes:[],objects:[
    {id:'link',name:'link',role:'prop',color:[1,1,1],parentId:null,primitive:'cylinder',dimensions:[1,1,1],keys,
     colorKeys:keys.filter(k=>k.frame%2===1).map(k=>({frame:k.frame,color:[1,1,1]}))},
  ],shots:[]};
  const view=previsSceneForEvidence(scene,[100,110]).objects[0];
  assert.deepEqual(view.keys.map(k=>k.frame),[1,100,110,240]);
  assert.deepEqual(view.colorKeys?.map(k=>k.frame),[1,99,101,109,111,239]);
  assert.equal(scene.objects[0].keys.length,240);
  assert.equal(scene.objects[0].colorKeys?.length,120);
});

test('white-model pictures map to their actual camera cuts independently of source reference count and upload order',()=>{
  const shots=[{id:'gap',startFrame:1,endFrame:48},{id:'side',startFrame:49,endFrame:96}];
  const paths=['frames/000049.png','frames/000048.png','legacy/frame.png','frames/000097.png'];
  assert.deepEqual(previsCameraSamples(shots,paths,2),[
    {image:3,frame:49,shot:'side'},{image:4,frame:48,shot:'gap'},{image:5},{image:6},
  ]);
});

test('action samples keep their actual shot and every authored label when frames coincide',()=>{
  const shots=[{id:'move',startFrame:1,endFrame:31,qaFrames:{start:4,contact:17,end:23}},
    {id:'cut',startFrame:32,endFrame:32,qaFrames:{start:32,contact:32,end:32}},
    {id:'hold',startFrame:33,endFrame:55,qaFrames:null}];
  const frames=[32,4,17,23,1,33,55];
  const files=frames.map(frame=>`frames/${String(frame).padStart(6,'0')}.png`);
  assert.deepEqual(previsCameraSamples(shots,files,2),[
    {image:3,frame:32,shot:'cut',labels:['start','contact','end']},
    {image:4,frame:4,shot:'move',labels:['start']},{image:5,frame:17,shot:'move',labels:['contact']},
    {image:6,frame:23,shot:'move',labels:['end']},{image:7,frame:1,shot:'move'},
    {image:8,frame:33,shot:'hold'},{image:9,frame:55,shot:'hold'},
  ]);
});

test('size-limited handoff keeps formal numbering, every cut, and decisive frames in upload order',async t=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),'previs-sample-budget-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const shots=[{id:'move',startFrame:1,endFrame:12,qaFrames:{start:1,contact:6,end:12}},
    {id:'hold',startFrame:13,endFrame:24,qaFrames:null}];
  const formal=path.join(directory,'formal.jpg');
  const previews=['000013.png','000001.png','000006.png','000012.png'].map(name=>path.join(directory,name));
  const [cut,start,contact,end]=previews;
  for(const file of [formal,...previews])await writeFile(file,'X');
  assert.deepEqual(await preparePrevisHandoff(shots,previews,[formal]),{
    images:[formal,...previews],samples:previsCameraSamples(shots,previews,1),
  });
  const mib=1024*1024;
  for(const [file,bytes] of [[formal,35*mib],[cut,4*mib],[start,3*mib],[contact,5*mib],[end,4*mib]] as const)
    await truncate(file,bytes);
  // 35 + 4 + 5 + 3 = 47 MiB; adding the final phase would exceed the strict 48 MiB cap.
  const limited=await preparePrevisHandoff(shots,previews,[formal]);
  assert.deepEqual(limited.images,[formal,cut,start,contact]);
  assert.deepEqual(limited.samples,[{image:2,frame:13,shot:'hold'},
    {image:3,frame:1,shot:'move',labels:['start']},{image:4,frame:6,shot:'move',labels:['contact']}]);
  // At the exact cap, even the smallest evidence for both cuts cannot fit.
  await truncate(formal,41*mib);
  await assert.rejects(preparePrevisHandoff(shots,previews,[formal]),/各镜.*48 MiB/);
});

test('set-only pictures attach strictly beside a verified same-shot contact without consuming formal aliases',async t=>{
  const dir=await mkdtemp(path.join(os.tmpdir(),'previs-set-only-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const [ref,action,plate]=['hero.jpg','000007.png','set-only.png'].map(file=>path.join(dir,file));
  await Promise.all([ref,action,plate].map(file=>writeFile(file,'X')));
  const shots=[{id:'window',startFrame:1,endFrame:15,qaFrames:{start:2,contact:7,end:14}}];
  const frame={shot:'window',frame:7,filePath:plate,hash:createHash('sha256').update('X').digest('hex')};
  const result=await preparePrevisHandoff(shots,[action],[ref],[{...frame,shot:'missing'},frame,frame]);
  assert.deepEqual(result,{images:[ref,action,plate],samples:[{image:2,frame:7,shot:'window',labels:['contact']}],
    setOnlySamples:[{image:3,shot:'window',frame:7,pairedImage:2}]});
  await writeFile(plate,'Y');
  await assert.rejects(preparePrevisHandoff(shots,[action],[ref],[frame]),/空景参考已变化/);
  await truncate(ref,48*1024*1024-2);
  assert.deepEqual((await preparePrevisHandoff(shots,[action],[ref],[frame])).images,[ref,action]);
});
