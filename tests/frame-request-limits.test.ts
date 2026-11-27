import test from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {frameRequestLimits,FRAME_REQUEST_LIMIT_DEFAULTS} from '../src/shared/frame-request-limits';
import {assertFrameRequestImages,prepareFrameRequestImages} from '../src/main/core/frame-request-inputs';
import {createCore} from '../src/main/core';
import {createModelGateway} from '../src/main/model-gateway';
import {runFrameText} from '../src/main/core/frame-model';
import type {FrameRequestLimits} from '../src/shared/frame-request-limits';
import type {Settings} from '../src/shared/types';

const resourcesDir=path.resolve('resources');
const profile={baseUrl:'https://fixture.example/v1',model:'fixture',hasKey:true};
const limits:FrameRequestLimits={timeoutMinutes:45,maxImages:64,maxImageMiB:64};

test('request limits reject invalid supplied values instead of silently retaining defaults',()=>{
  assert.deepEqual(frameRequestLimits(),FRAME_REQUEST_LIMIT_DEFAULTS);
  assert.deepEqual(frameRequestLimits(limits),limits);
  for(const value of [null,[],{}, {...limits,maxImages:0},{...limits,maxImages:1001},{...limits,maxImageMiB:1.5},{...limits,timeoutMinutes:Infinity},{...limits,timeoutMinutes:'45'},{...limits,extra:1}])assert.throws(()=>frameRequestLimits(value),/限制|整数/);
});

test('request capacity persists through restart and omitted fields preserve the saved service policy',async t=>{
  const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'frame-limit-settings-'));
  t.after(()=>fs.rm(dataDir,{recursive:true,force:true}));
  const options={dataDir,resourcesDir,runtime:{codex:'',python:'',ffmpeg:'',ffprobe:'',ytdlp:''},emit(){},secrets:{get:async()=>undefined,set:async()=> 'session' as const},prepareSources:async()=>[]};
  let core=await createCore(options);
  try{
    const saved=await core.call('settings.save',{author:'',workspacePath:path.join(dataDir,'workspace'),provider:{...profile,frameRequestLimits:limits}}) as Settings;
    assert.deepEqual(saved.provider.frameRequestLimits,limits);
    for(const invalid of [null,{...limits,maxImages:0},{...limits,timeoutMinutes:2.2}]){
      await assert.rejects(core.call('settings.save',{...saved,provider:{...profile,frameRequestLimits:invalid as any}}),/限制|整数/);
      assert.deepEqual(core.settings().provider.frameRequestLimits,limits);
    }
  }finally{core.close();}
  core=await createCore(options);
  try{
    assert.deepEqual(core.settings().provider.frameRequestLimits,limits);
    const saved=await core.call('settings.save',{...core.settings(),provider:{baseUrl:profile.baseUrl,model:'another-fixture'}}) as Settings;
    assert.deepEqual(saved.provider.frameRequestLimits,limits);
  }finally{core.close();}
});

test('FRAME gateway preserves under-budget originals and optimizes only over-budget request copies',async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'frame-limit-request-'));
  t.after(()=>fs.rm(directory,{recursive:true,force:true}));
  const bytes=await sharp({create:{width:1100,height:420,channels:4,background:{r:20,g:40,b:60,alpha:.5}}}).png({compressionLevel:0}).toBuffer();
  const filename=path.join(directory,'original.png');await fs.writeFile(filename,bytes);
  const small=path.join(directory,'small.png');await sharp({create:{width:2,height:2,channels:3,background:'#abc'}}).png().toFile(small);
  const images=Array.from({length:49},()=>small);
  let runnerCalls=0,fetchCalls=0,currentLimits={...limits,maxImageMiB:2};
  const sentImages:string[][] = [];
  const seenTimeouts:number[]=[];
  t.mock.method(AbortSignal,'timeout',(duration:number)=>{seenTimeouts.push(duration);return new AbortController().signal;});
  t.mock.method(globalThis,'fetch',async(_url:unknown,init:RequestInit)=>{
    fetchCalls++;const body=JSON.parse(String(init.body));
    const content=body.input[0].content;assert.equal(content.length,images.length+1);
    for(let index=0;index<images.length;index++)assert.deepEqual(Buffer.from(content[index+1].image_url.split(',')[1],'base64'),await fs.readFile(images[index]));
    return Response.json({status:'completed',output:[{content:[{type:'output_text',text:'{"ok":true}'}]}]});
  });
  const gateway=createModelGateway({dataDir:directory,resourcesDir,isClosed:()=>false,
    connection:async()=>({profile:{...profile,frameRequestLimits:currentLimits},key:'fixture-only'}),
    runner:async()=>async request=>{runnerCalls++;sentImages.push([...(request.images||[])]);assert.deepEqual(request.frameRequestLimits,currentLimits);throw new Error('fixture stops after request inspection');},
  });
  await assert.rejects(gateway.runFrame(directory,'complete prompt',{}, {images}),/fixture stops/);
  assert.equal(runnerCalls,1);assert.deepEqual(sentImages[0],images);assert(seenTimeouts.every(value=>value===45*60_000));
  currentLimits={...currentLimits,maxImages:48};
  await assert.rejects(gateway.runFrame(directory,'complete prompt',{}, {images}),/49.*48.*全部素材已保留/);
  await assert.rejects(runFrameText({...profile,frameRequestLimits:currentLimits},'fixture-only',resourcesDir,'prompt',{}, {images}),/49.*48/);
  assert.equal(runnerCalls,1);
  images.splice(0,images.length,filename);currentLimits={...limits,maxImageMiB:1};
  await assert.rejects(gateway.runFrame(directory,'complete prompt',{}, {images}),/fixture stops/);
  assert.equal(runnerCalls,2);
  assert.notEqual(sentImages[1][0],filename);
  assert.ok((await fs.stat(sentImages[1][0])).size<1024*1024);
  await assert.rejects(runFrameText({...profile,frameRequestLimits:currentLimits},'fixture-only',resourcesDir,'prompt',{}, {images}),/总量过大.*1 MiB/);
  assert.equal(fetchCalls,0);
  currentLimits={...limits,maxImageMiB:2};
  await assert.rejects(gateway.runFrame(directory,'complete prompt',{}, {images}),/fixture stops/);
  assert.equal(runnerCalls,3);assert.deepEqual(await fs.readFile(filename),bytes);
});

test('image capacity validates original source bytes and respects preexisting cancellation',async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'frame-limit-bytes-'));
  t.after(()=>fs.rm(directory,{recursive:true,force:true}));
  const image=path.join(directory,'large-source.png');await fs.writeFile(image,'fixture');await fs.truncate(image,49*1024*1024);
  await assert.rejects(assertFrameRequestImages([image],FRAME_REQUEST_LIMIT_DEFAULTS),/48 MiB/);
  await assertFrameRequestImages([image],limits);
  const controller=new AbortController(),reason=new Error('用户已停止');controller.abort(reason);
  await assert.rejects(assertFrameRequestImages([image],limits,controller.signal),error=>error===reason);
});

test('over-budget photo references receive lossy request copies without changing source files',async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'frame-limit-optimized-'));
  t.after(()=>fs.rm(directory,{recursive:true,force:true}));
  const width=3000,height=2200,raw=Buffer.alloc(width*height*3);
  for(let index=0;index<raw.length;index++)raw[index]=(index*31+(index>>8)*17)&255;
  const image=path.join(directory,'photo-reference.jpg');
  const original=await sharp(raw,{raw:{width,height,channels:3}}).jpeg({quality:100,chromaSubsampling:'4:4:4'}).toBuffer();
  await fs.writeFile(image,original);
  const prepared=await prepareFrameRequestImages([image],{...limits,maxImageMiB:1},path.join(directory,'cache'));
  assert.equal(prepared.optimized,true);
  assert.notEqual(prepared.images[0],image);
  assert.match(path.basename(prepared.images[0]),/^frame-request-v1-/);
  assert.ok((await fs.stat(prepared.images[0])).size<1024*1024);
  assert.deepEqual(await fs.readFile(image),original);
});

test('configured total timeout names the actual limit and never retries an expired request',async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'frame-limit-deadline-'));
  t.after(()=>fs.rm(directory,{recursive:true,force:true}));
  const controller=new AbortController();
  t.mock.method(AbortSignal,'timeout',(duration:number)=>{assert.equal(duration,45*60_000);return controller.signal;});
  let calls=0;
  const gateway=createModelGateway({dataDir:directory,resourcesDir,isClosed:()=>false,
    connection:async()=>({profile:{...profile,frameRequestLimits:limits},key:'fixture-only'}),
    runner:async()=>async request=>{calls++;controller.abort(new DOMException('deadline','TimeoutError'));throw request.signal!.reason;},
  });
  await assert.rejects(gateway.runFrame(directory,'prompt',{}),/等待超过 45 分钟/);assert.equal(calls,1);
});
