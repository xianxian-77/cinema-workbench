import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { createProductionAdapters, SubmissionRejectedError, SubmissionUnknownError } from '../src/main/production/adapters';
import {createSettingsRuntime,handleSettingsAction} from '../src/main/production/handlers/settings';
import {createImageCredentials} from '../src/main/production/image-credentials';
import {createProductionService} from '../src/main/production/service';
import {Store} from '../src/main/core/store';
import type { ProductionRuntime } from '../src/main/production/contracts';
import type { ProductionSettings } from '../src/shared/production-types';
import { imageProviderDefaults, imageProvider, imageSpecification, teamoImageSize, teamoParameters, teamoModel, teamoModels } from '../src/shared/image-settings';

const sunburst25 = 'gpt-image-2.5-sunburst';
const sunburst26 = 'gpt-image-2.6-sunburst-4k-upscale';

function profile(): ProductionSettings {
  return {image: {...imageProviderDefaults.teamorouter, hasKey: true}, video: {cliPath: '', model: '', resolution: '720p', ratio: '16:9'}, wechat: {enabled: false, connected: false, baseUrl: ''}, movieSearchUrl: ''};
}

test('TeamoRouter 像素尺寸按项目画幅换算，手填尺寸和 auto 不被画幅覆盖', () => {
  const settings = profile().image;
  assert.deepEqual(teamoParameters(settings, '16:9'), {model: teamoModel, size: '2048x1152', quality: 'high', output_format: 'png', stream: false});
  assert.equal(teamoParameters(settings, '9:16').size, '1152x2048');
  assert.equal(teamoImageSize('project-4k', '9:16'), '2160x3840');
  assert.equal(teamoImageSize('project-4k', '1:1'), '2880x2880');
  assert.equal(teamoImageSize('project-2k', '1:1'), '2048x2048');
  assert.equal(teamoImageSize(' 2048X1024 ', '9:16'), '2048x1024');
  assert.equal(teamoImageSize('1024×1024'), '1024x1024');
  assert.equal(teamoImageSize('auto', '9:16'), 'auto');
  assert.equal(teamoImageSize('1024x640'), '1024x640'); // minimum total pixels
  assert.equal(teamoImageSize('3840x1280'), '3840x1280'); // maximum aspect ratio
  assert.equal(imageSpecification(settings, '9:16'), `${teamoModel} · 1152x2048`);
  assert.equal(imageProvider({baseUrl: 'https://api.teamorouter.com/v1'}), 'teamorouter');
  assert.equal(imageProvider({provider: 'openai', baseUrl: 'https://api.teamorouter.com/v1'}), 'openai');
});

test('TeamoRouter 不发送分辨率标签、越界像素或其他服务专用画质', () => {
  for (const size of ['2K', '4096x2160', '1024x576', '3840x3840', '3840x1024', '1025x1024', '0x1024', '-1024x1024']) {
    assert.throws(() => teamoImageSize(size), /TeamoRouter/);
  }
  assert.throws(() => teamoParameters({...profile().image, quality: 'max'}), /画质/);
  for (const model of ['', 'unknown-image-model']) {
    assert.throws(() => teamoParameters({...profile().image, model}), /模型/);
  }
  for (const quality of ['auto', 'low', 'medium', 'high']) assert.equal(teamoParameters({...profile().image, quality}).quality, quality);
});

test('TeamoRouter 切换到 2.6 后按新模型生图，先前冻结的 2.5 任务仍提交原模型与尺寸', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-teamo-'));
  const original = globalThis.fetch;
  const bytes = await sharp({create: {width: 16, height: 32, channels: 3, background: '#abcdef'}}).png().toBuffer();
  const calls: Array<{url: string; init?: RequestInit}> = [];
  globalThis.fetch = async (url, init) => { calls.push({url: String(url), init}); return Response.json({data: [{b64_json: bytes.toString('base64')}]}); };
  try {
    const settings = profile();
    const adapter = createProductionAdapters({dataDir: directory, getSettings: () => settings, getImageKey: async () => 'fixture-teamo-key'});
    const frozen = {...settings.image, model: sunburst25, aspectRatio: '9:16' as const};
    settings.image.model = sunburst26;
    settings.image.size = '3840x2160';
    settings.image.quality = 'low';
    const result = await adapter.imageSubmit!({prompt: '清晨的街道', references: [], outputDir: directory, executionSettings: frozen});
    assert.equal(result.status, 'completed');
    assert.equal((await sharp(result.filePath).metadata()).height, 32);
    assert.equal(calls[0].url, 'https://api.teamorouter.com/v1/images/generations');
    assert.equal(new Headers(calls[0].init?.headers).get('authorization'), 'Bearer fixture-teamo-key');
    assert.equal(new Headers(calls[0].init?.headers).get('content-type'), 'application/json');
    assert.deepEqual(JSON.parse(calls[0].init?.body as string), {model: sunburst25, prompt: '清晨的街道', quality: 'high', size: '1152x2048', n: 1, output_format: 'png', stream: false});
    for (const model of teamoModels) {
      await adapter.imageGenerate({prompt:'街道', references:[], outputDir:directory, executionSettings:{...frozen,model}});
      const body=JSON.parse(calls.at(-1)!.init?.body as string);
      assert.equal(body.model,model);
      assert.equal(body.size,'1152x2048');
      if(model.endsWith('-4k-upscale') && model !== sunburst26){
        const count=calls.length;
        await assert.rejects(adapter.imageGenerate({prompt:'改图',references:['unused.png'],outputDir:directory,executionSettings:{...frozen,model}}),/仅接入文生图/);
        assert.equal(calls.length,count);
      }
    }
    for (const baseUrl of ['https://api.teamorouter.com', 'https://api.teamorouter.com/v1/', 'https://api.teamorouter.com/v1/images/edits']) {
      settings.image.baseUrl = baseUrl;
      await adapter.imageGenerate({prompt: '街道', references: [], outputDir: directory});
      const request = calls.at(-1)!;
      assert.equal(request.url, 'https://api.teamorouter.com/v1/images/generations');
      assert.equal(new Headers(request.init?.headers).get('content-type'), 'application/json');
      assert.deepEqual(JSON.parse(request.init?.body as string), {model: sunburst26, prompt: '街道', quality: 'low', size: '3840x2160', n: 1, output_format: 'png', stream: false});
    }
  } finally { globalThis.fetch = original; await fs.rm(directory, {recursive: true, force: true}); }
});

test('参考图编辑按模型发送 JSON 或 multipart，结果 URL 下载不携带 API 密钥', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-teamo-edit-'));
  const original = globalThis.fetch;
  const bytes = await sharp({create: {width: 16, height: 16, channels: 4, background: '#abcdef80'}}).webp().toBuffer();
  const reference = path.join(directory, 'reference.webp');
  await fs.writeFile(reference, bytes);
  const second = path.join(directory, 'second.jpg');
  await sharp({create: {width: 32, height: 16, channels: 3, background: '#224466'}}).jpeg().toFile(second);
  const calls: Array<{url: string; init?: RequestInit}> = [];
  globalThis.fetch = async (url, init) => {
    calls.push({url: String(url), init});
    return init?.method === 'POST' ? Response.json({data: [{url: 'https://files.example/result.webp'}]}) : new Response(new Uint8Array(bytes));
  };
  try {
    const settings = profile();
    const adapter = createProductionAdapters({dataDir: directory, getSettings: () => settings, getImageKey: async () => 'fixture-teamo-key'});
    for (const {provider, model, size, references, json} of [
      {provider: 'teamorouter', model: sunburst25, size: '1024x1024', references: [reference], json: false},
      {provider: 'teamorouter', model: 'gpt-image-2.6-flare', size: '1024x1024', references: [second, reference], json: false},
      {provider: 'teamorouter', model: sunburst26, size: '3840x2160', references: [reference], json: 'single'},
      {provider: 'teamorouter', model: sunburst26, size: '3840x2160', references: [second, reference], json: 'multiple'},
      {provider: 'openai', model: sunburst26, size: 'auto', references: [second, reference], json: false},
    ] as const) {
      settings.image.provider = provider;
      if (provider === 'openai') settings.image.baseUrl = 'https://compatible.example/v1';
      settings.image.model = model;
      settings.image.size = size;
      const prompt = '将背景换成雪山';
      const output = await adapter.imageGenerate({prompt, references: [...references], outputDir: directory});
      const request = calls.at(-2)!;
      assert.equal(request.url, settings.image.baseUrl + '/images/edits');
      const headers = new Headers(request.init?.headers);
      assert.equal(headers.get('authorization'), 'Bearer fixture-teamo-key');
      const expectedPngs = await Promise.all(references.map(file => sharp(file).png().toBuffer()));
      if (json) {
        assert.equal(headers.get('content-type'), 'application/json');
        const dataUrls = expectedPngs.map(png => `data:image/png;base64,${png.toString('base64')}`);
        assert.deepEqual(JSON.parse(request.init?.body as string), {
          model, size, prompt, quality: 'high', n: 1, output_format: 'png', stream: false,
          image: json === 'single' ? dataUrls[0] : dataUrls,
        });
      } else {
        assert.equal(headers.get('content-type'), null); // fetch supplies multipart boundary
        assert.ok(request.init?.body instanceof FormData);
        const form = request.init.body;
        assert.equal(form.get('model'), model);
        assert.equal(form.get('size'), size);
        assert.equal(form.get('prompt'), prompt);
        assert.equal(form.get('stream'), provider === 'teamorouter' ? 'false' : null);
        const images = form.getAll(references.length === 1 ? 'image' : 'image[]') as File[];
        assert.deepEqual(await Promise.all(images.map(async file => Buffer.from(await file.arrayBuffer()))), expectedPngs);
      }
      assert.equal(new Headers(calls.at(-1)!.init?.headers).get('authorization'), null);
      assert.equal((await sharp(output).metadata()).format, 'png');
    }
    assert.ok((await fs.readFile(reference)).equals(bytes));
  } finally { globalThis.fetch = original; await fs.rm(directory, {recursive: true, force: true}); }
});

test('TeamoRouter 参数错误或切换服务在请求前停止，远端失败不自动重提并隐藏密钥', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-teamo-errors-'));
  const original = globalThis.fetch;
  const settings = profile();
  const adapter = createProductionAdapters({dataDir: directory, getSettings: () => settings, getImageKey: async () => 'fixture-teamo-key'});
  const input = {prompt: '街道', references: [], outputDir: directory};
  let calls = 0;
  try {
    globalThis.fetch = async () => { calls++; throw new Error('disconnected'); };
    await assert.rejects(adapter.imageSubmit!({...input, executionSettings: {...settings.image, size: '2K'}}), /像素/);
    const frozen = {...settings.image};
    settings.image = {...frozen, provider:'openai'};
    await assert.rejects(adapter.imageSubmit!({...input, executionSettings: frozen}), /图片服务已切换/);
    settings.image = {...imageProviderDefaults.grsai, hasKey: true};
    await assert.rejects(adapter.imageSubmit!({...input, executionSettings: frozen}), /图片服务已切换/);
    assert.equal(calls, 0);
    settings.image = {...frozen};
    await assert.rejects(adapter.imageSubmit!(input), SubmissionUnknownError);
    assert.equal(calls, 1);
    globalThis.fetch = async () => { calls++; return Response.json({error: {message: 'invalid fixture-teamo-key'}}, {status: 401}); };
    await assert.rejects(adapter.imageSubmit!(input), error => error instanceof SubmissionRejectedError && !error.message.includes('fixture-teamo-key'));
    assert.equal(calls, 2);
    globalThis.fetch = async () => Response.json({data: []});
    await assert.rejects(adapter.imageSubmit!(input), SubmissionUnknownError);
  } finally { globalThis.fetch = original; await fs.rm(directory, {recursive: true, force: true}); }
});

test('保存 TeamoRouter 设置需对应域名的密钥，参数错误不替换已保存服务与密钥', async () => {
  const settings = profile();
  settings.image = {...imageProviderDefaults.grsai, hasKey: true};
  let secret = 'fixture-old-key';
  let saved = 0;
  const store={get:async()=>secret,set:async(value:string)=>{secret=value;}};
  const runtime = {settings, options: {imageSecrets:store}, persistSettings: () => { saved++; }} as unknown as ProductionRuntime;
  const image = {...imageProviderDefaults.teamorouter,model:sunburst25};
  await assert.rejects(handleSettingsAction('settings.save', {image}, createSettingsRuntime(runtime)), /同时填写该服务的 API 密钥/);
  assert.equal(secret, 'fixture-old-key');
  assert.equal(settings.image.provider, 'grsai');
  await handleSettingsAction('settings.save', {image: {...image, apiKey: 'fixture-new-key'}}, createSettingsRuntime(runtime));
  assert.equal(settings.image.provider, 'teamorouter');
  assert.equal(settings.image.model, sunburst25);
  assert.equal(settings.image.size, 'project-2k');
  assert.equal(settings.image.hasKey, true);
  const credentials=createImageCredentials(store,settings.image);
  assert.equal(await credentials.get(imageProviderDefaults.grsai),'fixture-old-key');
  assert.equal(await credentials.get(image),'fixture-new-key');
  const savedSecret=secret;
  assert.equal(saved, 1);
  await assert.rejects(handleSettingsAction('settings.save', {image: {quality: 'max', apiKey: 'fixture-bad-key'}}, createSettingsRuntime(runtime)), /画质/);
  assert.equal(settings.image.quality, 'high');
  assert.equal(secret,savedSecret);
  assert.equal(saved, 1);
  await handleSettingsAction('settings.save', {image: {quality: 'medium', size: '1536x1024'}}, createSettingsRuntime(runtime));
  assert.equal(settings.image.quality, 'medium');
  assert.equal(settings.image.size, '1536x1024');
  assert.equal(secret,savedSecret);
  await handleSettingsAction('settings.save',{image:{provider:'grsai'}},createSettingsRuntime(runtime));
  assert.equal(settings.image.hasKey,true);
  await handleSettingsAction('settings.save',{image:{provider:'teamorouter'}},createSettingsRuntime(runtime));
  assert.equal(settings.image.size,'1536x1024');
  assert.equal(settings.image.hasKey,true);
  await assert.rejects(handleSettingsAction('settings.save',{image:{baseUrl:'https://api.teamorouter.com/another/v1',provider:'teamorouter'}},createSettingsRuntime(runtime)),/API 密钥/);
  await assert.rejects(handleSettingsAction('settings.save',{image:{baseUrl:image.baseUrl,provider:'openai',model:'fixture-image'}},createSettingsRuntime(runtime)),/API 密钥/);
  assert.equal(secret,savedSecret);
  assert.doesNotMatch(JSON.stringify(settings),/fixture-(old|new)-key/);
});

test('图片服务设置在重启后恢复各自地址和密钥状态，不返回密钥正文',async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'studio-image-key-restart-'));
  let secret='fixture-legacy-key';
  const imageSecrets={get:async()=>secret,set:async(value:string)=>{secret=value;}};
  const seeded=profile();
  const original={...imageProviderDefaults.grsai,baseUrl:'https://grsai.fixture.invalid/custom',hasKey:true};
  seeded.image=original;
  const store=new Store(path.join(directory,'production'));
  store.put('settings','main',seeded);
  store.close();
  const open=()=>createProductionService({dataDir:directory,ffmpeg:'',ffprobe:'',imageSecrets,wechatSecrets:{get:async()=>undefined,set:async()=>{}},
    core:{call:async()=>({}),runProduction:async()=>{throw Error('Unexpected model call');}},emit(){},
    createWechat:()=>({login:async()=>({url:'',qrCode:'',imageDataUrl:''}),checkLogin:async()=>({connected:false,detail:''}),start(){},stop(){},status:()=>({connected:false,detail:''})}),
  });
  let service=await open();
  t.after(async()=>{service.close();await fs.rm(directory,{recursive:true,force:true});});
  const read=()=>service.dispatch({action:'settings.get',payload:{}}) as Promise<ProductionSettings>;
  const save=(image:Record<string,string>)=>service.dispatch({action:'settings.save',payload:{image}}) as Promise<ProductionSettings>;
  assert.equal((await read()).image.hasKey,true);
  await save({provider:'teamorouter',apiKey:'fixture-other-key'});
  await save({model:'gpt-image-2.6-sunburst'});
  service.close();
  service=await open();
  const settings=await read();
  assert.equal(settings.image.provider,'teamorouter');
  assert.equal(settings.image.model,'gpt-image-2.6-sunburst');
  assert.equal(settings.imageProfiles?.grsai?.baseUrl,original.baseUrl);
  assert.equal(settings.imageCredentialScopes?.length,2);
  assert.doesNotMatch(JSON.stringify(settings),/fixture-(legacy|other)-key/);
  assert.equal((await save({provider:'grsai'})).image.hasKey,true);
  assert.equal((await read()).image.baseUrl,original.baseUrl);
  const restored=await save({provider:'teamorouter'});
  assert.equal(restored.image.hasKey,true);
  assert.equal(restored.image.model,'gpt-image-2.6-sunburst');
});
