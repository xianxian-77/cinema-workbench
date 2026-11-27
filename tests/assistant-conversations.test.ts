import {test} from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {Store} from '../src/main/core/store';
import {attachAssistantConversationResult, createAssistantConversation, getAssistantConversation, listAssistantConversations, readAssistantConversation, recordAssistantMessage, recoverAssistantConversationSubmissions, submitAssistantConversation, updateAssistantConversation} from '../src/main/production/assistant-conversations';
import {AssistantConversations, ChatMessage, ChatMessageText, chatMessagesChanged, mergeChatPage, pendingChatSubmission, shouldSendChat} from '../src/renderer/assistant/AssistantConversations';
import {createProductionService} from '../src/main/production/service';
import type {AssistantInput, Session} from '../src/main/production/assistant-types';
import type {ProductionProject, WechatReply} from '../src/shared/production-types';
import type {AssistantChat} from '../src/shared/assistant-conversations';

const at = '2026-10-30T10:00:00.000Z';
const next = '2026-10-30T10:01:00.000Z';
async function fixture() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-chat-'));
  const store = new Store(directory);
  return {store, directory, close: async () => {store.close(); await fs.rm(directory, {recursive: true, force: true});}};
}
const settle = () => new Promise<void>(resolve => setImmediate(resolve));

test('新建、重命名和归档仅改变聊天记录，保留原任务、审批和待处理状态', async () => {
  const f = await fixture();
  try {
    const saved = {id: 'session', projectId: 'project', status: 'waiting', epoch: 7, pending: {action: 'assets.adopt'}, waits: [{kind: 'task', id: 'remote'}], input: {conversationId: 'old'}};
    f.store.put('assistant-session', saved.id, saved);
    const chat = createAssistantConversation(f.store, 'project', at);
    assert.equal(chat.messageCount, 0);
    assert.equal(readAssistantConversation(f.store, chat.id).messages.length, 0);
    updateAssistantConversation(f.store, chat.id, {title: '角色表情'}, next);
    updateAssistantConversation(f.store, chat.id, {archived: true}, next);
    assert.equal(listAssistantConversations(f.store).length, 0);
    assert.equal(listAssistantConversations(f.store, 'project', true)[0].title, '角色表情');
    updateAssistantConversation(f.store, chat.id, {archived: false}, next);
    assert.equal(listAssistantConversations(f.store)[0].id, chat.id);
    assert.deepEqual(f.store.get('assistant-session', saved.id), saved);
  } finally {await f.close();}
});

test('历史按项目和正文搜索，分页不丢消息，重新打开数据库仍保留顺序与真实时间', async () => {
  const f = await fixture();
  const chat = createAssistantConversation(f.store, 'project', at);
  try {
    for (let index = 0; index < 75; index++) recordAssistantMessage(f.store, {conversationId: chat.id, projectId: 'project', role: index % 2 ? 'assistant' : 'user', text: index === 6 ? '雨天青灰色调' : `消息 ${index}`, createdAt: new Date(Date.parse(at) + index * 1000).toISOString()});
    const page = readAssistantConversation(f.store, chat.id);
    assert.equal(page.messages.length, 60);
    assert.equal(page.messages[0].text, '消息 15');
    const older = readAssistantConversation(f.store, chat.id, page.before);
    assert.equal(older.messages.length, 15);
    assert.equal(older.messages.at(-1)?.text, '消息 14');
    assert.equal(listAssistantConversations(f.store, 'project', false, '青灰')[0].id, chat.id);
    assert.equal(listAssistantConversations(f.store, 'different').length, 0);
    f.store.close();
    const reopened = new Store(f.directory);
    assert.equal(readAssistantConversation(reopened, chat.id).conversation.messageCount, 75);
    assert.equal(readAssistantConversation(reopened, chat.id, page.before).messages[0].createdAt, at);
    reopened.close();
  } finally {await fs.rm(f.directory, {recursive: true, force: true});}
});

test('跨项目和旧会话历史不会写入当前对话，防止辅助记录影响执行器', async () => {
  const f = await fixture();
  try {
    const chat = createAssistantConversation(f.store, 'one', at);
    for (const input of [{conversationId: chat.id, projectId: 'two'}, {conversationId: 'missing', projectId: 'one'}, {projectId: 'one'}]) recordAssistantMessage(f.store, {...input, role: 'assistant', text: '不应混入', createdAt: at});
    assert.equal(getAssistantConversation(f.store, chat.id).messageCount, 0);
  } finally {await f.close();}
});

test('发送立即确认并复用原项目会话，持久化消息标识抑制双击及网络重试', async () => {
  const f = await fixture();
  try {
    const chat = createAssistantConversation(f.store, 'project', at);
    f.store.put('assistant-session', 'session', {id: 'session', projectId: 'project', senderId: 'wechat:project', ownerId: 'wechat', updatedAt: at} as Session);
    let release!: (reply: WechatReply) => void;
    const waiting = new Promise<WechatReply>(resolve => {release = resolve;});
    const calls: AssistantInput[] = [];
    const options = {getProject: () => ({id: 'project'} as ProductionProject), handle: async (input: AssistantInput) => {calls.push(input); recordAssistantMessage(f.store, {conversationId: input.conversationId, projectId: 'project', sessionId: 'session', role: 'user' as const, text: input.text, requestId: input.messageId, createdAt: at}); const reply = await waiting; recordAssistantMessage(f.store, {conversationId: input.conversationId, projectId: 'project', sessionId: 'session', role: 'assistant' as const, text: reply.text, requestId: input.messageId, createdAt: next}); return reply;}, timestamp: () => next, emit() {}, storeClosed: () => false};
    assert.deepEqual(submitAssistantConversation(f.store, {id: chat.id, text: '继续制作', requestId: 'once'}, options), {accepted: true, conversationId: chat.id});
    submitAssistantConversation(f.store, {id: chat.id, text: '继续制作', requestId: 'once'}, options);
    await settle();
    assert.equal(calls.length, 1);
    assert.equal(calls[0].senderId, 'wechat');
    assert.equal(calls[0].workspaceSessionId, 'session');
    assert.equal(calls[0].workspaceProjectId, 'project');
    assert.throws(() => submitAssistantConversation(f.store, {id: chat.id, text: '改成其他要求', requestId: 'once'}, options), /不能提交不同内容/);
    release({text: '草稿已完成', projectId: 'project', files: ['/private/output.png'], fileLabels: ['女主 第 2 版'], assetId: 'asset', revisionId: 'revision'});
    await settle();
    const messages = readAssistantConversation(f.store, chat.id).messages;
    assert.equal(messages.length, 2);
    assert.deepEqual(messages[1].result, {assetId: 'asset', revisionId: 'revision', filesCount: 1, fileLabels: ['女主 第 2 版']});
    assert.doesNotMatch(JSON.stringify(listAssistantConversations(f.store)), /private|output.png/);
  } finally {await f.close();}
});

test('快捷查询无需执行器历史钩子也保存完整问答，失败不会丢失用户消息', async () => {
  const f = await fixture();
  try {
    const chat = createAssistantConversation(f.store, 'project', at);
    const options = {getProject: () => ({id: 'project'} as ProductionProject), handle: async () => ({text: '镜头仍在生成', projectId: 'project'}), timestamp: () => next, emit() {}, storeClosed: () => false};
    submitAssistantConversation(f.store, {id: chat.id, text: '快速查看进度', requestId: 'quick'}, options);
    await settle();
    assert.deepEqual(readAssistantConversation(f.store, chat.id).messages.map(message => message.text), ['快速查看进度', '镜头仍在生成']);
    submitAssistantConversation(f.store, {id: chat.id, text: '制作角色', requestId: 'failure'}, {...options, handle: async () => {throw new Error('连接失败');}});
    await settle();
    const messages = readAssistantConversation(f.store, chat.id).messages;
    assert.equal(messages[2].text, '制作角色');
    assert.match(messages[3].text, /连接失败.*原制作进度/);
  } finally {await f.close();}
});

test('归档对话禁止发送，重启仅标注尚未核实消息而不重新执行', async () => {
  const f = await fixture();
  try {
    const chat = createAssistantConversation(f.store, 'project', at);
    const options = {getProject: () => ({id: 'project'} as ProductionProject), handle: async () => new Promise<WechatReply>(() => {}), timestamp: () => next, emit() {}, storeClosed: () => true};
    updateAssistantConversation(f.store, chat.id, {archived: true}, at);
    assert.throws(() => submitAssistantConversation(f.store, {id: chat.id, text: '制作', requestId: 'one'}, options), /先恢复/);
    updateAssistantConversation(f.store, chat.id, {archived: false}, at);
    submitAssistantConversation(f.store, {id: chat.id, text: '制作', requestId: 'one'}, options);
    submitAssistantConversation(f.store, {id: chat.id, text: '补充要求', requestId: 'two'}, options);
    submitAssistantConversation(f.store, {id: chat.id, text: '查进度', requestId: 'three'}, options);
    const scope={conversationId:chat.id,projectId:'project',requestId:'chat-three',createdAt:next};
    recordAssistantMessage(f.store,{...scope,role:'user',text:'查进度'});
    recordAssistantMessage(f.store,{...scope,role:'assistant',text:'进度已记录'});
    recoverAssistantConversationSubmissions(f.store, next);
    const messages = readAssistantConversation(f.store, chat.id).messages;
    assert.equal(messages.length, 6);
    assert.deepEqual(messages.filter(message=>message.role==='user').map(message=>message.text).sort(),['制作','补充要求','查进度'].sort());
    assert.deepEqual(messages.filter(message=>/尚未核实/.test(message.text)).map(message=>message.requestId).sort(),['chat-one','chat-two']);
    assert.equal(messages.filter(message=>message.text==='进度已记录').length,1);
    recoverAssistantConversationSubmissions(f.store, next);
    assert.equal(readAssistantConversation(f.store, chat.id).messages.length, 6);
  } finally {await f.close();}
});

test('消息展示支持角色、真实时间、长文折叠和结果定位，文本 HTML 不执行', () => {
  const markup = renderToStaticMarkup(React.createElement(ChatMessage, {message: {id: 'one', role: 'assistant', text: '**资产**\n<script>alert(1)</script>\n' + '正文'.repeat(1000), createdAt: at, result: {assetId: 'asset', filesCount: 2, fileLabels: ['身份板', '妆造板']}}, onOpenResult() {}}));
  assert.match(markup, /制作助手/);
  assert.match(markup, /dateTime="2026-10-30T10:00:00.000Z"/);
  assert.match(markup, /展开完整消息/);
  assert.match(markup, /2 个结果文件/);
  assert.match(markup, /查看关联资产/);
  assert.doesNotMatch(markup, /<script>/);
  assert.match(markup, /&lt;script&gt;/);
  const formatted = renderToStaticMarkup(React.createElement(ChatMessageText, {text: '# 标题\n**加粗**和`标识`\n```ts\nconst value = 1;\n```'}));
  assert.match(formatted, /<strong>加粗<\/strong>/);
  assert.match(formatted, /<pre><code>const value = 1;/);
  const empty = renderToStaticMarkup(React.createElement(AssistantConversations, {active: false, projects: [], sessions: [], onOpenProject() {}}));
  assert.equal((empty.match(/新建对话<\/button>/g)||[]).length,1);
  assert.match(empty, /对话目录/);
});

test('离开超过一页新消息后刷新恢复分页入口，不拼接出缺失历史的假连续记录', () => {
  const conversation = {id: 'chat', projectId: 'project', title: '对话', messageCount: 140, createdAt: at, updatedAt: next, preview: ''};
  const messages = (start: number, end: number) => Array.from({length: end - start}, (_, index) => ({id: `message-${start + index}`, sequence: start + index + 1, role: 'assistant' as const, text: `消息 ${start + index}`, createdAt: at}));
  const previous = {conversation, messages: messages(0, 60)};
  const page = {conversation, messages: messages(80, 140), before: 'message-80'};
  const refreshed = mergeChatPage(previous, page, false);
  assert.equal(refreshed.messages.length, 60);
  assert.equal(refreshed.before, 'message-80');
  const older = mergeChatPage(refreshed, {conversation, messages: messages(20, 80), before: 'message-20'}, true);
  assert.equal(older.messages.length, 120);
  assert.equal(older.messages[60].id, 'message-80');
});

test('历史与最新消息并发返回时按服务顺序去重，保留新结果和正确历史入口', () => {
  const conversation = {id: 'chat', projectId: 'project', title: '对话', messageCount: 4, messageRevision: 2, createdAt: at, updatedAt: next, preview: ''};
  const message = (sequence: number, id: string, text: string) => ({id, sequence, role: 'assistant' as const, text, createdAt: at});
  const latest = {conversation, messages: [message(2, 'z', '新结果'), message(3, 'a', '三'), message(4, 'x', '四')], before: 'z'};
  const older = {conversation: {...conversation, messageCount: 3, messageRevision: 0}, messages: [message(1, 'q', '一'), message(2, 'z', '旧结果')]};
  const merged = mergeChatPage(latest, older, true);
  assert.deepEqual(merged.messages.map(item => item.id), ['q', 'z', 'a', 'x']);
  assert.equal(merged.messages[1].text, '新结果');
  assert.equal(merged.conversation.messageCount, 4);
  assert.equal(merged.conversation.messageRevision, 2);
  assert.equal(merged.before, undefined);
  const reloaded = mergeChatPage(merged, latest, false);
  assert.equal(reloaded.before, undefined);
  assert.equal(reloaded.messages.length, 4);
  const delayed = mergeChatPage(merged, {...latest, conversation: {...conversation, messageRevision: 0}, messages: latest.messages.map(item => ({...item, text: '过期结果'}))}, false);
  assert.equal(delayed.messages[1].text, '新结果');
  assert.equal(delayed.conversation.messageRevision, 2);
  assert.equal(chatMessagesChanged({...conversation, messageRevision: 1}, conversation), true);
  assert.equal(chatMessagesChanged({...conversation, title: '改名'}, conversation), false);
  assert.equal(chatMessagesChanged({...conversation, messageRevision: undefined}, {...conversation, messageRevision: 0}), false);
});

test('中文输入法确认与普通换行不误发送，命令回车发送', () => {
  assert.equal(shouldSendChat({key: 'Enter', ctrlKey: false, metaKey: false}, false), false);
  assert.equal(shouldSendChat({key: 'Enter', ctrlKey: true, metaKey: false}, true), false);
  assert.equal(shouldSendChat({key: 'Enter', ctrlKey: false, metaKey: true}, false), true);
  assert.equal(shouldSendChat({key: 'Enter', ctrlKey: true, metaKey: false}, false), true);
});

test('结果元数据只附到同项目匹配消息，不交叉改写其他回复', async () => {
  const f = await fixture();
  try {
    const chat = createAssistantConversation(f.store, 'one', at);
    recordAssistantMessage(f.store, {conversationId: chat.id, projectId: 'one', role: 'assistant', text: '完成', createdAt: at});
    attachAssistantConversationResult(f.store, chat.id, {text: '完成', projectId: 'two', assetId: 'other'});
    assert.equal(readAssistantConversation(f.store, chat.id).messages[0].result, undefined);
  } finally {await f.close();}
});

test('消息接受到执行启动之间也保持关闭锁，成功与失败都释放且去重不增锁', async () => {
  const f = await fixture();
  try {
    const chat = createAssistantConversation(f.store, 'project', at);
    let pending = 0;
    let handled = false;
    const options = {getProject: () => ({id: 'project'} as ProductionProject), handle: async () => {handled = true; throw new Error('应用已关闭');}, timestamp: () => next, emit() {}, storeClosed: () => false, started: () => {pending++;}, settled: () => {pending--;}};
    submitAssistantConversation(f.store, {id: chat.id, text: '制作', requestId: 'one'}, options);
    assert.equal(pending, 1);
    assert.equal(handled, false);
    submitAssistantConversation(f.store, {id: chat.id, text: '制作', requestId: 'one'}, options);
    assert.equal(pending, 1);
    await settle();
    assert.equal(pending, 0);
    assert.match(readAssistantConversation(f.store, chat.id).messages.at(-1)!.text, /应用已关闭/);
  } finally {await f.close();}
});

test('新对话调整原执行器时，旧请求的回执不会把新回复写回旧对话', async () => {
  const f = await fixture();
  try {
    const old = createAssistantConversation(f.store, 'project', at);
    let release!: (reply: WechatReply) => void;
    const wait = new Promise<WechatReply>(resolve => {release = resolve;});
    const session = {id: 'session', senderId: 'desktop:project', ownerId: 'desktop', projectId: 'project', updatedAt: at, input: {text: '旧要求', messageId: 'chat-old'}} as Session;
    f.store.put('assistant-session', session.id, session);
    const options = {getProject: () => ({id: 'project'} as ProductionProject), handle: async (input: AssistantInput) => {recordAssistantMessage(f.store, {sessionId: session.id, conversationId: old.id, projectId: 'project', requestId: input.messageId, role: 'user', text: input.text, createdAt: at}); return wait;}, timestamp: () => next, emit() {}, storeClosed: () => false};
    submitAssistantConversation(f.store, {id: old.id, text: '旧要求', requestId: 'old'}, options);
    await settle();
    session.input = {...session.input!, messageId: 'chat-new', text: '新要求'};
    f.store.put('assistant-session', session.id, session);
    release({text: '其他新对话中的成片结果', projectId: 'project', files: ['/private/new.mp4']});
    await settle();
    const messages = readAssistantConversation(f.store, old.id).messages;
    assert.equal(messages.length, 2);
    assert.match(messages[1].text, /后续要求/);
    assert.doesNotMatch(JSON.stringify(messages), /成片结果|new.mp4/);
  } finally {await f.close();}
});

test('跨聊天失败重试优先找当前聊天相同正文的持久化编号，不能被其他聊天内存请求遮挡', () => {
  const failedOther = {conversationId: 'other', text: '继续制作', requestId: 'other-request'};
  const savedHere = {conversationId: 'here', text: '继续制作', requestId: 'saved-request'};
  let generated = 0;
  const create = () => `new-${++generated}`;
  assert.deepEqual(pendingChatSubmission(failedOther, savedHere, 'here', '继续制作', create), savedHere);
  assert.equal(generated, 0);
  assert.equal(pendingChatSubmission(failedOther, savedHere, 'here', '修改后正文', create).requestId, 'new-1');
  assert.equal(pendingChatSubmission(failedOther, savedHere, 'third', '继续制作', create).requestId, 'new-2');
  assert.deepEqual(pendingChatSubmission(savedHere, null, 'here', '继续制作', create), savedHere);
});

test('真实service接受聊天后同tick关闭仍保存失败回报，去重请求不会提前释放数据库', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-chat-close-'));
  const secret = {get: async () => undefined, set: async () => {}};
  let service: Awaited<ReturnType<typeof createProductionService>> | undefined;
  let modelCalls = 0;
  try {
    service = await createProductionService({
      dataDir: directory, ffmpeg: '/unused', ffprobe: '/unused', imageSecrets: secret, wechatSecrets: secret,
      core: {call: async action => {assert.equal(action, 'bootstrap'); return {skills: [], jobs: [], releases: []};}, runProduction: async () => {modelCalls++; throw new Error('Unexpected model call');}, runConversation: async () => {modelCalls++; throw new Error('Unexpected model call');}}, emit() {},
      createWechat: () => ({login: async () => ({url: '', qrCode: '', imageDataUrl: ''}), checkLogin: async () => ({connected: false, detail: ''}), start() {}, stop() {}, status: () => ({connected: false, detail: ''})}),
    });
    const project = await service.dispatch({action: 'projects.create', payload: {title: '关闭窗口验证', brief: '仅验证本地聊天生命周期'}}) as ProductionProject;
    const chat = await service.dispatch({action: 'conversations.create', payload: {projectId: project.id}}) as AssistantChat;
    const metadata = await service.dispatch({action: 'conversations.get', payload: {id: chat.id, metadataOnly: true}}) as AssistantChat;
    assert.deepEqual(metadata, chat);
    assert.equal('messages' in metadata, false);
    const submission = {action: 'conversations.message', payload: {id: chat.id, text: '先查看原项目', requestId: 'close-once'}};
    const accepted = service.dispatch(submission);
    const duplicate = service.dispatch(submission);
    service.close();
    assert.deepEqual(await accepted, {accepted: true, conversationId: chat.id});
    assert.deepEqual(await duplicate, {accepted: true, conversationId: chat.id});
    await settle();
    const reopened = new Store(path.join(directory, 'production'));
    try {
      const page = readAssistantConversation(reopened, chat.id);
      assert.equal(page.messages.length, 2);
      assert.equal(page.messages[0].text, '先查看原项目');
      assert.match(page.messages[1].text, /工作台已关闭/);
      assert.doesNotMatch(page.messages[1].text, /database.*closed|数据库.*关闭/i);
      assert.equal(modelCalls, 0);
      assert.equal(reopened.list<{state: string}>('assistant-chat-submission')[0].state, 'settled');
    } finally {reopened.close();}
  } finally {service?.close(); await fs.rm(directory, {recursive: true, force: true});}
});
