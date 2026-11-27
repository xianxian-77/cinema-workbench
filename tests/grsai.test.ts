import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { createProductionAdapters, SubmissionRejectedError, SubmissionUnknownError } from '../src/main/production/adapters';
import { grsaiEndpoint } from '../src/main/production/image-grsai';
import type { ProductionSettings } from '../src/shared/production-types';

function profile(): ProductionSettings {
  return { image: {provider: 'grsai', baseUrl: 'https://grsai.dakka.com.cn/v1/api/generate', model: 'nano-banana-2', size: '2K', quality: 'auto', hasKey: true}, video: {cliPath:'',model:'',resolution:'720p',ratio:'16:9'}, wechat: {enabled:false,connected:false,baseUrl:''}, movieSearchUrl:'' };
}

test('Grsai 生图和改图按原生 JSON 提交，项目画幅冻结，查询只取回原任务且下载不携带密钥', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-grsai-'));
  const bytes = await sharp({create: {width:12,height:8,channels:3,background:'#abcdef'}}).png().toBuffer();
  const reference = path.join(directory, 'original.png');
  await fs.writeFile(reference, bytes);
  const original = globalThis.fetch;
  const calls: Array<{url:string; init?:RequestInit}> = [];
  const settings = profile();
  globalThis.fetch = async (url, init) => {
    calls.push({url:String(url),init});
    if (String(url).includes('/generate')) return Response.json({id:'original-task',status:'running',progress:10});
    if (String(url).includes('/result')) return Response.json({id:'original-task',status:'succeeded',results:[{url:'https://files.example/original.png'}]});
    return new Response(new Uint8Array(bytes));
  };
  try {
    const adapter = createProductionAdapters({dataDir:directory,getSettings:()=>settings,getImageKey:async()=> 'private-fixture-key'});
    const frozen = {...settings.image, aspectRatio:'9:16' as const};
    const task = await adapter.imageSubmit!({prompt:'保持人物身份，只改外套',references:[reference],outputDir:directory,executionSettings:frozen});
    assert.equal(task.status,'pending');
    assert.equal(task.remoteId,'original-task');
    const body = JSON.parse(calls[0].init?.body as string);
    assert.equal(body.replyType,'async');
    assert.equal(body.imageSize,'2K');
    assert.equal(body.aspectRatio,'9:16');
    assert.equal(body.model,'nano-banana-2');
    assert.ok(body.images[0].startsWith('data:image/png;base64,'));
    assert.equal(await sharp(Buffer.from(body.images[0].split(',')[1],'base64')).metadata().then(v=>v.width),12);
    settings.image.model = 'nano-banana-pro';
    const result = await adapter.imageQuery!('original-task',directory,undefined,frozen);
    assert.equal(result.status,'completed');
    assert.equal(await sharp(result.filePath).metadata().then(v=>v.width),12);
    assert.equal(new URL(calls[1].url).searchParams.get('id'),'original-task');
    assert.equal(new Headers(calls[2].init?.headers).get('authorization'),null);
    assert.equal(calls.filter(call=>call.init?.method==='POST').length,1);
    assert.ok((await fs.readFile(reference)).equals(bytes));
    await adapter.imageSubmit!({prompt:'场景',references:[],outputDir:directory,executionSettings:{...frozen,aspectRatio:'16:9'}});
    assert.deepEqual(JSON.parse(calls.at(-1)!.init?.body as string).images,[]);
    assert.equal(JSON.parse(calls.at(-1)!.init?.body as string).aspectRatio,'16:9');
    assert.equal(grsaiEndpoint('https://grsaiapi.com/v1','result').href,'https://grsaiapi.com/v1/api/result');
  } finally {globalThis.fetch=original;await fs.rm(directory,{recursive:true,force:true});}
});

test('Grsai 区分明确拒绝与提交未知，已生成但坏图可沿用任务查询，失败和违规均可辨识', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-grsai-errors-'));
  const original = globalThis.fetch;
  const settings = profile();
  const adapter = createProductionAdapters({dataDir:directory,getSettings:()=>settings,getImageKey:async()=> 'private-fixture-key'});
  const input = {prompt:'test',references:[],outputDir:directory};
  try {
    globalThis.fetch=async()=> {throw new Error('network disconnected');};
    await assert.rejects(adapter.imageSubmit!(input),SubmissionUnknownError);
    globalThis.fetch=async()=>Response.json({error:'invalid private-fixture-key'},{status:401});
    await assert.rejects(adapter.imageSubmit!(input),error=>error instanceof SubmissionRejectedError && !error.message.includes('private-fixture-key'));
    globalThis.fetch=async()=>Response.json({id:'task',status:'violation',error:'blocked'},{status:400});
    assert.equal((await adapter.imageSubmit!(input)).status,'failed');
    globalThis.fetch=async(url)=>String(url).includes('/result') ? Response.json({id:'task',status:'succeeded',results:[{url:'https://files.example/bad.png'}]}) : new Response('not-image');
    const missing=await adapter.imageQuery!('task',directory);
    assert.equal(missing.status,'pending');
    assert.equal(missing.remoteId,'task');
    assert.match(missing.error!,/无需重新生成/);
    globalThis.fetch=async()=>Response.json({id:'other-task',status:'running'});
    await assert.rejects(adapter.imageQuery!('task',directory),/编号不匹配/);
    let requested=false;
    globalThis.fetch=async()=>{requested=true;throw new Error('should not request');};
    await assert.rejects(adapter.imageSubmit!({...input,executionSettings:{...settings.image,aspectRatio:'16:9',size:'invalid'}}),/分辨率/);
    assert.equal(requested,false);
  } finally {globalThis.fetch=original;await fs.rm(directory,{recursive:true,force:true});}
});

test('Grsai GPT Image 按模型发送画幅像素与画质，不发送 Nano Banana 专用尺寸参数', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-grsai-gpt-'));
  const original = globalThis.fetch;
  const settings = profile();
  const bodies: Array<Record<string, unknown>> = [];
  globalThis.fetch = async (_url, init) => {
    bodies.push(JSON.parse(init!.body as string));
    return Response.json({id: `gpt-task-${bodies.length}`, status: 'running'});
  };
  try {
    const adapter = createProductionAdapters({dataDir: directory, getSettings: () => settings, getImageKey: async () => 'fixture-key'});
    const cases = [
      {model: 'gpt-image-2.5-sunburst', size: '4K', quality: 'max', ratio: '16:9', pixels: '3840x2160'},
      {model: 'gpt-image-2.5-sunburst', size: '2K', quality: 'high', ratio: '9:16', pixels: '1152x2048'},
      {model: 'gpt-image-2.5-flare', size: '1K', quality: 'low', ratio: '16:9', pixels: '1280x720'},
      {model: 'gpt-image-2.5-flare', size: '4K', quality: 'medium', ratio: '9:16', pixels: '2160x3840'},
      {model: 'gpt-image-2.6-sunburst', size: '4K', quality: 'high', ratio: '16:9', pixels: '3840x2160'},
      {model: 'gpt-image-2.6-flare', size: '2K', quality: 'high', ratio: '9:16', pixels: '1152x2048'},
      {model: 'gpt-image-2.6', size: '1K', quality: 'auto', ratio: '16:9', pixels: '16:9'},
      {model: 'gpt-image-2.5', size: '1K', quality: 'auto', ratio: '9:16', pixels: '9:16'},
      {model: 'gpt-image-2', size: '1K', quality: 'auto', ratio: '16:9', pixels: '16:9'},
      {model: 'gpt-image-2-vip', size: '2K', quality: 'medium', ratio: '16:9', pixels: '2048x1152'},
    ] as const;
    for (const item of cases) {
      const result = await adapter.imageSubmit!({prompt: '固定人物与服装，只改姿态', references: [], outputDir: directory,
        executionSettings: {...settings.image, model: item.model, size: item.size, quality: item.quality, aspectRatio: item.ratio}});
      const body = bodies.at(-1)!;
      assert.equal(result.status, 'pending');
      assert.equal(body.model, item.model);
      assert.equal(body.aspectRatio, item.pixels);
      assert.equal(body.quality, item.quality);
      assert.equal(body.replyType, 'async');
      assert.equal('imageSize' in body, false);
    }
    const submitted = bodies.length;
    for (const item of [
      {model: 'gpt-image-2.5', size: '4K', quality: 'auto'},
      {model: 'gpt-image-2.5-flare', size: '2K', quality: 'max'},
      {model: 'gpt-image-2.5-sunburst', size: '2K', quality: 'auto'},
      {model: 'gpt-image-2.6', size: '2K', quality: 'auto'},
      {model: 'gpt-image-2.6-flare', size: '4K', quality: 'max'},
      {model: 'gpt-image-2.6-sunburst', size: '2K', quality: 'xhigh'},
    ]) {
      await assert.rejects(adapter.imageSubmit!({prompt: 'test', references: [], outputDir: directory,
        executionSettings: {...settings.image, ...item, aspectRatio: '16:9'}}), /支持的/);
    }
    assert.equal(bodies.length, submitted);
  } finally {
    globalThis.fetch = original;
    await fs.rm(directory, {recursive: true, force: true});
  }
});
