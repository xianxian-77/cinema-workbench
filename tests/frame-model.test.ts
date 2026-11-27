import test from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {crc32} from 'node:zlib';
import sharp from 'sharp';
import {runFrameText} from '../src/main/core/frame-model';
import {createModelGateway} from '../src/main/model-gateway';

const resources=path.resolve('resources');
const profile={baseUrl:'https://model.example/v1',model:'configured-model',hasKey:true};
test('FRAME Chat Completions preserves configured model, default reasoning and complete SSE contract',async()=>{
  let request: any;
  const mock=async(url: any,init: any)=>{assert.equal(url,'https://model.example/v1/chat/completions');request=JSON.parse(init.body);return new Response('data: '+JSON.stringify({object:'chat.completion.chunk',choices:[{index:0,delta:{content:'{"ok":true}'},finish_reason:null}]})+'\n\ndata: '+JSON.stringify({object:'chat.completion.chunk',choices:[{index:0,delta:{},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}});};
  const result=await runFrameText({...profile,frameProtocol:'chat-completions'},'test-key',resources,'fiction fixture',{}, {},mock as typeof fetch);
  assert.equal(result.text,'{"ok":true}');assert.equal(request.model,profile.model);assert.equal(request.reasoning_effort,undefined);assert.equal(request.service_tier,undefined);
});
test('FRAME refuses incomplete Chat stream and never automatically retries',async()=>{
  let calls=0;
  await assert.rejects(runFrameText({...profile,frameProtocol:'chat-completions'},'test-key',resources,'fixture',{}, {},(async()=>{calls++;return new Response('data: '+JSON.stringify({object:'chat.completion.chunk',choices:[{index:0,delta:{content:'{}'},finish_reason:null}]})+'\n\n',{headers:{'content-type':'text/event-stream'}});}) as typeof fetch),/中断|完整/);
  assert.equal(calls,1);
});
test('FRAME Responses checks terminal status and strips credentials from failures',async()=>{
  let input:any;
  const result=await runFrameText(profile,'test-key',resources,'fixture',{}, {},(async(_url:any,init:any)=>{input=JSON.parse(init.body);return Response.json({status:'completed',output:[{content:[{type:'output_text',text:'{"ok":true}'}]}]});}) as typeof fetch);
  assert.equal(result.text,'{"ok":true}');assert.equal(input.store,false);
  await assert.rejects(runFrameText(profile,'test-key',resources,'fixture',{}, {},(async()=>Response.json({status:'incomplete',output:[]})) as typeof fetch),/完整/);
  await assert.rejects(runFrameText(profile,'test-key',resources,'fixture',{}, {},(async()=>{throw new Error('test-key refused');}) as typeof fetch),error=>error instanceof Error&&!error.message.includes('test-key'));
});

test('structured FRAME stream failures retry with original image bytes, actual MIME and order in both HTTP protocols',async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'studio-frame-images-'));
  t.after(()=>fs.rm(directory,{recursive:true,force:true}));
  const originals=[
    {mime:'image/png',bytes:await sharp({create:{width:2300,height:2,channels:4,background:{r:71,g:89,b:123,alpha:0.3}}}).png({compressionLevel:0}).toBuffer()},
    {mime:'image/jpeg',bytes:await sharp({create:{width:23,height:17,channels:3,background:'#345678'}}).withMetadata({orientation:6}).jpeg().toBuffer()},
    {mime:'image/webp',bytes:await sharp({create:{width:19,height:13,channels:4,background:{r:23,g:45,b:67,alpha:0.5}}}).webp({lossless:true}).toBuffer()},
    {mime:'image/gif',bytes:await sharp({create:{width:11,height:7,channels:3,background:'#123456'}}).gif().toBuffer()},
  ];
  const images:string[]=[];
  for(const [index,original] of originals.entries()){
    const filename=path.join(directory,`reference-${index}.bin`);
    await fs.writeFile(filename,original.bytes);images.push(filename);
  }
  images.push(images[0]);
  const expected=[...originals,originals[0]];
  let activeProtocol:'responses'|'chat-completions'='responses',requests=0,runnerCalls=0;
  const prompt='Complete rules and every reference: '+('Preserve all image detail. '.repeat(2000));
  t.mock.method(globalThis,'fetch',async(url:unknown,init:RequestInit)=>{
    requests++;
    const body=JSON.parse(String(init.body));
    assert.equal(url,`${profile.baseUrl}/${activeProtocol==='responses'?'responses':'chat/completions'}`);
    const content=activeProtocol==='responses'?body.input[0].content:body.messages[1].content;
    assert.equal(content[0].text,prompt);
    assert.equal(content.length,expected.length+1);
    for(const [index,original] of expected.entries()){
      const value=activeProtocol==='responses'?content[index+1].image_url:content[index+1].image_url.url;
      assert.ok(value.startsWith(`data:${original.mime};base64,`));
      assert.deepEqual(Buffer.from(value.slice(value.indexOf(',')+1),'base64'),original.bytes);
    }
    return activeProtocol==='responses'
      ? Response.json({status:'completed',output:[{content:[{type:'output_text',text:'{"ok":true}'}]}]})
      : Response.json({object:'chat.completion',choices:[{index:0,message:{role:'assistant',content:'{"ok":true}'},finish_reason:'stop'}]});
  });
  const gateway=createModelGateway({dataDir:directory,resourcesDir:resources,isClosed:()=>false,
    runner:async()=>async request=>{runnerCalls++;assert.deepEqual(request.images,images);throw new Error('stream disconnected before completion');},
    connection:async()=>({profile:{...profile,textProtocol:'responses',frameProtocol:activeProtocol},key:'fixture-only-key'}),
  });
  for(const protocol of ['responses','chat-completions'] as const){
    activeProtocol=protocol;
    assert.equal((await gateway.runFrame(path.join(directory,protocol),prompt,{type:'object'},{images})).text,'{"ok":true}');
  }
  assert.equal(requests,2);assert.equal(runnerCalls,2);
  for(const [index,original] of originals.entries())assert.deepEqual(await fs.readFile(images[index]),original.bytes);
  assert.equal((await sharp(originals[0].bytes).metadata()).width,2300);
  assert.equal((await sharp(originals[1].bytes).metadata()).orientation,6);
});

test('explicit Chat profile sends FRAME once using its selected model, tracks usage and does not fall back to the SDK', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-frame-chat-'));
  t.after(() => fs.rm(directory, {recursive:true, force:true}));
  let sends = 0, fail = false;
  const records: Array<{status:string; usageTokens?:number}> = [];
  t.mock.method(globalThis, 'fetch', async (url: unknown, init: RequestInit) => {
    sends++;
    assert.equal(url, profile.baseUrl + '/chat/completions');
    const body = JSON.parse(String(init.body));
    assert.equal(body.model, profile.model);
    assert.equal(body.messages[1].content[0].text, 'frame prompt');
    if (fail) throw new Error('network error');
    return Response.json({object:'chat.completion', choices:[{index:0, message:{role:'assistant',content:'{"ok":true}'}, finish_reason:'stop'}], usage:{total_tokens:17}});
  });
  const gateway = createModelGateway({dataDir:directory, resourcesDir:resources, isClosed:()=>false,
    connection:async()=>({profile:{...profile,textProtocol:'chat-completions',frameProtocol:'responses'},key:'fixture'}),
    runner:async()=>{throw new Error('SDK must not be started');}, recordMetric:metric=>records.push(metric)});
  assert.equal((await gateway.runFrame(directory, 'frame prompt', {})).text, '{"ok":true}');
  fail = true;
  await assert.rejects(gateway.runFrame(directory, 'frame prompt', {}), /network error/);
  assert.equal(sends, 2);
  assert.deepEqual(records.map(metric=>[metric.status,metric.usageTokens]), [['completed',17],['failed',undefined]]);
});

test('FRAME HTTP retry rejects unsupported, animated, corrupt, missing and oversized references before sending a request',async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'studio-frame-invalid-images-'));
  t.after(()=>fs.rm(directory,{recursive:true,force:true}));
  const png=await sharp({create:{width:2,height:2,channels:4,background:'#123456'}}).png().toBuffer();
  const animation=Buffer.alloc(20);animation.writeUInt32BE(8);animation.write('acTL',4,'ascii');animation.writeUInt32BE(1,8);
  animation.writeUInt32BE(crc32(animation.subarray(4,16)),16);
  const sources=[
    {name:'vector.png',bytes:Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>'),error:/仅支持 PNG/},
    {name:'animated.png',bytes:Buffer.concat([png.subarray(0,33),animation,png.subarray(33)]),error:/不支持动画/},
    {name:'broken.png',bytes:Buffer.from('not an image'),error:/无法解析/},
  ];
  let calls=0;
  const fetcher=(async()=>{calls++;throw new Error('No HTTP request expected');}) as typeof fetch;
  for(const source of sources){
    const filename=path.join(directory,source.name);await fs.writeFile(filename,source.bytes);
    await assert.rejects(runFrameText(profile,'fixture-only-key',resources,'fixture',{}, {images:[filename]},fetcher),source.error);
  }
  await assert.rejects(runFrameText(profile,'fixture-only-key',resources,'fixture',{}, {images:[path.join(directory,'missing.png')]},fetcher),/ENOENT/);
  const oversized=path.join(directory,'oversized.png');await fs.writeFile(oversized,png);await fs.truncate(oversized,48*1024*1024);
  await assert.rejects(runFrameText(profile,'fixture-only-key',resources,'fixture',{}, {images:[oversized]},fetcher),/总量过大.*已配置的 48 MiB 上限/);
  assert.equal(calls,0);
});
