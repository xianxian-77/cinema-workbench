import assert from 'node:assert/strict';
import test from 'node:test';
import type {ModelGateway} from '../src/shared/model-execution';
import type {ProductionProject, ProductionTask} from '../src/shared/production-types';
import type {ProductionRuntime} from '../src/main/production/contracts';
import {cancelVideoPromptRevision, reviseVideoPrompt} from '../src/main/production/frame/video-revision';

const original = '沿用@图片1的暖光。盒盖颤动，触须探出。\n@图片2是前段尾帧。';
const request = {projectId: 'kitchen', segmentId: 'box', taskId: 'first', requestId: 'note-1', instructions: '虫子晚半拍，保留暖光'};

function fixture(runFrame: ModelGateway['runFrame']) {
  const project = {id: 'kitchen', frame: {programs: [
    {id: 'current', route: 'direct', segments: [{id: 'box', prompt: '现在的其他方案'}]},
    {id: 'old', route: 'direct', segments: [{id: 'box', prompt: '编译前正文'}]},
  ]}} as ProductionProject;
  const task: ProductionTask = {
    id: 'first', projectId: 'kitchen', kind: 'video', targetType: 'segment', targetId: 'box',
    status: 'completed', filePath: 'first.mp4', prompt: original, inputRevisionIds: ['box-image'],
    sourceDuration: 7, sourcePrompt: '编译前正文', inputImagePaths: ['box.png','tail.png'],
    frame: {segmentId: 'box', programId: 'old', inputSignature: 'old-signature', previousTaskId: 'previous', tailFramePath: 'tail.png'},
    createdAt: '', updatedAt: '',
  };
  const runtime = {
    active: new Map(), options: {core: {runFrame}},
    getProject: () => structuredClone(project), getTask: () => structuredClone(task),
    uid: () => 'model-call', projectRoot: () => '/project',
    resolveAsset: async (_id: string, filename: string) => ({filename: '/project/' + filename}),
    isClosed: () => false, closeStoreWhenIdle() {},
  } as unknown as ProductionRuntime;
  return {runtime, project, task};
}

test('a director note edits the viewed render’s submission and keeps unrelated text and references byte for byte', async () => {
  const {runtime, project, task} = fixture(async (_dir, prompt, _schema, options) => {
    const material = JSON.parse(prompt.slice(prompt.lastIndexOf('\n') + 1));
    assert.equal(options?.modelScope, 'video-codex');
    assert.equal(material.submittedPrompt, original);
    assert.equal(material.userRequest, request.instructions);
    assert.deepEqual(options?.images, ['/project/box.png', '/project/tail.png']);
    assert.match(material.references[1].role, /接续/);
    assert.doesNotMatch(prompt, /现在的其他方案|编译前正文/);
    return {text: JSON.stringify({summary: '触须晚半拍出现', referenceIssue: '盒沿图也露出了触须', edits: [
      {before: '盒盖颤动，触须探出。', after: '盒盖颤动两次，停半拍，触须探出。'},
    ]})};
  });
  const before = structuredClone({project, task});
  const draft = await reviseVideoPrompt(runtime, request);
  assert.equal(draft.prompt, original.replace('盒盖颤动，', '盒盖颤动两次，停半拍，'));
  assert.ok(draft.referenceIssue && draft.summary);
  assert.equal(draft.taskId, task.id);
  assert.deepEqual({project,task}, before);
  assert.equal(runtime.active.size, 0);
});

test('another segment or a white-model source is rejected before the model sees any images', async () => {
  const {runtime, project} = fixture(async () => assert.fail('unexpected model call'));
  await assert.rejects(reviseVideoPrompt(runtime, {...request, segmentId: 'another'}), /不属于当前片段/);
  project.frame!.programs[1].route = 'previs';
  await assert.rejects(reviseVideoPrompt(runtime, request), /图片＋提示词/);
});

test('a late model response after cancellation is discarded while a different request is left alone', async () => {
  let start!: () => void, finish!: () => void;
  const entered = new Promise<void>(resolve => {start = resolve;});
  const release = new Promise<void>(resolve => {finish = resolve;});
  let signal: AbortSignal | undefined;
  const {runtime} = fixture(async (_dir, _prompt, _schema, options) => {
    signal = options?.signal;
    start(); await release;
    return {text: ''};
  });
  const pending = reviseVideoPrompt(runtime, request);
  await entered;
  assert.equal(cancelVideoPromptRevision(runtime, {...request, requestId: 'other'}).cancelled, false);
  assert.equal(signal?.aborted, false);
  assert.equal(cancelVideoPromptRevision(runtime, request).cancelled, true);
  assert.equal(signal?.aborted, true);
  finish();
  await assert.rejects(pending, /已取消/);
  assert.equal(runtime.active.size, 0);
});

test('ambiguous local edits cannot rewrite the wrong occurrence', async () => {
  const {runtime} = fixture(async () => ({text: JSON.stringify({
    edits: [{before: '图片', after: '草图'}], summary: '修改引用', referenceIssue: '',
  })}));
  await assert.rejects(reviseVideoPrompt(runtime, request), /唯一对应/);
  assert.equal(runtime.active.size, 0);
});

test('a missing frozen image preserves original alias numbers and permits a text-only note', async () => {
  const {runtime} = fixture(async (_dir, prompt, _schema, options) => {
    assert.deepEqual(options?.images, []);
    assert.match(prompt, /仅有原提示词/);
    return {text: JSON.stringify({edits: [{before: '触须探出', after: '停一拍后触须探出'}], summary: '推迟探头', referenceIssue: '推测的画面问题'})};
  });
  runtime.resolveAsset = async (_id, file) => {
    if (file === 'tail.png') throw new Error('文件已移走');
    return {filename: file, root: '/project'};
  };
  const draft = await reviseVideoPrompt(runtime, request);
  assert.ok(draft.prompt.includes('@图片2'));
  assert.equal(draft.referenceIssue, undefined);
});

test('a text-only provider can revise motion timing after explicitly refusing image input', async () => {
  const calls: number[] = [];
  const {runtime} = fixture(async (_dir, _prompt, _schema, options) => {
    calls.push(options?.images?.length ?? 0);
    if (options?.images?.length) throw new Error('Model does not support image input');
    return {text: JSON.stringify({edits: [], summary: '原文已符合要求', referenceIssue: ''})};
  });
  const draft = await reviseVideoPrompt(runtime, request);
  assert.equal(draft.prompt, original);
  assert.deepEqual(calls, [2, 0]);
});
