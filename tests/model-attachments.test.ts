import {test} from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {crc32} from 'node:zlib';
import sharp from 'sharp';
import {prepareLosslessAttachment,prepareLosslessAttachments} from '../src/main/core/model-attachments';
import {createRunner} from '../src/main/core/model';
import type {ModelTimingEvent} from '../src/shared/model-metrics';

async function fixture(directory:string, name='source.png', alpha=false, offset=0) {
  const width=1024,height=640,channels=alpha?4:3,raw=Buffer.alloc(width*height*channels);
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const i=(y*width+x)*channels;
    raw[i]=(x+offset)%256;raw[i+1]=y%256;raw[i+2]=(Math.floor(x/8)+Math.floor(y/8))%256;
    if(alpha)raw[i+3]=64+(x%192);
  }
  const filename=path.join(directory,name);
  await sharp(raw,{raw:{width,height,channels}}).png({compressionLevel:0}).toFile(filename);
  return filename;
}
const pixels=(filename:string)=>sharp(filename).ensureAlpha().raw().toBuffer({resolveWithObject:true});
function pngChunk(type:string,data:Buffer) {
  const chunk=Buffer.alloc(data.length+12);
  chunk.writeUInt32BE(data.length);chunk.write(type,4,'ascii');data.copy(chunk,8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4,-4)),chunk.length-4);
  return chunk;
}

test('read-only attachments retain every pixel, dimensions and alpha while reducing transport bytes',async()=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'studio-lossless-'));
  try{
    for(const alpha of [false,true]){
      const source=await fixture(directory,alpha?'alpha.png':'opaque.png',alpha),original=await fs.readFile(source);
      const prepared=await prepareLosslessAttachment(source,path.join(directory,'cache'));
      assert.notEqual(prepared,source);assert.match(prepared,/\.webp$/);
      assert.ok((await fs.stat(prepared)).size<original.length/2);
      assert.deepEqual(await pixels(prepared),await pixels(source));
      assert.equal((await sharp(prepared).metadata()).hasAlpha,alpha);
      assert.deepEqual(await fs.readFile(source),original);
    }
  }finally{await fs.rm(directory,{recursive:true,force:true});}
});

test('content-keyed cache cannot retain old pixels after an image is replaced, or serve a damaged cache',async()=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'studio-lossless-cache-'));
  try{
    const source=await fixture(directory),cache=path.join(directory,'cache');
    const first=await prepareLosslessAttachment(source,cache);
    assert.equal(await prepareLosslessAttachment(source,cache),first);
    await fs.writeFile(first,Buffer.from('broken cache'));
    assert.equal(await prepareLosslessAttachment(source,cache),first);
    assert.deepEqual(await pixels(first),await pixels(source));
    const intact=await fs.readFile(first),tampered=Buffer.from(intact);tampered[tampered.length-1]^=255;
    await fs.writeFile(first,tampered);
    assert.equal(await prepareLosslessAttachment(source,cache),first);
    assert.deepEqual(await pixels(first),await pixels(source));
    await fs.unlink(first);
    assert.equal(await prepareLosslessAttachment(source,cache),first);
    assert.deepEqual(await pixels(first),await pixels(source));
    await fixture(directory,'source.png',false,70);
    const second=await prepareLosslessAttachment(source,cache);
    assert.notEqual(second,first);assert.deepEqual(await pixels(second),await pixels(source));
    assert.ok((await fs.readdir(cache)).every(name=>!name.endsWith('.tmp')));
  }finally{await fs.rm(directory,{recursive:true,force:true});}
});

test('lossless transport falls back for colour metadata, animation, orientation, high bit depth and unavailable files',async()=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'studio-lossless-fallback-'));
  try{
    const source=await fixture(directory),cache=path.join(directory,'cache');
    const profile=path.join(directory,'profile.png'),oriented=path.join(directory,'rotated.png'),deep=path.join(directory,'deep.png');
    await sharp(source).withIccProfile('p3').png({compressionLevel:0}).toFile(profile);
    await sharp(source).withMetadata({orientation:6}).png({compressionLevel:0}).toFile(oriented);
    await sharp(source).toColourspace('rgb16').png({compressionLevel:0}).toFile(deep);
    assert.equal((await sharp(oriented).metadata()).orientation,6);
    assert.equal((await sharp(deep).metadata()).depth,'ushort');
    const original=await fs.readFile(source),gamma=path.join(directory,'gamma.png'),animated=path.join(directory,'animated.png');
    const gammaValue=Buffer.alloc(4);gammaValue.writeUInt32BE(100000);
    const animation=Buffer.alloc(8);animation.writeUInt32BE(1);
    await fs.writeFile(gamma,Buffer.concat([original.subarray(0,33),pngChunk('gAMA',gammaValue),original.subarray(33)]));
    await fs.writeFile(animated,Buffer.concat([original.subarray(0,33),pngChunk('acTL',animation),original.subarray(33)]));
    for(const file of [profile,oriented,deep,gamma,animated,path.join(directory,'missing.png')])assert.equal(await prepareLosslessAttachment(file,cache),file);
    const blocked=path.join(directory,'regular-file');await fs.writeFile(blocked,'not a directory');
    assert.equal(await prepareLosslessAttachment(source,blocked),source);
    assert.equal(await fs.readFile(blocked,'utf8'),'not a directory');
  }finally{await fs.rm(directory,{recursive:true,force:true});}
});

test('invisible transparent RGB is never silently discarded and existing compact/non-PNG images stay original',async()=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'studio-lossless-rgba-'));
  try{
    const source=path.join(directory,'transparent.png'),raw=Buffer.alloc(512*512*4);
    for(let i=0;i<raw.length;i+=4){raw[i]=200;raw[i+1]=50;raw[i+2]=80;}
    await sharp(raw,{raw:{width:512,height:512,channels:4}}).png({compressionLevel:0}).toFile(source);
    const cache=path.join(directory,'cache'),prepared=await prepareLosslessAttachment(source,cache);
    assert.deepEqual(await pixels(prepared),await pixels(source));
    const small=path.join(directory,'small.png');await sharp(source).png().toFile(small);
    assert.equal(await prepareLosslessAttachment(small,cache),small);
    const jpeg=path.join(directory,'original.jpg');await sharp(source).jpeg().toFile(jpeg);
    assert.equal(await prepareLosslessAttachment(jpeg,cache),jpeg);
  }finally{await fs.rm(directory,{recursive:true,force:true});}
});

test('read-only Codex receives the complete prompt and identical reference order through transport copies',async()=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'studio-lossless-runner-'));
  try{
    const first=await fixture(directory),second=await fixture(directory,'second.png',true),images=[first,second,first];
    const originals=await Promise.all(images.map(file=>fs.readFile(file))),argsFile=path.join(directory,'args.txt'),promptFile=path.join(directory,'prompt.txt');
    const executable=path.join(directory,'fake-codex');
    const quote=(s:string)=>`'${s.replaceAll("'","'\\''")}'`;
    const events=[{type:'thread.started',thread_id:'fixture-thread'},{type:'item.completed',item:{id:'fixture',type:'agent_message',text:'{"prompt":"unchanged"}'}},{type:'turn.completed',usage:{input_tokens:10,cached_input_tokens:0,output_tokens:5}}];
    await fs.writeFile(executable,`#!/bin/sh\n/usr/bin/printf '%s\\n' "$@" > ${quote(argsFile)}\n/bin/cat > ${quote(promptFile)}\n/usr/bin/printf '%s\\n' ${events.map(e=>quote(JSON.stringify(e))).join(' ')}\n`,{mode:0o700});
    const prompt='Complete rules and timeline: '+('规则不得截断。'.repeat(35000));
    const timings:ModelTimingEvent[]=[];
    await createRunner({baseUrl:'https://example.test/v1',model:'fixture-model',hasKey:true},'fixture-only-key',{codex:executable,python:process.execPath,ffmpeg:'/usr/bin/false',ffprobe:'/usr/bin/false',ytdlp:'/usr/bin/false'})({directory,prompt,images,readOnly:true,conversationConfigDirectory:path.join(directory,'isolated'),onTiming:event=>timings.push(event)});
    assert.deepEqual(timings.map(event=>[event.phase,event.state]),[['attachments','started'],['attachments','completed'],['response','started'],['response','completed']]);
    const args=(await fs.readFile(argsFile,'utf8')).trim().split('\n');
    const passed=args.flatMap((value,index)=>value==='--image'?[args[index+1]]:[]);
    assert.deepEqual(passed,await prepareLosslessAttachments(images,path.join(directory,'.studio','attachments')));
    assert.equal(passed.length,3);assert.equal(passed[0],passed[2]);assert.notEqual(passed[0],passed[1]);
    assert.equal(await fs.readFile(promptFile,'utf8'),prompt);
    assert.deepEqual(await Promise.all(images.map(file=>fs.readFile(file))),originals);
    for(let i=0;i<images.length;i++)assert.deepEqual(await pixels(passed[i]),await pixels(images[i]));
  }finally{await fs.rm(directory,{recursive:true,force:true});}
});
