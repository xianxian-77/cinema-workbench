import {test} from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {getEventListeners} from 'node:events';
import sharp from 'sharp';
import {createRunner,prepareAttachment} from '../src/main/core/model';
import {prepareLosslessAttachment,prepareLosslessAttachments,withAttachmentImage} from '../src/main/core/model-attachments';

test('pre-aborted attachment helpers and runners preserve the reason without accessing files',async t=>{
  const controller=new AbortController(),reason=new Error('already stopped');controller.abort(reason);
  let touched=0;t.mock.method(fs,'stat',async()=>{touched++;throw new Error('must not read files');});
  for(const action of [()=>prepareAttachment('source','cache',controller.signal),()=>prepareLosslessAttachment('source','cache',controller.signal),()=>prepareLosslessAttachments(['source'],'cache',controller.signal),()=>prepareLosslessAttachments([],'cache',controller.signal)])await assert.rejects(action,error=>error===reason);
  const run=createRunner({baseUrl:'https://fixture.invalid/v1',model:'fixture',hasKey:true},'fixture-only',{codex:'unused',python:'unused',ffmpeg:'unused',ffprobe:'unused',ytdlp:'unused'});
  for(const readOnly of [true,false])await assert.rejects(run({directory:'/unused',prompt:'fixture',images:['source'],readOnly,signal:controller.signal}),error=>error===reason);
  assert.equal(touched,0);
});

for(const readOnly of [true,false])for(const deadline of [false,true])test(`${readOnly?'read-only':'training'} runner stops before later attachments or spawning on ${deadline?'total deadline':'user cancellation'}`,async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'attachment-runner-cancel-'));
  t.after(()=>fs.rm(directory,{recursive:true,force:true}));
  const first=path.join(directory,'first.png'),second=path.join(directory,'second.png'),spawned=path.join(directory,'spawned'),executable=path.join(directory,'fake-codex');
  await fs.writeFile(first,'fixture');await fs.writeFile(second,'fixture');
  await fs.writeFile(executable,`#!/bin/sh\n/bin/touch '${spawned}'\nexit 1\n`,{mode:0o700});
  const controller=new AbortController(),reason=deadline?new DOMException('total deadline reached','TimeoutError'):new Error('stopped during first image');
  if(deadline)t.mock.method(AbortSignal,'timeout',(duration:number)=>{assert.equal(duration,45*60_000);return controller.signal;});
  const originalStat=fs.stat,touched:string[]=[];
  t.mock.method(fs,'stat',(async(...args:Parameters<typeof fs.stat>)=>{
    if(args[0]===first||args[0]===second){touched.push(String(args[0]));if(args[0]===first)controller.abort(reason);}
    return originalStat(...args);
  }) as typeof fs.stat);
  const run=createRunner({baseUrl:'https://fixture.invalid/v1',model:'fixture',hasKey:true},'fixture-only',{codex:executable,python:process.execPath,ffmpeg:'/usr/bin/false',ffprobe:'/usr/bin/false',ytdlp:'/usr/bin/false'});
  await assert.rejects(run({directory,prompt:'fixture',readOnly,conversationConfigDirectory:path.join(directory,'isolated'),images:[first,...Array(999).fill(second)],signal:deadline?undefined:controller.signal,frameRequestLimits:{timeoutMinutes:45,maxImages:1000,maxImageMiB:48}}),error=>error===reason);
  assert.deepEqual(touched,[first]);
  assert.equal(await fs.stat(spawned).then(()=>true,()=>false),false);
  assert.equal(await fs.stat(path.join(directory,'.studio','attachments')).then(()=>true,()=>false),false);
});

for(const prepare of [prepareAttachment,prepareLosslessAttachment])test(`${prepare.name} failures never swallow cancellation`,async t=>{
  const controller=new AbortController(),reason=new Error('cancelled during failed stat');
  t.mock.method(fs,'stat',async()=>{controller.abort(reason);throw new Error('file lookup failed');});
  await assert.rejects(prepare('source','cache',controller.signal),error=>error===reason);
});

test('aborting an active Sharp operation destroys the pipeline and preserves cancellation',async()=>{
  const controller=new AbortController(),reason=new Error('cancelled during encoding');
  const image=sharp({create:{width:512,height:512,channels:3,background:'#123456'}}).png();
  await assert.rejects(withAttachmentImage(image,controller.signal,image=>{
    const pending=image.toBuffer();controller.abort(reason);return pending;
  }),error=>error===reason);
  assert.equal(image.destroyed,true);
  assert.equal(getEventListeners(controller.signal,'abort').length,0);
});

for(const phase of ['source-read','cache-write'] as const)test(`training ${phase} cancellation preserves the exact caller reason and removes temporary files`,async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'training-source-read-cancel-'));
  t.after(()=>fs.rm(directory,{recursive:true,force:true}));
  const source=path.join(directory,'source.png'),cache=path.join(directory,'cache');
  await sharp({create:{width:1536,height:512,channels:3,background:'#456789'}}).png({compressionLevel:0}).toFile(source);
  const controller=new AbortController(),reason=new Error('stopped during '+phase);
  if(phase==='source-read'){
    const originalRead=fs.readFile;
    t.mock.method(fs,'readFile',(async(...args:Parameters<typeof fs.readFile>)=>{
      if(args[0]===source)controller.abort(reason);
      return originalRead(...args);
    }) as typeof fs.readFile);
  }else{
    const originalWrite=fs.writeFile;
    t.mock.method(fs,'writeFile',async(...args:Parameters<typeof fs.writeFile>)=>{
      await originalWrite(...args);if(String(args[0]).startsWith(cache))controller.abort(reason);
    });
  }
  await assert.rejects(prepareAttachment(source,cache,controller.signal),error=>error===reason);
  assert.deepEqual(await fs.readdir(cache),[]);
});

for(const phase of ['cache-read','cache-write'] as const)test(`lossless ${phase} cancellation is not swallowed and leaves no temporary files`,async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'attachment-cache-cancel-'));
  t.after(()=>fs.rm(directory,{recursive:true,force:true}));
  const source=path.join(directory,'source.png'),cache=path.join(directory,'cache');
  await sharp({create:{width:512,height:512,channels:3,background:'#345678'}}).png({compressionLevel:0}).toFile(source);
  const original=await fs.readFile(source),controller=new AbortController(),reason=new Error('stopped in '+phase);
  if(phase==='cache-read'){
    const originalRead=fs.readFile;
    t.mock.method(fs,'readFile',(async(...args:Parameters<typeof fs.readFile>)=>{
      if(String(args[0]).startsWith(cache)){controller.abort(reason);throw new Error('cache unavailable');}
      return originalRead(...args);
    }) as typeof fs.readFile);
  }else{
    const originalWrite=fs.writeFile;
    t.mock.method(fs,'writeFile',async(...args:Parameters<typeof fs.writeFile>)=>{
      await originalWrite(...args);if(String(args[0]).startsWith(cache))controller.abort(reason);
    });
  }
  await assert.rejects(prepareLosslessAttachment(source,cache,controller.signal),error=>error===reason);
  assert.deepEqual(await fs.readFile(source),original);
  assert.deepEqual(await fs.readdir(cache).catch(()=>[]),[]);
});
