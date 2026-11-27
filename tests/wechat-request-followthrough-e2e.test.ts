import {test} from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createWechatBridge, decryptWechatMedia, type WechatInput} from '../src/main/production/wechat';
import {guardAssistantTargets} from '../src/main/production/assistant-target-guards';
import {attachmentContext} from '../src/main/production/assistant-results';
import {Store} from '../src/main/core/store';
import type {ProductionProject, ProductionSettings, ProductionTask} from '../src/shared/production-types';
import type {ProductionRuntime} from '../src/main/production/contracts';

async function until(check: () => boolean) {
  for (let attempt = 0; attempt < 300; attempt++) {
    if (check()) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error('Mock WeChat transport did not reach the expected state');
}

test('微信发送多镜头视频后重启，引用消息ID及媒体指纹仍固定真实历史任务', async () => {
  const directory = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'studio-wechat-video-quote-')));
  const originalFetch = globalThis.fetch;
  const store = new Store(path.join(directory, 'store'));
  const current = {id: 'episode-2', assets: [], shots: [1, 2].map(order => ({id: `shot-${order}`, order, title: `镜头${order}`, adoptedTaskId: `new-${order}`}))} as unknown as ProductionProject;
  const runtime = {store, projectRoot: () => directory, resolveAsset: async (_id: string, value: string) => ({filename: await fs.realpath(path.isAbsolute(value) ? value : path.join(directory, value)), root: directory}), getTask: (id: string) => {const task = store.get<ProductionTask>('task', id); assert.ok(task); return task;}} as unknown as ProductionRuntime;
  const files = [path.join(directory, 'shot-1.mp4'), path.join(directory, 'shot-2.mp4')];
  const inbound: any[] = [];
  const sent: any[] = [];
  const uploads: Buffer[] = [];
  const received: WechatInput[] = [];
  let key = Buffer.alloc(16);
  let saved = JSON.stringify({ownerId: 'owner', token: 'test-only', baseUrl: 'https://ilinkai.weixin.qq.com', cursor: '', seen: [], contexts: {'[项目:episode-1 素材:legacy-asset 版本:legacy-v1]': {text: '旧预览', projectId: 'episode-1', assetId: 'legacy-asset', revisionId: 'legacy-v1'}}, lastContextToken: 'context'});
  const settings = {image: {}, video: {}, wechat: {enabled: true, connected: true, baseUrl: 'https://ilinkai.weixin.qq.com'}, movieSearchUrl: ''} as ProductionSettings;
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.includes('getupdates')) return Response.json({msgs: inbound.splice(0)});
    if (url.includes('getuploadurl')) {
      key = Buffer.from(JSON.parse(String(init?.body)).aeskey, 'hex');
      return Response.json({upload_full_url: 'https://novac2c.cdn.weixin.qq.com/upload'});
    }
    if (url.includes('/upload')) {
      uploads.push(decryptWechatMedia(Buffer.from(init?.body as Uint8Array), key));
      return new Response('', {headers: {'x-encrypted-param': 'video-' + uploads.length}});
    }
    if (url.includes('sendmessage')) {
      const message = JSON.parse(String(init?.body)).msg;
      sent.push(message);
      return Response.json({message_id: 'server-' + message.client_id});
    }
    throw new Error('Unexpected network endpoint in isolated video quote test');
  };
  const options = {dataDir: directory, getSettings: () => settings, secrets: {get: async () => saved, set: async (value: string) => {saved = value;}}, onMessage: async (input: WechatInput) => {
    received.push(input);
    if (input.replyContext?.shotId === 'shot-2') {
      const context = {project: current, text: input.text, replyContext: input.replyContext, getTask: (id: string) => runtime.getTask(id)};
      assert.throws(() => guardAssistantTargets('videos.adopt', {shotId: 'shot-1', taskId: 'old-1'}, context), {code: 'SHOT_TARGET_MISMATCH'});
      assert.throws(() => guardAssistantTargets('videos.adopt', {shotId: 'shot-2', taskId: 'new-2'}, context), {code: 'REFERENCE_VERSION_MISMATCH'});
      guardAssistantTargets('videos.adopt', {shotId: 'shot-2', taskId: 'old-2'}, context);
    }
    return {text: '引用已校验'};
  }};
  const first = createWechatBridge(options);
  let restarted: ReturnType<typeof createWechatBridge> | undefined;
  const send = async (messageId: string, ref: Record<string, unknown>) => {
    inbound.push({message_id: messageId, from_user_id: 'owner', message_type: 1, context_token: 'context', item_list: [{type: 1, text_item: {text: '采用这段视频'}, ref_msg: ref}]});
    restarted!.stop(); restarted!.start();
    await until(() => received.some(input => input.messageId === messageId) || sent.some(message => message.item_list[0]?.text_item?.text?.includes('无法准确定位')));
    await until(() => !JSON.parse(saved).processingId);
  };
  try {
    for (const [index, filename] of files.entries()) {
      await fs.writeFile(filename, `video fixture ${index}`);
      store.put('task', `old-${index + 1}`, {id: `old-${index + 1}`, projectId: current.id, kind: 'video', targetId: `shot-${index + 1}`, status: 'completed', filePath: filename});
    }
    const details = await Promise.all(files.map(filename => attachmentContext(runtime, current, filename)));
    first.start();
    await first.sendTo!('owner', {text: '两段镜头视频', projectId: current.id, files, fileContexts: details.map(item => item.context), fileLabels: details.map(item => item.label), deliveryId: 'two-real-videos'});
    await until(() => JSON.parse(saved).delivered?.includes('two-real-videos'));
    const mediaMessages = sent.filter(message => message.item_list[0].video_item);
    assert.equal(mediaMessages.length, 2);
    assert.deepEqual(uploads.map(bytes => bytes.toString()), ['video fixture 0', 'video fixture 1']);
    await first.sendTo!('owner', {text: '视频已完成', projectId: current.id, shotId: 'shot-1', taskId: 'old-1', deliveryId: 'same-text-old'});
    await until(() => JSON.parse(saved).delivered?.includes('same-text-old'));
    await first.sendTo!('owner', {text: '视频已完成', projectId: current.id, shotId: 'shot-1', taskId: 'new-1', deliveryId: 'same-text-new'});
    await until(() => JSON.parse(saved).delivered?.includes('same-text-new'));
    assert.equal(JSON.parse(saved).ambiguousTexts.length, 1, 'Two versions of the same shot with identical text must remain ambiguous');
    first.stop();
    restarted = createWechatBridge(options);
    restarted.start();
    await send('quote-server', {svr_id: 'server-' + mediaMessages[1].client_id});
    await send('quote-media', {message_item: mediaMessages[1].item_list[0]});
    await send('quote-first', {svr_id: mediaMessages[0].client_id});
    await send('legacy-marker', {title: '[项目:episode-1 素材:legacy-asset 版本:legacy-v1]'});
    await send('ambiguous-text', {title: '视频已完成'});
    for (const id of ['quote-server', 'quote-media']) {
      const context = received.find(input => input.messageId === id)?.replyContext;
      assert.equal(context?.projectId, current.id);
      assert.equal(context?.shotId, 'shot-2');
      assert.equal(context?.taskId, 'old-2');
    }
    assert.equal(received.find(input => input.messageId === 'quote-first')?.replyContext?.taskId, 'old-1');
    assert.equal(received.find(input => input.messageId === 'legacy-marker')?.replyContext?.revisionId, 'legacy-v1');
    assert.equal(received.some(input => input.messageId === 'ambiguous-text'), false, 'Ambiguous text must be rejected before assistant execution');
    assert.ok(!sent.some(message => /\[项目:/.test(message.item_list[0]?.text_item?.text || '')), 'Internal markers must not appear in delivered text');
  } finally {
    first.stop(); restarted?.stop();
    globalThis.fetch = originalFetch;
    store.close();
    await fs.rm(directory, {recursive: true, force: true});
  }
});
