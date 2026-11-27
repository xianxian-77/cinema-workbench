import test from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {prepareImageReferencePng,prepareImageReferencesForInlineUpload} from '../src/main/production/image-reference-transport';
import {readResourceText} from '../src/main/core/resource-text';
import {createProductionAdapters,SubmissionNotStartedError} from '../src/main/production/adapters';
import type {ProductionSettings} from '../src/shared/production-types';

test('PNG transport cache preserves the original encoder bytes and cannot be poisoned by callers or failed decodes',async()=>{
  const source=await sharp({create:{width:48,height:32,channels:4,background:'#267dbe80'}}).webp().toBuffer();
  for(const limit of [undefined,50000000]){
    const expected=await sharp(source,limit===undefined?undefined:{limitInputPixels:limit}).png().toBuffer();
    const first=await prepareImageReferencePng(source,limit);
    assert.deepEqual(first,expected);first.fill(0);
    assert.deepEqual(await prepareImageReferencePng(source,limit),expected);
    assert.deepEqual(await Promise.all(Array.from({length:4},()=>prepareImageReferencePng(source,limit))),Array.from({length:4},()=>expected));
  }
  await assert.rejects(prepareImageReferencePng(Buffer.from('invalid image')));
  assert.deepEqual(await prepareImageReferencePng(source),await sharp(source).png().toBuffer());
});

test('oversized inline references keep count order and every pixel through lossless request copies',async()=>{
  const width=1200,height=800,make=(seed:number)=>{
    const raw=Buffer.alloc(width*height*3);
    for(let index=0;index<raw.length;index++)raw[index]=(index*7+seed+(index>>9)*11)&255;
    return sharp(raw,{raw:{width,height,channels:3}}).png({compressionLevel:0}).toBuffer();
  };
  const originals=await Promise.all([make(17),make(83)]);
  const prepared=await prepareImageReferencesForInlineUpload(originals,2*1024*1024,50_000_000);
  assert.equal(prepared.length,2);
  assert.ok(prepared.every(image=>image.mimeType==='image/webp'));
  assert.ok(prepared.reduce((total,image)=>total+image.bytes.length,0)<2*1024*1024);
  assert.notDeepEqual(prepared[0].bytes,prepared[1].bytes);
  for(const [index,image] of prepared.entries()){
    const before=await sharp(originals[index]).ensureAlpha().raw().toBuffer({resolveWithObject:true});
    const after=await sharp(image.bytes).ensureAlpha().raw().toBuffer({resolveWithObject:true});
    assert.deepEqual(after.info,before.info);
    assert.deepEqual(after.data,before.data);
  }
});

test('static rules cache notices same-length edits with restored timestamps, replaced symlinks and deleted resources',async()=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'resource-cache-'));
  try{
    const first=path.join(root,'first.md'),second=path.join(root,'second.md'),link=path.join(root,'rule.md');
    await fs.writeFile(first,'original rule');await fs.writeFile(second,'replaced rule');await fs.symlink(first,link);
    assert.equal(await readResourceText(link),'original rule');
    const stat=await fs.stat(first);await fs.writeFile(first,'modified rule');await fs.utimes(first,stat.atime,stat.mtime);
    assert.equal(await readResourceText(link),'modified rule');
    await fs.unlink(link);await fs.symlink(second,link);
    assert.equal(await readResourceText(link),'replaced rule');
    await fs.unlink(second);await assert.rejects(readResourceText(link),{code:'ENOENT'});
    await fs.writeFile(second,'restored rule');assert.equal(await readResourceText(link),'restored rule');
  }finally{await fs.rm(root,{recursive:true,force:true});}
});

for(const provider of ['openai','grsai'] as const)test(`${provider} submits new pixels after same-name replacement and retains current reference ordering`,async()=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'image-reference-cache-'));
  const originalFetch=globalThis.fetch;
  try{
    const first=path.join(root,'same-name.png'),second=path.join(root,'second.png');
    const red=await sharp({create:{width:24,height:16,channels:3,background:'red'}}).png({compressionLevel:0}).toBuffer();
    const blue=await sharp({create:{width:24,height:16,channels:3,background:'blue'}}).png({compressionLevel:0}).toBuffer();
    assert.equal(red.length,blue.length);
    await fs.writeFile(first,red);await fs.writeFile(second,blue);
    const payloads:Buffer[][]=[];
    globalThis.fetch=async(_url,init)=>{
      assert.equal(init?.method,'POST');
      if(provider==='grsai'){
        payloads.push(JSON.parse(String(init.body)).images.map((image:string)=>Buffer.from(image.split(',')[1],'base64')));
        return Response.json({id:'fixture-id',status:'running'});
      }
      const form=init!.body;
      payloads.push(form instanceof FormData?await Promise.all([...form.getAll('image[]'),...form.getAll('image')].map(async value=>Buffer.from(await (value as File).arrayBuffer()))):[]);
      return Response.json({data:[{b64_json:red.toString('base64')}]});
    };
    const settings:ProductionSettings={image:{provider,baseUrl:'https://fixture.invalid/v1',model:provider==='grsai'?'nano-banana-2':'fixture',hasKey:true,quality:'auto',size:provider==='grsai'?'2K':'auto'},video:{cliPath:'',model:'',ratio:'16:9',resolution:'720p'},wechat:{enabled:false,connected:false,baseUrl:''},movieSearchUrl:''};
    const adapters=createProductionAdapters({dataDir:root,getSettings:()=>settings,getImageKey:async()=> 'fixture-key'});
    const submit=(references:string[])=>adapters.imageSubmit!({prompt:'current inputs',references,outputDir:root});
    await submit([first,second]);
    assert.deepEqual(payloads[0],provider==='grsai'?[red,blue]:[await sharp(red).png().toBuffer(),await sharp(blue).png().toBuffer()]);
    const stat=await fs.stat(first);await fs.writeFile(first,blue);await fs.utimes(first,stat.atime,stat.mtime);
    await submit([second,first,second]);
    assert.deepEqual(payloads[1],Array.from({length:3},()=>payloads[0][1]));
    await fs.writeFile(second,red);await submit([second,first]);
    assert.deepEqual(payloads[2],[payloads[0][0],payloads[0][1]]);
    await fs.unlink(first);await assert.rejects(submit([first]),SubmissionNotStartedError);
    assert.equal(payloads.length,3,'missing originals must not submit a warm cached image');
    await submit([]);assert.deepEqual(payloads[3],[]);
  }finally{globalThis.fetch=originalFetch;await fs.rm(root,{recursive:true,force:true});}
});
