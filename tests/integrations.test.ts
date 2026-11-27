import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { createProductionAdapters, parseCliJson, resolveDreaminaCli, SubmissionNotStartedError, SubmissionUnknownError } from '../src/main/production/adapters';
import { createWechatBridge, encryptWechatMedia, decryptWechatMedia } from '../src/main/production/wechat';
import type { ProductionSettings } from '../src/shared/production-types';
function settings(): ProductionSettings { return { image: { baseUrl: 'https://images.example/v1', model: 'gpt-image-2.5-sunburst', hasKey: true, quality: 'auto', size: 'auto' }, video: { cliPath: '', model: 'seedance2.5', resolution: '480p', ratio: '16:9' }, wechat: { enabled: true, connected: false, baseUrl: 'https://ilinkai.weixin.qq.com' }, movieSearchUrl: '' }; }
test('CLI output parser accepts actual success JSON after download URL progress lines', () => {
    const result = parseCliJson('download video 1 URL: https://video.example/\n{\n"submit_id":"example-id","gen_status":"success","result_json":{"videos":[{"path":"/tmp/example.mp4","duration":4.042}]}\n}\n');
    assert.equal(result.gen_status, 'success');
    assert.equal(result.result_json.videos[0].duration, 4.042);
    assert.throws(() => parseCliJson('not a JSON result'));
});
test('Dreamina CLI discovery is portable and falls back from a stale absolute path', async () => {
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'studio-dreamina-discovery-'));
  const home=path.join(directory,'home');
  const executable=path.join(home,'.local','bin','dreamina');
  const configured=path.join(directory,'Configured Dreamina');
  await fs.mkdir(path.dirname(executable),{recursive:true});
  await fs.writeFile(executable,'#!/bin/sh\nexit 0\n',{mode:0o700});
  await fs.writeFile(configured,'#!/bin/sh\nexit 0\n',{mode:0o700});
  try {
    assert.equal(await resolveDreaminaCli(configured,{home,pathValue:'',bundled:executable}),configured);
    assert.equal(await resolveDreaminaCli('',{home,pathValue:'',bundled:executable}),executable);
    assert.equal(await resolveDreaminaCli('',{home,pathValue:''}),executable);
    assert.equal(await resolveDreaminaCli('/Users/old-machine/.local/bin/dreamina',{home,pathValue:''}),executable);
  } finally {
    await fs.rm(directory,{recursive:true,force:true});
  }
});
test('Dreamina images use the selected model and ordered references, then retrieve the same task', async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'studio-dreamina-image-'));
  t.after(()=>fs.rm(directory,{recursive:true,force:true}));
  const cli=path.join(directory,'dreamina'),trace=path.join(directory,'calls.jsonl'),outputDir=path.join(directory,'task');
  const bytes=await sharp({create:{width:16,height:16,channels:3,background:'#abc'}}).png().toBuffer();
  const references=[path.join(directory,'space and,comma.png'),path.join(directory,'second.png')];
  for(const filename of references)await fs.writeFile(filename,bytes);
  await fs.writeFile(cli,`#!${process.execPath}
const fs=require('node:fs'),path=require('node:path'),args=process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(trace)},JSON.stringify(args)+'\\n');
if(args.includes('-h')){console.log('--model_version 3.0 4.0 5.0 5.0Pro --images');process.exit(0)}
if(args[0]==='query_result'){
  const id=args.find(arg=>arg.startsWith('--submit_id=')).slice(12);
  const folder=args.find(arg=>arg.startsWith('--download_dir=')).slice(15);
  if(id==='no-file'){console.log(JSON.stringify({submit_id:id,gen_status:'success'}));process.exit(0)}
  fs.writeFileSync(path.join(folder,'generated.png'),Buffer.from(${JSON.stringify(bytes.toString('base64'))},'base64'));
  console.log(JSON.stringify({submit_id:id,gen_status:'success'}));process.exit(0);
}
if(args.includes('--prompt=missing receipt')){process.exit(1)}
console.log(JSON.stringify({data:{submit_id:'image-task',gen_status:'querying'}}));
process.exit(args[0]==='image2image'?1:0);
`,{mode:0o700});
  const config=settings();
  config.image={provider:'dreamina',baseUrl:'',model:'5.0Pro',size:'1.5k',quality:'auto',hasKey:false};
  const adapters=createProductionAdapters({dataDir:directory,dreamina:cli,getSettings:()=>config,getImageKey:async()=>{throw Error('CLI must not read API keys')}});
  const probe=await adapters.imageProbe!();
  assert.equal(probe.ready,true,probe.detail);
  assert.match(probe.detail,/即梦图片生成可用/);
  const input={prompt:'fixture prompt',references,outputDir,executionSettings:{...config.image,aspectRatio:'9:16' as const}};
  const submitted=await adapters.imageSubmit!(input);
  assert.deepEqual(submitted,{status:'pending',remoteId:'image-task'});
  assert.equal((await adapters.imageQuery!('no-file',outputDir,undefined,input.executionSettings)).status,'pending');
  config.image={...config.image,provider:'openai'};
  const result=await adapters.imageQuery!('image-task',outputDir,undefined,input.executionSettings);
  assert.equal(result.status,'completed');
  assert.equal((await sharp(result.filePath!).metadata()).format,'png');
  const textInput={...input,references:[],executionSettings:{...input.executionSettings,model:'3.0',size:'1k'}};
  await adapters.imageSubmit!(textInput);
  await assert.rejects(adapters.imageSubmit!({...textInput,references}),SubmissionNotStartedError);
  await assert.rejects(adapters.imageSubmit!({...textInput,prompt:'missing receipt'}),SubmissionUnknownError);
  const calls=(await fs.readFile(trace,'utf8')).trim().split('\n').map(line=>JSON.parse(line) as string[]);
  assert.ok(calls.some(args=>args[0]==='image2image'&&args[1]==='--prompt=fixture prompt'&&args.includes('--model_version=5.0Pro')&&args.includes('--resolution_type=1.5k')&&args.includes('--ratio=9:16')&&args.includes(`--images="${references[0]}"`)&&args.includes(`--images=${references[1]}`)));
  assert.ok(calls.some(args=>args[0]==='text2image'&&args.includes('--model_version=3.0')&&args.every(arg=>!arg.startsWith('--images='))));
});
test('Seedream 5.5 uses the canvas CLI, proves login, uploads ordered refs and retrieves a resource',async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'studio-dreamina-canvas-'));
  t.after(()=>fs.rm(directory,{recursive:true,force:true}));
  const cli=path.join(directory,'dreamina-canvas'),trace=path.join(directory,'canvas-calls.jsonl'),outputDir=path.join(directory,'task');
  const png=await sharp({create:{width:16,height:16,channels:3,background:'#abc'}}).png().toBuffer();
  const references=[path.join(directory,'first.png'),path.join(directory,'second.png')];
  for(const filename of references)await fs.writeFile(filename,png);
  await fs.writeFile(cli,`#!${process.execPath}
const fs=require('node:fs'),args=process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(trace)},JSON.stringify(args)+'\\n');
const command=args.filter(arg=>!arg.startsWith('--format')&&arg!=='json'&&arg!=='--non-interactive');
if(command[0]==='model'&&command[1]==='find'){console.log(JSON.stringify({ok:true,data:{items:[{model:'seedream_5.5',displayName:'Seedream 5.5'}]}}));process.exit(0)}
if(command[0]==='auth'&&command[1]==='login'){console.log(JSON.stringify({ok:true,data:{status:'pending',challenge:{deviceCode:'canvas-device',userCode:'ABCD-EFGH',verificationUri:'https://dreamina.example/device',verificationUriComplete:'https://dreamina.example/device?code=ABCD-EFGH'}}}));process.exit(0)}
if(command[0]==='auth'&&command[1]==='wait'){console.log(JSON.stringify({ok:true,data:{status:'authorized',state:{loggedIn:true}}}));process.exit(0)}
if(command[0]==='auth'&&command[1]==='account'){console.log(JSON.stringify({ok:true,data:{userId:'fixture',loggedIn:true}}));process.exit(0)}
if(command[0]==='canvas'){console.log(JSON.stringify({ok:true,data:{currentCanvas:{canvas:{projectId:'7fd8765c-f6c8-4b33-8223-bcd74918154b'}}}}));process.exit(0)}
if(command[0]==='resource'&&command[1]==='upload'){const file=command.find(arg=>arg.startsWith('--file='));const index=file.includes('second')?2:1;console.log(JSON.stringify({ok:true,data:{resourceId:'resource-upload-'+index}}));process.exit(0)}
if(command[0]==='node'&&command[1]==='create'){
  if(command.some(arg=>arg.includes('unknown-canvas')))process.exit(1);
  if(command.some(arg=>arg.includes('approval-canvas'))){console.log(JSON.stringify({ok:false,error:{code:40018,message:'approval required'},creditConfirmation:{minimumCreditCeiling:260}}));process.exit(10)}
  console.log(JSON.stringify({ok:true,data:{submission:{submitId:'canvas-submit',state:'ACCEPTED'}}}));process.exit(0)
}
if(command[0]==='operation'&&command[1]==='status'){console.log(JSON.stringify({ok:true,data:{operationRef:'canvas-submit',state:'completed',resources:[{resourceId:'resource-output',state:'succeeded'}]}}));process.exit(0)}
if(command[0]==='resource'&&command[1]==='download'){const out=command.find(arg=>arg.startsWith('--output=')).slice(9);fs.writeFileSync(out,Buffer.from(${JSON.stringify(png.toString('base64'))},'base64'));console.log(JSON.stringify({ok:true,data:{}}));process.exit(0)}
console.error('unexpected '+command.join(' '));process.exit(2);
`,{mode:0o700});
  const config=settings();
  const projectId='7fd8765c-f6c8-4b33-8223-bcd74918154b';
  config.image={provider:'dreamina',baseUrl:'',model:'5.5',size:'1.5k',quality:'auto',hasKey:false,dreaminaCanvasCliPath:cli,dreaminaCreditCeiling:120};
  const adapters=createProductionAdapters({dataDir:directory,dreamina:cli,getSettings:()=>config,getImageKey:async()=>undefined});
  const login=await adapters.imageLogin!();
  assert.deepEqual(login,{detail:'请打开即梦官方授权页，输入授权码 ABCD-EFGH 并确认登录',url:'https://dreamina.example/device?code=ABCD-EFGH',deviceCode:'canvas-device',userCode:'ABCD-EFGH'});
  assert.deepEqual(await adapters.imageLoginWait!('canvas-device'),{connected:true,detail:'新版即梦画布授权成功，账号可用'});
  const executionSettings={...config.image,aspectRatio:'9:16' as const,dreaminaCanvasProjectId:projectId,dreaminaCanvasTitle:'水池',dreaminaCanvasCliPath:cli,dreaminaCreditCeiling:120};
  const submitted=await adapters.imageSubmit!({prompt:'雨后的水池全景',references,outputDir,executionSettings});
  assert.deepEqual(submitted,{status:'pending',remoteId:'canvas-submit'});
  await assert.rejects(adapters.imageSubmit!({prompt:'雨后的水池全景',references,outputDir,executionSettings:{...executionSettings,dreaminaCreditCeiling:0}}),/单张积分上限/);
  const result=await adapters.imageQuery!('canvas-submit',outputDir,undefined,executionSettings);
  assert.equal(result.status,'completed');assert.equal((await sharp(result.filePath!).metadata()).format,'png');
  const calls=(await fs.readFile(trace,'utf8')).trim().split('\n').map(line=>JSON.parse(line) as string[]);
  const created=calls.find(args=>args.includes('node')&&args.includes('create')&&args.includes('image'))!;
  assert.ok(created.includes('--mode=i2i'));
  assert.ok(created.includes('--model=seedream_5.5'));
  assert.ok(created.includes('--resolution=1.5K'));
  assert.ok(created.includes('--credit-ceiling=120'));
  assert.ok(created.includes('--ref=res:resource-upload-1'));
  assert.ok(created.includes('--ref=res:resource-upload-2'));
  const probe=await adapters.imageProbe!();assert.equal(probe.ready,true,probe.detail);
  const unknown=await adapters.imageSubmit!({prompt:'unknown-canvas',references:[],outputDir,executionSettings}).catch(error=>error);
  assert.ok(unknown instanceof SubmissionUnknownError);assert.match((unknown as SubmissionUnknownError&{remoteId:string}).remoteId,/^[0-9a-f-]{36}$/);
  await assert.rejects(adapters.imageSubmit!({prompt:'approval-canvas',references:[],outputDir,executionSettings}),/260 积分/);
});
test('image creation and editing use separate endpoints, preserve edits and validate actual pixels', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-image-adapter-'));
    const original = globalThis.fetch;
    const requests: {
        url: string;
        init?: RequestInit;
    }[] = [];
    const bytes = await sharp({ create: { width: 16, height: 16, channels: 3, background: '#ff0000' } }).png().toBuffer();
    globalThis.fetch = async (input, init) => { requests.push({ url: String(input), init }); return Response.json({ data: [{ b64_json: bytes.toString('base64') }] }); };
    try {
        const profile = settings();
        const adapter = createProductionAdapters({ dataDir: directory, getSettings: () => profile, getImageKey: async () => 'test-image-key' });
        const first = await adapter.imageGenerate({ prompt: '角色原图', references: [], outputDir: directory });
        const second = await adapter.imageGenerate({ prompt: '外套改灰色，保持脸部', references: [first], outputDir: directory });
        assert.notEqual(first, second);
        assert.equal((await sharp(first).metadata()).width, 16);
        assert.equal(requests[0].url, 'https://images.example/v1/images/generations');
        assert.equal(requests[1].url, 'https://images.example/v1/images/edits');
        assert.ok(requests[1].init?.body instanceof FormData);
        assert.equal((requests[1].init.body as FormData).get('prompt'), '外套改灰色，保持脸部');
        assert.equal(await fs.readFile(first).then(result => result.equals(bytes)), true);
        globalThis.fetch = async () => Response.json({ data: [{ b64_json: Buffer.from('fake image').toString('base64') }] });
        await assert.rejects(adapter.imageGenerate({ prompt: 'x', references: [], outputDir: directory }));
        globalThis.fetch = async () => Response.json({ error: { message: 'bad test-image-key' } }, { status: 401 });
        await assert.rejects(adapter.imageGenerate({ prompt: 'x', references: [], outputDir: directory }), error => !(error as Error).message.includes('test-image-key'));
    }
    finally {
        globalThis.fetch = original;
        await fs.rm(directory, { recursive: true, force: true });
    }
});
test('video adapter preserves the original task through generating, unknown, and download waits', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-video-adapter-'));
    const executable = path.join(directory, 'dreamina');
    const record = path.join(directory, 'args.jsonl');
    const queryPhase = path.join(directory, 'query-phase');
    const reference = path.join(directory, 'reference.png');
    await fs.writeFile(reference, 'reference');
    await fs.writeFile(executable, `#!/usr/bin/env node
const fs=require('node:fs');const path=require('node:path');const args=process.argv.slice(2);
if(args.includes('-h')){console.log('models seedance2.5; --ratio --duration');process.exit(0)}
fs.appendFileSync(${JSON.stringify(record)},JSON.stringify(args)+'\\n');
if(args[0]==='multimodal2video'){console.log(JSON.stringify({submit_id:'existing-task',gen_status:'querying',credit_count:48}));process.exit(1)}
if(args[0]==='query_result'){
  const phase=fs.readFileSync(${JSON.stringify(queryPhase)},'utf8');
  const folder=args[args.indexOf('--download_dir')+1];
  const output=path.join(folder,'existing-task_video_1.mp4');
  if(phase==='unreadable'){console.log('unexpected CLI output');process.exit(0)}
  const data={submit_id:phase==='mismatched'?'another-task':'existing-task'};
  if(phase!=='missing')data.gen_status={unknown:'new-provider-status',generating:'generating',failed:'fail'}[phase]||'success';
  if(phase==='failed')data.fail_reason='fixture failure';
  if(phase==='completed'){
    fs.writeFileSync(output,Buffer.alloc(32));
    console.log('download video 1 URL: https://example/video');
    data.result_json={videos:[{path:output,duration:4.042}]};
  }
  console.log(JSON.stringify({data}));
  if(phase==='waiting-download')process.exit(1);
}
`, { mode: 0o700 });
    try {
        const profile = settings();
        profile.video.cliPath = executable;
        const adapter = createProductionAdapters({ dataDir: directory, getSettings: () => profile, getImageKey: async () => undefined });
        const prompt = 'rain; $(touch do-not-create)';
        await assert.rejects(adapter.videoSubmit({ prompt, images: [], duration: 4, outputDir: directory }), /至少需要一张实际参考图/);
        const submitted = await adapter.videoSubmit({ prompt, images: [reference], duration: 4, outputDir: directory });
        assert.equal(submitted.remoteId, 'existing-task');
        assert.equal(submitted.status, 'pending');
        assert.match(submitted.error || '', /排队或生成/);
        const readCalls = async () => (await fs.readFile(record, 'utf8')).trim().split('\n').map(line => JSON.parse(line) as string[]);
        const [args] = await readCalls();
        assert.equal(args[args.indexOf('--prompt') + 1], prompt);
        assert.equal(args[args.indexOf('--model_version') + 1], 'seedance2.5');
        assert.equal(args[args.indexOf('--poll') + 1], '0');
        const query = async (phase: string) => {
            await fs.writeFile(queryPhase, phase);
            return adapter.videoQuery(submitted.remoteId, directory);
        };
        for (const [phase, message] of [
            ['generating', /排队或生成/], ['unknown', /状态待核实/], ['missing', /状态待核实/],
            ['unreadable', /状态待核实/], ['mismatched', /状态待核实/], ['waiting-download', /等待下载/],
        ] as const) {
            const pending = await query(phase);
            assert.equal(pending.remoteId, submitted.remoteId, phase);
            assert.equal(pending.status, 'pending', phase);
            assert.equal(pending.filePath, undefined, phase);
            assert.match(pending.error || '', message, phase);
        }
        const result = await query('completed');
        assert.equal(result.status, 'completed');
        assert.equal(result.remoteId, submitted.remoteId);
        assert.equal(result.filePath, path.join(await fs.realpath(directory), 'outputs', 'existing-task_video_1.mp4'));
        assert.equal(result.error, undefined);
        assert.deepEqual(await query('failed'), { status: 'failed', remoteId: submitted.remoteId, error: 'fixture failure' });
        const calls = await readCalls();
        assert.equal(calls.filter(call => call[0] === 'multimodal2video').length, 1);
        assert.deepEqual(calls.slice(1).map(call => call.slice(0, 3)), Array.from({ length: 8 }, () => ['query_result', '--submit_id', submitted.remoteId]));
        profile.video.model = 'unsupported-model';
        await assert.rejects(adapter.videoSubmit({ prompt, images: [reference], duration: 4, outputDir: directory }), /不支持模型/);
        profile.video.model = 'seedance2.5';
        await fs.writeFile(executable, '#!/usr/bin/env node\nif(process.argv.includes("-h"))console.log("seedance2.5");else console.log("missing result");', { mode: 0o700 });
        await assert.rejects(adapter.videoSubmit({ prompt, images: [reference], duration: 4, outputDir: directory }), SubmissionUnknownError);
    }
    finally {
        await fs.rm(directory, { recursive: true, force: true });
    }
});
test('wechat AES media encryption roundtrips PKCS7 padding', () => {
    const key = Buffer.alloc(16, 7);
    const raw = Buffer.from('preview media');
    const cipher = encryptWechatMedia(raw, key);
    assert.equal(cipher.length % 16, 0);
    assert.equal(decryptWechatMedia(cipher, key).toString(), 'preview media');
});
test('wechat binds one owner, sends encrypted preview and deduplicates task delivery', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-wechat-'));
    const filename = path.join(directory, 'preview.png');
    await fs.writeFile(filename, 'preview-bytes');
    const original = globalThis.fetch;
    let saved: string | undefined;
    let handled = 0;
    const sent: any[] = [];
    let capturedUpload: Buffer | undefined;
    let uploadCount = 0;
    let aesKey = '';
    globalThis.fetch = async (input, init) => {
        const url = String(input);
        const body = init?.body && typeof init.body === 'string' ? JSON.parse(init.body) : {};
        if (url.includes('get_bot_qrcode'))
            return Response.json({ qrcode: 'test-qr', qrcode_img_content: 'https://example/qr' });
        if (url.includes('get_qrcode_status'))
            return Response.json({ status: 'confirmed', bot_token: 'test-token', ilink_user_id: 'owner', baseurl: 'https://ilinkai.weixin.qq.com' });
        if (url.includes('getupdates'))
            return Response.json({ ret: 0, msgs: [{ message_id: '9000000000000000001', from_user_id: 'foreign', message_type: 1, item_list: [{ text_item: { text: 'ignore' } }] }, { message_id: '9000000000000000002', from_user_id: 'owner', message_type: 1, context_token: 'conversation-context', item_list: [{ text_item: { text: '查看角色' } }] }], get_updates_buf: 'next-cursor' });
        if (url.includes('getuploadurl')) {
            aesKey = body.aeskey;
            return Response.json({ upload_full_url: 'https://novac2c.cdn.weixin.qq.com/upload' });
        }
        if (url.includes('/upload')) {
            capturedUpload = Buffer.from(init?.body as Uint8Array);
            return new Response('', { headers: { 'x-encrypted-param': 'encrypted-download-param-' + (++uploadCount) } });
        }
        if (url.includes('sendmessage')) {
            sent.push(body.msg);
            return Response.json({ ret: 0, message_id: String(sent.length) });
        }
        throw new Error('Unexpected mock endpoint ' + url);
    };
    const bridge = createWechatBridge({ dataDir: directory, getSettings: settings, secrets: { get: async () => saved, set: async (value) => { saved = value; } }, onMessage: async () => { handled++; return { text: '角色预览', files: [filename], projectId: 'project', assetId: 'hero' }; } });
    try {
        await bridge.login();
        await bridge.checkLogin('test-qr');
        for (let index = 0; index < 200 && sent.length < 2; index++)
            await new Promise(resolve => setTimeout(resolve, 10));
        assert.equal(handled, 1);
        assert.equal(sent.length, 2);
        assert.equal(sent[0].to_user_id, 'owner');
        assert.equal(sent[0].context_token, 'conversation-context');
        assert.equal(sent[1].item_list[0].type, 2);
        assert.equal(decryptWechatMedia(capturedUpload!, Buffer.from(aesKey, 'hex')).toString(), 'preview-bytes');
        assert.equal(JSON.parse(saved!).contexts['media:encrypted-download-param-1'].assetId, 'hero');
        assert.equal((await bridge.checkLogin('test-qr')).connected, true);
        assert.equal(JSON.parse(saved!).contexts['media:encrypted-download-param-1'].assetId, 'hero');
        assert.equal(JSON.parse(saved!).contexts[sent[1].client_id].assetId, 'hero');
        await assert.rejects(bridge.sendTo!('foreign', { text: 'bad' }));
        await bridge.sendTo!('owner', { text: '完成', deliveryId: 'task-1' });
        await bridge.sendTo!('owner', { text: '完成', deliveryId: 'task-1' });
        for (let index = 0; index < 100 && sent.length < 3; index++) await new Promise(resolve => setTimeout(resolve, 10));
        assert.equal(sent.length, 3);
        await bridge.sendTo!('owner', {text:'版本对比',projectId:'project',assetId:'hero',files:[filename,filename],fileContexts:[{revisionId:'old-version'},{revisionId:'new-version'}]});
        for (let index = 0; index < 100 && sent.length < 6; index++) await new Promise(resolve => setTimeout(resolve, 10));
        const contexts=JSON.parse(saved!).contexts;
        assert.equal(contexts['media:encrypted-download-param-2'].revisionId,'old-version');
        assert.equal(contexts['media:encrypted-download-param-3'].revisionId,'new-version');
        assert.equal(sent[3].item_list[0].text_item.text, '版本对比');
        assert.equal(sent.length, 6);
        assert.ok(!sent.some(message => /\[项目:|素材:hero|版本:(?:old|new)-version/.test(message.item_list[0].text_item?.text || '')));
        assert.ok(saved?.includes('next-cursor'));
        bridge.stop();
    }
    finally {
        bridge.stop();
        globalThis.fetch = original;
        await fs.rm(directory, { recursive: true, force: true });
    }
});
test('wechat restores quoted image context without server message IDs and rejects unresolved quotes', async () => {
    const original = globalThis.fetch;
    let saved: string | undefined;
    const received: any[] = [];
    const sent: any[] = [];
    let polls = 0;
    globalThis.fetch = async (input, init) => {
        const url = String(input);
        const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
        if (url.includes('get_qrcode_status'))
            return Response.json({ status: 'confirmed', bot_token: 'test-token', ilink_user_id: 'owner' });
        if (url.includes('getupdates')) {
            polls++;
            return Response.json({ ret: 0, msgs: polls === 1 ? [{ message_id: 'first', from_user_id: 'owner', message_type: 1, context_token: 'context', item_list: [{ text_item: { text: '查看角色' } }] }] : polls === 2 ? [{ message_id: 'second', from_user_id: 'owner', message_type: 1, context_token: 'context', item_list: [{ text_item: { text: '修改外套' }, ref_msg: { message_item: { image_item: { media: { encrypt_query_param: 'known-picture' } } } } }] }, { message_id: 'third', from_user_id: 'owner', message_type: 1, context_token: 'context', item_list: [{ text_item: { text: '修改它' }, ref_msg: { svr_id: 'unresolved' } }] }] : [], get_updates_buf: 'cursor-' + polls });
        }
        if (url.includes('sendmessage')) {
            sent.push(body.msg);
            return Response.json({ ret: 0 });
        }
        throw new Error('unexpected mock');
    };
    const bridge = createWechatBridge({ dataDir: '/unused', getSettings: settings, secrets: { get: async () => saved, set: async (value) => { saved = value; } }, onMessage: async (message) => { received.push(message); return { text: '预览', projectId: 'project-1', assetId: 'hero', revisionId: 'version-2' }; } });
    try {
        await bridge.checkLogin('qr');
        for (let index = 0; index < 100 && sent.length < 1; index++)
            await new Promise(resolve => setTimeout(resolve, 10));
        const persisted = JSON.parse(saved!);
        persisted.contexts['media:known-picture'] = { text: '预览', projectId: 'project-1', assetId: 'hero', revisionId: 'version-2' };
        bridge.stop();
        saved = JSON.stringify(persisted);
        const restarted = createWechatBridge({ dataDir: '/unused', getSettings: settings, secrets: { get: async () => saved, set: async (value) => { saved = value; } }, onMessage: async (message) => { received.push(message); return { text: '修改已接收' }; } });
        restarted.start();
        for (let index = 0; index < 200 && sent.length < 3; index++)
            await new Promise(resolve => setTimeout(resolve, 10));
        restarted.stop();
        assert.equal(received.length, 2);
        assert.equal(received[1].replyContext.assetId, 'hero');
        assert.equal(received[1].replyContext.revisionId, 'version-2');
        assert.equal(sent[0].item_list[0].text_item.text, '预览');
        assert.match(sent[2].item_list[0].text_item.text, /无法准确定位/);
    }
    finally {
        bridge.stop();
        globalThis.fetch = original;
    }
});

test('wechat receives encrypted user files, quoted files and text without exposing internal IDs', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-wechat-inbound-'));
    const original = globalThis.fetch;
    const key = Buffer.alloc(16, 9);
    const document = Buffer.from('document bytes');
    const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]);
    const media = (parameter: string, raw = false) => ({ encrypt_query_param: parameter, aes_key: raw ? key.toString('base64') : Buffer.from(key.toString('hex')).toString('base64') });
    const inputMessages = [
        { message_id: 'doc', item_list: [{ type: 1, text_item: { text: '用这个剧本创建项目' } }, { type: 4, msg_id: 'doc-item', file_item: { file_name: '../../剧本.docx', len: String(document.length), media: media('doc') } }] },
        { message_id: 'quoted-doc', item_list: [{ type: 1, text_item: { text: '用引用的剧本', }, ref_msg: { svr_id: 'external-document', message_item: { type: 4, file_item: { file_name: 'C:\\private\\引用剧本.docx', len: String(document.length), media: media('quoted') } } } }] },
        { message_id: 'quoted-text', item_list: [{ type: 1, text_item: { text: '扩写这段' }, ref_msg: { svr_id: 'external-text', message_item: { type: 1, text_item: { text: '雨夜里，一个女孩走进车站。' } } } }] },
        { message_id: 'cached-doc', item_list: [{ type: 1, text_item: { text: '继续用刚才的文件' }, ref_msg: { svr_id: 'doc-item' } }] },
        { message_id: 'image', item_list: [{ type: 2, image_item: { media: media('image', true) } }] },
        { message_id: 'image-hex', item_list: [{ type: 2, image_item: { aeskey: key.toString('hex'), media: { encrypt_query_param: 'image' } } }] },
        { message_id: 'old-bot', item_list: [{ type: 1, text_item: { text: '改外套' }, ref_msg: { title: '[项目:legacy-project 素材:hero 版本:v1]' } }] },
    ];
    let saved = JSON.stringify({ ownerId: 'owner', token: 'token', baseUrl: 'https://ilinkai.weixin.qq.com', cursor: '', seen: [], contexts: { '[项目:legacy-project 素材:hero 版本:v1]': { text: '旧预览', projectId: 'legacy-project', assetId: 'hero', revisionId: 'v1' } } });
    const received: any[] = [];
    const sent: any[] = [];
    const downloads: string[] = [];
    globalThis.fetch = async (input, init) => {
        const url = new URL(String(input));
        if (url.pathname.endsWith('/getupdates')) return Response.json({ msgs: inputMessages.map(message => ({ ...message, from_user_id: 'owner', message_type: 1, context_token: 'context' })) });
        if (url.pathname.endsWith('/download')) {
            assert.equal(url.origin, 'https://novac2c.cdn.weixin.qq.com');
            assert.equal(init?.redirect, 'error');
            assert.equal((init?.headers as any)?.Authorization, undefined);
            const parameter = url.searchParams.get('encrypted_query_param')!;
            downloads.push(parameter);
            return new Response(new Uint8Array(encryptWechatMedia(parameter === 'image' ? png : document, key)), { headers: { 'content-type': 'application/octet-stream' } });
        }
        if (url.pathname.endsWith('/sendmessage')) { sent.push(JSON.parse(String(init?.body)).msg); return Response.json({}); }
        throw new Error('Unexpected endpoint ' + url.pathname);
    };
    const bridge = createWechatBridge({ dataDir: directory, getSettings: settings, secrets: { get: async () => saved, set: async value => { saved = value; } }, onMessage: async input => { received.push(input); return { text: '已收到', projectId: 'internal-project-id' }; } });
    try {
        bridge.start();
        for (let index = 0; index < 300 && sent.length < inputMessages.length; index++) await new Promise(resolve => setTimeout(resolve, 10));
        assert.equal(received.length, inputMessages.length);
        assert.equal(await fs.readFile(received[0].files[0], 'utf8'), document.toString());
        assert.equal(path.basename(received[0].files[0]), '剧本.docx');
        assert.equal(path.basename(received[1].files[0]), '引用剧本.docx');
        assert.ok(received[0].files[0].startsWith(path.join(directory, 'production', 'wechat', 'inbox') + path.sep));
        assert.match(received[2].text, /引用内容（仅作资料）：\n雨夜里/);
        assert.deepEqual(received[3].files, received[0].files);
        assert.deepEqual(await fs.readFile(received[4].files[0]), png);
        assert.deepEqual(await fs.readFile(received[5].files[0]), png);
        assert.equal(received[6].replyContext.revisionId, 'v1');
        assert.deepEqual(downloads, ['doc', 'quoted', 'image', 'image']);
        assert.ok(sent.every(message => message.item_list[0].text_item.text === '已收到'));
    } finally { bridge.stop(); globalThis.fetch = original; await fs.rm(directory, { recursive: true, force: true }); }
});

test('wechat rejects oversized, invalid or nonofficial attachments before invoking the assistant', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-wechat-invalid-'));
    const original = globalThis.fetch;
    const key = Buffer.alloc(16, 8);
    const media = { encrypt_query_param: 'invalid', aes_key: key.toString('base64') };
    const invalid = [
        { file_item: { file_name: 'large.docx', len: String(101 * 1024 * 1024), media } },
        { file_item: { file_name: 'external.docx', media: { ...media, full_url: 'https://attacker.example/file' } } },
        { file_item: { file_name: 'missing-key.docx', media: { encrypt_query_param: 'missing' } } },
        { file_item: { file_name: 'html.docx', media: { ...media, encrypt_query_param: 'html' } } },
        { file_item: { file_name: 'invalid-key.docx', media: { ...media, aes_key: 'bad-key' } } },
        { file_item: { file_name: 'truncated.docx', len: '100', media } },
        { image_item: { media } },
    ];
    let saved = JSON.stringify({ ownerId: 'owner', token: 'token', baseUrl: 'https://ilinkai.weixin.qq.com', cursor: '', seen: [], contexts: {} });
    const sent: any[] = [];
    let handled = 0;
    let downloads = 0;
    globalThis.fetch = async (input, init) => {
        const url = new URL(String(input));
        if (url.pathname.endsWith('/getupdates')) return Response.json({ msgs: invalid.map((item, index) => ({ message_id: String(index), from_user_id: 'owner', message_type: 1, context_token: 'context', item_list: [item] })) });
        if (url.pathname.endsWith('/download')) {
            downloads++;
            if (url.searchParams.get('encrypted_query_param') === 'html') return new Response('<html>expired</html>', { headers: { 'content-type': 'text/html' } });
            return new Response(new Uint8Array(encryptWechatMedia(Buffer.from('bad image'), key)));
        }
        if (url.pathname.endsWith('/sendmessage')) { sent.push(JSON.parse(String(init?.body)).msg); return Response.json({}); }
        throw new Error('Unexpected nonofficial fetch');
    };
    const bridge = createWechatBridge({ dataDir: directory, getSettings: settings, secrets: { get: async () => saved, set: async value => { saved = value; } }, onMessage: async () => { handled++; return { text: 'unexpected' }; } });
    try {
        bridge.start();
        for (let index = 0; index < 300 && sent.length < invalid.length; index++) await new Promise(resolve => setTimeout(resolve, 10));
        assert.equal(sent.length, invalid.length);
        assert.equal(handled, 0);
        assert.equal(downloads, 3);
        assert.match(sent[0].item_list[0].text_item.text, /100 MB/);
        assert.match(sent[3].item_list[0].text_item.text, /错误页面/);
        assert.match(sent[5].item_list[0].text_item.text, /不完整/);
        assert.match(sent[6].item_list[0].text_item.text, /图片格式无效/);
    } finally { bridge.stop(); globalThis.fetch = original; await fs.rm(directory, { recursive: true, force: true }); }
});

test('wechat keeps receiving a burst while outbound delivery fails and restores the durable queue', async () => {
    const original = globalThis.fetch;
    let saved = JSON.stringify({ ownerId: 'owner', token: 'token', baseUrl: 'https://ilinkai.weixin.qq.com', cursor: '', seen: [], contexts: {} });
    const received: string[] = [];
    const delivered: string[] = [];
    let failing = true;
    let polls = 0;
    globalThis.fetch = async (input, init) => {
        const url = String(input);
        if (url.includes('getupdates')) {
            polls++;
            return Response.json({ msgs: polls === 1 ? ['第一条', '再补充一句', '暂停'].map((text, index) => ({ message_id: 'burst-' + index, from_user_id: 'owner', message_type: 1, context_token: 'context', item_list: [{ type: 1, text_item: { text } }] })) : [], get_updates_buf: 'received-' + polls });
        }
        if (url.includes('sendmessage')) {
            if (failing) throw new Error('mock outgoing unavailable');
            delivered.push(JSON.parse(String(init?.body)).msg.item_list[0].text_item.text);
            return Response.json({});
        }
        throw new Error('Unexpected endpoint');
    };
    const options = { dataDir: '/unused', getSettings: settings, secrets: { get: async () => saved, set: async (value: string) => { saved = value; } }, onMessage: async (message: { text: string }) => { received.push(message.text); return { text: '收到：' + message.text }; } };
    const bridge = createWechatBridge(options);
    let restarted: ReturnType<typeof createWechatBridge> | undefined;
    try {
        bridge.start();
        for (let index = 0; index < 100 && received.length < 3; index++) await new Promise(resolve => setTimeout(resolve, 10));
        assert.deepEqual(received, ['第一条', '再补充一句', '暂停']);
        const persisted = JSON.parse(saved);
        assert.equal((persisted.outbox ? 1 : 0) + persisted.pendingReplies.length, 3);
        assert.equal(persisted.processingId, undefined);
        bridge.stop();
        failing = false;
        restarted = createWechatBridge(options);
        restarted.start();
        for (let index = 0; index < 200 && delivered.length < 3; index++) await new Promise(resolve => setTimeout(resolve, 10));
        assert.deepEqual(delivered, ['收到：第一条', '收到：再补充一句', '收到：暂停']);
        assert.equal(received.length, 3);
        assert.equal(JSON.parse(saved).outbox, undefined);
        assert.equal(JSON.parse(saved).pendingReplies.length, 0);
    } finally { bridge.stop(); restarted?.stop(); globalThis.fetch = original; }
});

test('wechat sends正文 before附件 and a missing attachment cannot block later messages', async () => {
    const original = globalThis.fetch;
    const sent: string[] = [];
    let saved = JSON.stringify({ ownerId: 'owner', token: 'token', baseUrl: 'https://ilinkai.weixin.qq.com', cursor: '', seen: [], contexts: {}, lastContextToken: 'context' });
    globalThis.fetch = async (input, init) => {
        const url = String(input);
        if (url.includes('getupdates')) return Response.json({ msgs: [] });
        if (url.includes('sendmessage')) {
            const body = JSON.parse(String(init?.body));
            sent.push(body.msg.item_list[0].text_item?.text || '媒体');
            return Response.json({ message_id: String(sent.length) });
        }
        throw new Error('unexpected endpoint ' + url);
    };
    const bridge = createWechatBridge({ dataDir: '/unused', getSettings: settings, secrets: { get: async () => saved, set: async value => { saved = value; } }, onMessage: async () => ({ text: 'ok' }) });
    try {
        bridge.start();
        await bridge.sendTo!('owner', { text: '正文先到', files: ['/definitely/e3903136-7f62-4078-89ff-2740d1166fa9.png'], fileLabels: ['漂浮菜叶 第 2 版'], deliveryId: 'with-missing' });
        for (let index = 0; index < 100 && sent.length < 2; index++) await new Promise(resolve => setTimeout(resolve, 10));
        assert.equal(sent[0], '正文先到');
        assert.match(sent[1], /「漂浮菜叶 第 2 版」未发送.*文件不存在/);
        assert.doesNotMatch(sent[1], /e3903136/);
        await bridge.sendTo!('owner', { text: '后续消息', deliveryId: 'after-missing' });
        for (let index = 0; index < 100 && sent.length < 3; index++) await new Promise(resolve => setTimeout(resolve, 10));
        assert.equal(sent[2], '后续消息');
        assert.equal(JSON.parse(saved).pendingReplies.length, 0);
    } finally { bridge.stop(); globalThis.fetch = original; }
});

test('wechat retries media with backoff while allowing later text through', async () => {
    const original = globalThis.fetch;
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-wechat-media-'));
    const filename = path.join(directory, 'preview.png');
    await fs.writeFile(filename, 'preview');
    const sent: string[] = [];
    let uploadAttempts = 0;
    let saved = JSON.stringify({ ownerId: 'owner', token: 'token', baseUrl: 'https://ilinkai.weixin.qq.com', cursor: '', seen: [], contexts: {}, lastContextToken: 'context' });
    globalThis.fetch = async (input, init) => {
        const url = String(input);
        if (url.includes('getupdates')) return Response.json({ msgs: [] });
        if (url.includes('getuploadurl')) return Response.json({ upload_full_url: 'https://novac2c.cdn.weixin.qq.com/upload' });
        if (url.includes('/upload')) { uploadAttempts++; throw new Error('temporary media outage'); }
        if (url.includes('sendmessage')) {
            const body = JSON.parse(String(init?.body));
            sent.push(body.msg.item_list[0].text_item?.text || '媒体');
            return Response.json({ message_id: String(sent.length) });
        }
        throw new Error('unexpected endpoint ' + url);
    };
    const bridge = createWechatBridge({ dataDir: directory, getSettings: settings, secrets: { get: async () => saved, set: async value => { saved = value; } }, onMessage: async () => ({ text: 'ok' }) });
    try {
        bridge.start();
        await bridge.sendTo!('owner', { text: '先发文字', files: [filename], deliveryId: 'media-retry' });
        for (let index = 0; index < 100 && sent.length < 1; index++) await new Promise(resolve => setTimeout(resolve, 10));
        await bridge.sendTo!('owner', { text: '控制消息', deliveryId: 'control-after-media' });
        for (let index = 0; index < 100 && sent.length < 2; index++) await new Promise(resolve => setTimeout(resolve, 10));
        assert.deepEqual(sent, ['先发文字', '控制消息']);
        assert.equal(uploadAttempts, 1);
        assert.equal(JSON.parse(saved).mediaQueue.length, 1);
    } finally { bridge.stop(); globalThis.fetch = original; await fs.rm(directory, { recursive: true, force: true }); }
});
