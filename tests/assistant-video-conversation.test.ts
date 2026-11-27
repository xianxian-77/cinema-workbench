import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {Store} from '../src/main/core/store';
import {createProductionService} from '../src/main/production/service';
import type {AssistantChat, AssistantChatPage} from '../src/shared/assistant-conversations';
import type {ProductionProject} from '../src/shared/production-types';

test('原对话按当前历史视频讨论或改稿，只有主动改稿才保存可重出的候选', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-video-conversation-'));
  const secret = {get: async () => undefined, set: async () => {}};
  const submittedPrompt = '@图片1 她到门口，转身。';
  const question = '能等门关上再回头吗？先讨论。';
  const userNote = '按刚才说的改。';
  const summary = '把转身移到关门之后。';
  const decisions = [
    {kind: 'complete', action: '', input: '{}', message: '可以用原提示词调整转身时机。'},
    {kind: 'tool', action: 'frame.script.save', input: JSON.stringify({text: '误写剧本'}), message: ''},
    {kind: 'tool', action: 'frame.video.revisePrompt', input: '{}', message: ''},
  ];
  let previewCalls = 0;
  const service = await createProductionService({dataDir: directory, ffmpeg: '/unused', ffprobe: '/unused', imageSecrets: secret,
    wechatSecrets: secret, emit() {}, core: {
      call: async () => ({skills: [], jobs: [], releases: []}),
      runConversation: async (_directory, prompt, _schema, options) => {
        assert.equal(options?.modelScope, 'video-codex');
        assert.match(prompt, /当前视频版本/);
        const tools = options?.workbenchTools || [];
        assert.ok(tools.some(tool => tool.name === 'frame.video.revisePrompt'));
        assert.ok(!tools.some(tool => tool.mutates || tool.approval || tool.name === 'approval.respond'));
        const decision = decisions.shift();
        assert.ok(decision, '讨论或草稿已经返回，不应继续执行');
        return {text: JSON.stringify({...decision, attachments: 'none'})};
      },
      runProduction: async (_directory, prompt, _schema, options) => {
        assert.equal(options?.modelScope, 'video-codex');
        previewCalls++;
        const material = JSON.parse(prompt.split('\n').at(-1)!);
        assert.equal(material.submittedPrompt, submittedPrompt);
        assert.equal(material.userRequest, userNote);
        assert.equal(material.precedingDiscussion?.user, question);
        assert.match(material.precedingDiscussion?.assistant, /调整转身时机/);
        return {text: JSON.stringify({edits: [{before: '转身。', after: '关门后回头。'}], summary, referenceIssue: ''})};
      },
    }, createWechat: () => ({login: async () => ({url: '', qrCode: '', imageDataUrl: ''}), checkLogin: async () => ({connected: false, detail: ''}), start() {}, stop() {}, status: () => ({connected: false, detail: ''})})});
  const store = new Store(path.join(directory, 'production'));
  t.after(async () => {service.close(); store.close(); await fs.rm(directory, {recursive: true, force: true});});
  const project = await service.dispatch({action: 'projects.create', payload: {title: '门口的动作', workflow: 'frame-v1'}}) as ProductionProject;
  const chat = await service.dispatch({action: 'conversations.create', payload: {projectId: project.id}}) as AssistantChat;
  const task = {id: 'video-v1', projectId: project.id, kind: 'video', targetType: 'segment', targetId: 'segment',
    status: 'completed', inputRevisionIds: ['ref-1'], prompt: submittedPrompt, filePath: 'old.mp4',
    frame: {programId: 'archived-program', segmentId: 'segment', inputSignature: 'original'}, createdAt: '2026-10-01', updatedAt: '2026-10-01'};
  store.put('task', task.id, task);
  store.put('task', 'video-v2', {...task, id: 'video-v2', createdAt: '2026-10-02', prompt: '另一版采用的提示词。'});
  const reference = {kind: 'video', id: task.targetId, revisionId: task.id, label: '显示名称'};
  const submit = (text: string, requestId: string, target = reference) =>
    service.dispatch({action: 'conversations.message', payload: {id: chat.id, text, requestId, modelScope:'video-codex', reference: target}});
  async function response(requestId: string) {
    for (let i = 0; i < 150; i++) {
      const page = await service.dispatch({action: 'conversations.get', payload: {id: chat.id}}) as AssistantChatPage;
      const reply = page.messages.find(message => message.role === 'assistant' && message.requestId === 'chat-' + requestId);
      if (reply) return reply;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    throw new Error('未收到对话回报');
  }
  await assert.rejects(submit('看一下', 'wrong', {...reference, id: 'another-segment'}), /不属于/);
  await submit(question, 'question');
  const answer = await response('question');
  assert.match(answer.text, /可以用原提示词/);
  assert.equal(answer.result?.videoRevision, undefined);
  assert.equal(previewCalls, 0);
  const text = userNote + '\n\n〔引用产出〕视频 v1';
  await submit(text, 'note');
  const proposal = await response('note');
  assert.match(proposal.text, /把转身移到关门之后/);
  assert.ok(proposal.result?.videoRevision?.requestId);
  assert.deepEqual(proposal.result.videoRevision, {projectId: project.id, taskId: task.id, segmentId: task.targetId,
    requestId: proposal.result.videoRevision.requestId, summary, prompt: '@图片1 她到门口，关门后回头。'});
  await submit(text, 'note');
  assert.deepEqual((await response('note')).result, proposal.result);
  assert.equal(store.get<ProductionProject>('project', project.id)?.script, project.script);
  assert.deepEqual(store.get('task', task.id), task);
  assert.equal(store.list('task').length, 2);
  assert.equal(previewCalls, 1);
  assert.deepEqual(decisions, []);
});
