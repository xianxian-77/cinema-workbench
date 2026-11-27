import {test} from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import sharp from 'sharp';
import {Store} from '../src/main/core/store';
import {queryChatList} from '../src/main/production/assistant-chat-store';
import {attachAssistantConversationResult, createAssistantConversation, readAssistantConversation, recordAssistantMessage, recoverAssistantConversationSubmissions, submitAssistantConversation} from '../src/main/production/assistant-conversations';
import {importChatAttachments, prepareChatMaterials} from '../src/main/production/assistant-chat-attachments';
import {chatAttachmentSelectionIssue, chatMaterialKey, chatStorageScope, pendingChatSubmission} from '../src/renderer/assistant/AssistantConversations';
import {assistantChatListWindowLimit, chatAttachmentIssue} from '../src/shared/assistant-conversations';
import type {AssistantChat, AssistantChatReference} from '../src/shared/assistant-conversations';
import type {ProductionProject, WechatReply} from '../src/shared/production-types';
import type {ProductionRuntime} from '../src/main/production/contracts';
import {createProductionService} from '../src/main/production/service';

const at = '2026-10-30T00:00:00.000Z';
const settle = () => new Promise<void>(resolve => setImmediate(resolve));

async function fixture() {
  const directory = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'studio-chat-materials-')));
  const store = new Store(directory);
  const project = {id: 'project', assets: [{id: 'hero', name: '主角', revisions: [{id: 'v1', number: 1, imagePath: 'hero.png'}, {id: 'v2', number: 2, imagePath: 'hero2.png'}]}], shots: [{id: 'shot', order: 1, title: '到来'}]} as ProductionProject;
  const root = path.join(directory, 'projects', project.id);
  await fs.mkdir(root, {recursive: true});
  let sequence = 0;
  const runtime = {store, root: path.dirname(root), uid: () => `material-${++sequence}`, getProject: () => project, projectRoot: () => root, resolveAsset: async (_id: string, requested: string) => {
    const filename = await fs.realpath(path.resolve(root, requested));
    assert.ok(filename.startsWith(root + path.sep));
    return {filename, root};
  }} as unknown as ProductionRuntime;
  return {directory, store, project, root, runtime, close: async () => {store.close(); await fs.rm(directory, {recursive: true, force: true});}};
}

test('旧消息事务迁移可重入、保留原JSON，跨页稳定且后续写入不重读整段历史', async () => {
  const f = await fixture();
  try {
    const chat = createAssistantConversation(f.store, f.project.id, at);
    const legacy = Array.from({length: 135}, (_, index) => ({id: `legacy-${index}`, role: 'assistant' as const, text: index === 2 ? '旧历史关键词' : `历史 ${index}`, createdAt: at}));
    f.store.put('assistant-chat', chat.id, {...chat, messageCount: legacy.length});
    f.store.put('assistant-chat-messages', chat.id, {messages: legacy});
    assert.equal(queryChatList(f.store, {projectId: 'project', query: '旧历史关键词'}).conversations[0].id, chat.id);
    const first = readAssistantConversation(f.store, chat.id);
    assert.deepEqual(first.messages.map(message => message.id), legacy.slice(75).map(message => message.id));
    assert.equal(readAssistantConversation(f.store, chat.id, first.before).messages[0].id, 'legacy-15');
    assert.equal(queryChatList(f.store, {query: '旧历史关键词'}).conversations[0].id, chat.id);
    assert.deepEqual(f.store.get('assistant-chat-messages', chat.id), {messages: legacy});
    const originalGet = f.store.get.bind(f.store);
    f.store.get = (kind, id) => {assert.notEqual(kind, 'assistant-chat-messages', '迁移后不应再加载旧的完整消息数组'); return originalGet(kind, id);};
    recordAssistantMessage(f.store, {conversationId: chat.id, projectId: 'project', role: 'user', text: '新消息', createdAt: at});
    assert.equal(readAssistantConversation(f.store, chat.id).messages.at(-1)?.text, '新消息');
    assert.equal(f.store.query<{count: number}>('SELECT COUNT(*) AS count FROM assistant_chat_messages')[0].count, 136);
  } finally {await f.close();}
});

test('对话列表游标以时间和ID排序，相同时间也不漏页或跨项目归档范围', async () => {
  const f = await fixture();
  try {
    for (let index = 0; index < 76; index++) createAssistantConversation(f.store, 'project', at);
    createAssistantConversation(f.store, 'different', at);
    const seen = new Set<string>();
    let cursor: string | undefined;
    do {
      const page = queryChatList(f.store, {projectId: 'project', cursor});
      assert.ok(page.conversations.length <= 30);
      for (const chat of page.conversations) {assert.ok(!seen.has(chat.id)); seen.add(chat.id);}
      cursor = page.next;
    } while (cursor);
    assert.equal(seen.size, 76);
    assert.throws(() => queryChatList(f.store, {cursor: 'bad'}), /分页位置无效/);
  } finally {await f.close();}
});

test('刷新保留已加载对话窗口、移除外部归档和搜索不匹配记录，游标继续不漏页', async () => {
  const f = await fixture();
  try {
    const chats = Array.from({length: 95}, (_, index) => createAssistantConversation(f.store, 'project', new Date(Date.parse(at) + index * 1000).toISOString()));
    const first = queryChatList(f.store, {projectId: 'project'});
    const second = queryChatList(f.store, {projectId: 'project', cursor: first.next});
    const loaded = [...first.conversations, ...second.conversations];
    const archived = loaded[40];
    f.store.put('assistant-chat', archived.id, {...archived, archivedAt: at});
    const added = createAssistantConversation(f.store, 'project', '2026-10-31T00:00:00.000Z');
    let queryCount = 0;
    const query = f.store.query.bind(f.store);
    f.store.query = (sql, params) => {queryCount++; return query(sql, params);};
    const refreshed = queryChatList(f.store, {projectId: 'project', retainedIds: loaded.map(chat => chat.id)});
    assert.equal(queryCount, 3, '刷新只读取首屏、已加载元数据和短路位置检查');
    assert.equal(refreshed.conversations.length, 60);
    assert.equal(refreshed.conversations[0].id, added.id);
    assert.ok(!refreshed.conversations.some(chat => chat.id === archived.id));
    assert.equal(refreshed.windowReset, undefined);
    const remaining = queryChatList(f.store, {projectId: 'project', cursor: refreshed.next});
    assert.equal(new Set([...refreshed.conversations, ...remaining.conversations].map(chat => chat.id)).size, 90);
    assert.equal(remaining.conversations[0].id, chats[34].id);
    f.store.put('assistant-chat', loaded[50].id, {...loaded[50], title: '保留关键词'});
    const searched = queryChatList(f.store, {projectId: 'project', query: '保留关键词', retainedIds: loaded.map(chat => chat.id)});
    assert.deepEqual(searched.conversations.map(chat => chat.id), [loaded[50].id]);
  } finally {await f.close();}
});

test('首屏更新形成断层时明确重置，旧对话移动到首屏也不能伪装成连续窗口', async () => {
  const f = await fixture();
  try {
    for (let index = 0; index < 90; index++) createAssistantConversation(f.store, 'project', new Date(Date.parse(at) + index * 1000).toISOString());
    const first = queryChatList(f.store, {projectId: 'project'});
    const loaded = [...first.conversations, ...queryChatList(f.store, {projectId: 'project', cursor: first.next}).conversations];
    for (let index = 0; index < 35; index++) createAssistantConversation(f.store, 'project', new Date(Date.parse(at) + (200 + index) * 1000).toISOString());
    f.store.put('assistant-chat', loaded[50].id, {...loaded[50], updatedAt: '2026-10-31T00:00:00.000Z'});
    const refreshed = queryChatList(f.store, {projectId: 'project', retainedIds: loaded.map(chat => chat.id)});
    assert.equal(refreshed.windowReset, true);
    assert.equal(refreshed.conversations.length, 30);
    assert.equal(refreshed.conversations[0].id, loaded[50].id);
    const seen = new Set(refreshed.conversations.map(chat => chat.id));
    let cursor = refreshed.next;
    while (cursor) {
      const page = queryChatList(f.store, {projectId: 'project', cursor});
      for (const chat of page.conversations) {assert.ok(!seen.has(chat.id)); seen.add(chat.id);}
      cursor = page.next;
    }
    assert.equal(seen.size, 125);
  } finally {await f.close();}
});

test('已加载对话元数据窗口有界，补写结果递增版本且消息返回服务序号', async () => {
  const f = await fixture();
  try {
    const chats = Array.from({length: assistantChatListWindowLimit + 20}, (_, index) => createAssistantConversation(f.store, 'project', new Date(Date.parse(at) + index * 1000).toISOString()));
    const refreshed = queryChatList(f.store, {projectId: 'project', retainedIds: chats.reverse().map(chat => chat.id)});
    assert.equal(refreshed.conversations.length, assistantChatListWindowLimit);
    assert.ok(refreshed.next);
    const chat = chats[0];
    recordAssistantMessage(f.store, {conversationId: chat.id, projectId: 'project', role: 'assistant', text: '完成', requestId: 'result', createdAt: at});
    const before = queryChatList(f.store, {query: '完成'}).conversations[0];
    attachAssistantConversationResult(f.store, chat.id, {text: '完成', projectId: 'project', assetId: 'hero', revisionId: 'v1'}, 'result', f.project, f.root);
    const after = queryChatList(f.store, {query: '完成'}).conversations[0];
    assert.equal(before.messageCount, after.messageCount);
    assert.equal(before.updatedAt, after.updatedAt);
    assert.equal(after.messageRevision, 1);
    const detail = readAssistantConversation(f.store, chat.id);
    assert.equal(detail.messages[0].sequence, 1);
    assert.equal(detail.messages[0].result?.revisionId, 'v1');
  } finally {await f.close();}
});

test('参考图和剧本真实复制至项目，文档摘要有界、附件拒绝跨聊天引用，版本引用精准验证', async () => {
  const f = await fixture();
  try {
    const chat = createAssistantConversation(f.store, 'project', at);
    const other = createAssistantConversation(f.store, 'project', at);
    const image = path.join(f.directory, '参考图.png');
    const script = path.join(f.directory, '剧本.md');
    await sharp({create: {width: 48, height: 48, channels: 3, background: '#abc'}}).png().toFile(image);
    await fs.writeFile(script, '# 开场\n人物在雨中走来。\n' + '剧本'.repeat(12000));
    const attachments = await importChatAttachments(f.runtime, chat.id, [image, script]);
    assert.deepEqual(attachments.map(item => item.kind), ['image', 'document']);
    assert.doesNotMatch(JSON.stringify(attachments), /projects|chat-attachments|excerpt/);
    await fs.rm(image);
    const materials = await prepareChatMaterials(f.runtime, chat.id, attachments.map(item => item.id), {kind: 'asset', id: 'hero', revisionId: 'v1', label: '伪造显示名'});
    assert.equal(materials.files?.length, 2);
    assert.ok(materials.files?.every(filename => filename.startsWith(f.root + path.sep)));
    assert.equal(materials.reference?.label, '主角 · 第 1 版');
    assert.match(materials.attachmentNotes!, /人物在雨中走来/);
    assert.ok(materials.attachmentNotes!.length < 2000);
    await assert.rejects(prepareChatMaterials(f.runtime, other.id, [attachments[0].id], undefined), /不属于这条对话/);
    await assert.rejects(prepareChatMaterials(f.runtime, chat.id, [], {kind: 'asset', id: 'hero', revisionId: 'missing'}), /版本已不存在/);
    const empty = path.join(f.directory, 'empty.txt');
    await fs.writeFile(empty, '');
    await assert.rejects(importChatAttachments(f.runtime, chat.id, [empty]), /不能为空/);
    const large = path.join(f.directory, 'large.txt');
    await fs.writeFile(large, 'x');
    await fs.truncate(large, 21 * 1024 * 1024);
    await assert.rejects(importChatAttachments(f.runtime, chat.id, [large]), /20 MB/);
    assert.equal(f.store.list('assistant-chat-attachment').length, 2);
  } finally {await f.close();}
});

test('同正文换附件或版本使用新请求，引用仅重命名仍幂等且恢复保留材料', async () => {
  const f = await fixture();
  try {
    const chat = createAssistantConversation(f.store, 'project', at);
    const reference: AssistantChatReference = {kind: 'asset', id: 'hero', revisionId: 'v1', label: '主角第1版'};
    const attachment = {id: 'file', name: '图片.png', kind: 'image' as const, bytes: 100};
    const key = chatMaterialKey([attachment], reference);
    const previous = {conversationId: chat.id, text: '调整', requestId: 'once', materialsKey: key};
    assert.equal(pendingChatSubmission(previous, null, chat.id, '调整', () => 'new', chatMaterialKey([attachment], {...reference, label: '改名'})).requestId, 'once');
    assert.equal(pendingChatSubmission(previous, null, chat.id, '调整', () => 'new', chatMaterialKey([attachment], {...reference, revisionId: 'v2'})).requestId, 'new');
    assert.notEqual(chatStorageScope('project'), chatStorageScope());
    let executionCount = 0;
    const options = {getProject: () => f.project, handle: async () => {executionCount++; return new Promise<WechatReply>(() => {});}, timestamp: () => at, emit() {}, storeClosed: () => false};
    submitAssistantConversation(f.store, {id: chat.id, text: '调整', requestId: 'once', attachments: [attachment], reference}, options);
    assert.doesNotThrow(() => submitAssistantConversation(f.store, {id: chat.id, text: '调整', requestId: 'once', attachments: [attachment], reference: {...reference, label: '新名称'}}, options));
    assert.throws(() => submitAssistantConversation(f.store, {id: chat.id, text: '调整', requestId: 'once', attachments: [attachment], reference: {...reference, revisionId: 'v2'}}, options), /不能提交不同内容/);
    recoverAssistantConversationSubmissions(f.store, at);
    const message = readAssistantConversation(f.store, chat.id).messages[0];
    assert.deepEqual(message.attachments, [attachment]);
    assert.deepEqual(message.reference, reference);
    await settle();
    assert.equal(executionCount, 1);
  } finally {await f.close();}
});

test('结果预览关联真实返回的旧版本，不能被另一项目同名文件误导', async () => {
  const f = await fixture();
  try {
    const chat = createAssistantConversation(f.store, 'project', at);
    recordAssistantMessage(f.store, {conversationId: chat.id, projectId: 'project', role: 'assistant', text: '第1版结果', requestId: 'result', createdAt: at});
    attachAssistantConversationResult(f.store, chat.id, {text: '第1版结果', projectId: 'project', files: [path.join(f.root, 'hero.png')], fileLabels: ['主角第1版']}, 'result', f.project, f.root);
    assert.deepEqual(readAssistantConversation(f.store, chat.id).messages[0].result?.media?.[0], {path: 'hero.png', kind: 'image', label: '主角第1版', assetId: 'hero', revisionId: 'v1'});
    recordAssistantMessage(f.store, {conversationId: chat.id, projectId: 'project', role: 'assistant', text: '外部结果', requestId: 'outside', createdAt: at});
    attachAssistantConversationResult(f.store, chat.id, {text: '外部结果', projectId: 'project', files: [path.join(f.directory, 'another-project', 'hero.png')]}, 'outside', f.project, f.root);
    assert.equal(readAssistantConversation(f.store, chat.id).messages[1].result?.media, undefined);
    const relative='segment.mp4';
    await fs.writeFile(path.join(f.root,relative),'fixture');
    f.store.put('task','current-video',{id:'current-video',projectId:'project',kind:'video',targetType:'segment',targetId:'segment',status:'completed',filePath:'./'+relative});
    f.store.put('task','unrelated-video',{id:'unrelated-video',projectId:'other',kind:'video',status:'completed',filePath:path.join(f.root,relative)});
    recordAssistantMessage(f.store,{conversationId:chat.id,projectId:'project',role:'assistant',text:'片段成片',requestId:'video',createdAt:at});
    attachAssistantConversationResult(f.store,chat.id,{text:'片段成片',projectId:'project',files:[path.join(f.root,relative)]},'video',f.project,f.root);
    assert.deepEqual(readAssistantConversation(f.store,chat.id).messages[2].result?.media,[{path:'./'+relative,label:relative,kind:'video',taskId:'current-video'}]);
  } finally {await f.close();}
});

test('真实助手接收上传图片视觉输入及剧本摘录，导入资料本身不启动制作', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-chat-real-materials-'));
  const secret = {get: async () => undefined, set: async () => {}};
  const calls: {prompt: string; images: string[]}[] = [];
  let service: Awaited<ReturnType<typeof createProductionService>> | undefined;
  try {
    service = await createProductionService({dataDir: directory, ffmpeg: '/unused', ffprobe: '/unused', imageSecrets: secret, wechatSecrets: secret, emit() {}, core: {
      call: async action => {assert.equal(action, 'bootstrap'); return {skills: [], jobs: [], releases: []};},
      runProduction: async () => {throw new Error('不应启动付费生产');},
      runConversation: async (_directory, prompt, _schema, options) => {calls.push({prompt, images: options?.images || []}); return {text: JSON.stringify({kind: 'reply', action: '', input: '{}', message: '已看到参考图和剧本，可以补充修改目标。', attachments: 'none'})};},
    }, createWechat: () => ({login: async () => ({url: '', qrCode: '', imageDataUrl: ''}), checkLogin: async () => ({connected: false, detail: ''}), start() {}, stop() {}, status: () => ({connected: false, detail: ''})})});
    const project = await service.dispatch({action: 'projects.create', payload: {title: '资料验证'}}) as ProductionProject;
    const chat = await service.dispatch({action: 'conversations.create', payload: {projectId: project.id}}) as AssistantChat;
    const images = Array.from({length: 5}, (_, index) => path.join(directory, `参考图${index + 1}.png`));
    const script = path.join(directory, '剧本.txt');
    for (const [index, image] of images.entries()) await sharp({create: {width: 48, height: 48, channels: 3, background: {r: 30 + index * 40, g: 100, b: 150}}}).png().toFile(image);
    await fs.writeFile(script, '剧本资料：少女在雨夜的车站等待。');
    await assert.rejects(service.dispatch({action: 'conversations.attach', payload: {id: chat.id, paths: images}}), /最多添加 4 张/);
    const attachments = await service.dispatch({action: 'conversations.attach', payload: {id: chat.id, paths: [...images.slice(0, 4), script]}}) as {id: string; name: string; kind: 'image' | 'document'; bytes: number}[];
    const extra = await service.dispatch({action: 'conversations.attach', payload: {id: chat.id, paths: [images[4]]}}) as typeof attachments;
    assert.match(chatAttachmentSelectionIssue(attachments, [images[4]]), /最多添加 4 张/);
    assert.match(chatAttachmentIssue([...attachments, ...extra]), /移除多余图片/);
    await assert.rejects(service.dispatch({action: 'conversations.message', payload: {id: chat.id, text: '看全部参考图', requestId: 'too-many', attachmentIds: [...attachments, ...extra].map(item => item.id)}}), /最多添加 4 张/);
    assert.equal(calls.length, 0);
    assert.equal((await service.dispatch({action: 'conversations.get', payload: {id: chat.id}}) as {messages: unknown[]}).messages.length, 0);
    await service.dispatch({action: 'conversations.message', payload: {id: chat.id, text: '看一下参考图和剧本', requestId: 'visual', attachmentIds: attachments.map(item => item.id)}});
    for (let count = 0; count < 100 && !calls.length; count++) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(calls.length, 1);
    assert.equal(calls[0].images.length, 4);
    assert.match(calls[0].prompt, /少女在雨夜的车站等待/);
    for (const image of calls[0].images) assert.ok((await fs.stat(image)).isFile());
    await settle();
    await service.dispatch({action: 'conversations.message', payload: {id: chat.id, text: '这轮只看新上传的图片', requestId: 'new-visual', attachmentIds: extra.map(item => item.id)}});
    for (let count = 0; count < 100 && calls.length < 2; count++) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(calls.length, 2);
    assert.equal(calls[1].images.length, 1, '当前图片不能被历史附件挤占视觉输入');
    const stats = await sharp(calls[1].images[0]).stats();
    assert.ok(stats.channels[0].mean > 175, '实际读取的是第5张新图，不是历史参考图');
    await settle();
  } finally {service?.close(); await fs.rm(directory, {recursive: true, force: true});}
});
