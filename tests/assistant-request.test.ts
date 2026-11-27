import {test} from 'node:test';
import assert from 'node:assert/strict';
import {commitRequest, recordRequestReceipt, requestCompletionIssues, requestExecution, requirementIssues} from '../src/main/production/assistant-request';
import type {Session} from '../src/main/production/assistant-types';
import type {ExecutionRequirement, RequestReceipt} from '../src/shared/assistant-execution';
import {assistantLimits} from '../src/shared/assistant-limits';

function session(): Session {
  return {
    goal: '生成资产并采用全部图片',
    execution: {objective: '生成资产并采用全部图片', revision: 3, needsReplan: false, steps: [{title: '生成资产', status: 'completed'}], operations: [{action: 'assets.generate', at: '2026-10-30'}]},
    planningRequest: {text: '生成资产并采用全部图片'},
    requestState: {revision: 3, requiresChecklist: false, receipts: []},
    steps: 5,
  } as unknown as Session;
}

const research = (status: ExecutionRequirement['status'] = 'pending', evidenceIds: string[] = []): ExecutionRequirement => ({title: '研究所选影片并融入 Skill', kind: 'source-analysis', sourceName: '用户指定影片', status, evidenceIds});

test('声明的影片研究未完成时，只有读取也不能声称完成', () => {
  const current = session();
  current.requestState!.requirements = [research()];
  recordRequestReceipt(current, {action: 'skills.inspect', input: {id: 'skill-1'}}, {value: {id: 'skill-1', checks: []}}, false, 'inspect-receipt');
  assert.match(requestCompletionIssues(current).join(' '), /尚未完成：研究所选影片/);
});

test('写入片名、检查 Skill、另一影片来源与伪造 ID 均不能充当指定影片研究', () => {
  const receipts: RequestReceipt[] = [
    {id: 'write', action: 'skills.write', mutation: true},
    {id: 'inspect', action: 'skills.inspect', mutation: false},
    {id: 'other-film', action: 'jobs.get', mutation: false, sources: [{id: 'source-2', name: '另一部影片', sampledFrames: 8}]},
  ];
  for (const evidenceIds of [['write'], ['inspect'], ['other-film'], ['invented']]) {
    assert.ok(requirementIssues([research('completed', evidenceIds)], receipts).length > 0);
  }
  receipts.push({id: 'actual-film', action: 'jobs.get', mutation: false, sources: [{id: 'source-1', name: '用户指定影片', sampledFrames: 12}]});
  assert.deepEqual(requirementIssues([research('completed', ['actual-film'])], receipts), []);
});

test('来源依据仅记录实际完成研究返回的文件或 URL 采样帧', () => {
  const current = session();
  const job = {id: 'job-1', skillId: 'skill-1', status: 'review', sources: [
    {id: 'actual', name: '用户指定影片', kind: 'file', status: 'ready', frames: [{id: 'frame-1'}]},
    {id: 'description', name: '只有片名', kind: 'text', status: 'ready', frames: [{id: 'fake'}]},
    {id: 'empty', name: '没有采样', kind: 'url', status: 'ready', frames: []},
    {id: 'failed', name: '失败来源', kind: 'url', status: 'failed', frames: [{id: 'old-frame'}]},
  ]};
  recordRequestReceipt(current, {action: 'jobs.get', input: {id: 'job-1'}}, {value: {...job, status: 'running'}}, false, 'running');
  recordRequestReceipt(current, {action: 'skills.inspect', input: {id: 'skill-1'}}, {value: job}, false, 'inspect');
  recordRequestReceipt(current, {action: 'jobs.get', input: {id: 'job-1'}}, {value: job}, false, 'actual');
  assert.equal(current.requestState!.receipts[0].sources, undefined);
  assert.equal(current.requestState!.receipts[1].sources, undefined);
  assert.deepEqual(current.requestState!.receipts[2].sources, [{id: 'actual', name: '用户指定影片', sampledFrames: 1}]);
});

test('临时问题保持原请求，明确提交的新请求保留全部要求并清理旧审批', () => {
  const current = session();
  current.pending = {action: 'assets.adoptAll', input: {projectId: 'project-1'}, version: 'old', message: '旧图片待采用'};
  current.presentation = {text: '旧图片', files: []};
  current.progressGuard = {stagnant: assistantLimits.progressStop, readAttempts: assistantLimits.progressReadStop, observations: []};
  current.candidateRequest = {text: '写实巨构风格，并研究用户指定影片补充到 Skill'};
  const projected = requestExecution(current)!;
  assert.equal(current.planningRequest?.text, '生成资产并采用全部图片');
  assert.equal(current.pending?.action, 'assets.adoptAll');
  assert.equal(projected.objective, current.candidateRequest.text);
  assert.equal(projected.revision, 4);
  assert.equal(projected.operations.length, 1);
  commitRequest(current);
  assert.equal(current.goal, '生成资产并采用全部图片');
  assert.equal(current.planningRequest?.text, '写实巨构风格，并研究用户指定影片补充到 Skill');
  assert.equal(current.execution?.objective, current.planningRequest?.text);
  assert.equal(current.requestState?.requiresChecklist, true);
  assert.equal(current.requestState?.revision, 4);
  assert.equal(current.pending, undefined);
  assert.equal(current.presentation, undefined);
  assert.equal(current.progressGuard, undefined);
  assert.equal(current.candidateRequest, undefined);
  assert.equal(current.steps, 0);
});

test('新请求不能借用上一轮凭据，候选请求实际查询的依据随提交保留', () => {
  const current = session();
  current.requestState!.receipts = [{id: 'previous-write', action: 'skills.write', mutation: true}];
  current.candidateRequest = {text: '补充当前新的影片研究要求'};
  recordRequestReceipt(current, {action: 'skills.inspect', input: {id: 'skill-1'}}, {value: {id: 'skill-1'}}, false, 'current-inspection');
  commitRequest(current);
  assert.deepEqual(current.requestState!.receipts.map(item => item.id), ['current-inspection']);
  assert.match(requirementIssues([{title: '本轮补充', kind: 'result', status: 'completed', evidenceIds: ['previous-write']}], current.requestState!.receipts).join(' '), /缺少本轮实际操作依据/);
});

test('长工作流保留已经核对的依据，并限制无关近期凭据大小', () => {
  const current = session();
  current.requestState!.requirements = [{title: '保存本轮补充', kind: 'result', status: 'completed', evidenceIds: ['first-write']}];
  recordRequestReceipt(current, {action: 'skills.write', input: {id: 'skill-1'}}, {value: {saved: true}}, true, 'first-write');
  for (let index = 0; index < assistantLimits.requestReceipts * 3; index++) {
    recordRequestReceipt(current, {action: 'projects.get', input: {id: `project-${index}`}}, {value: {id: index}}, false, `read-${index}`);
  }
  assert.equal(current.requestState!.receipts.length, assistantLimits.requestReceipts + 1);
  assert.equal(current.requestState!.receipts[0].id, 'first-write');
  assert.deepEqual(requestCompletionIssues(current), []);
});

test('普通只读答复无需计划，改动后的新请求必须逐项核对', () => {
  const current = session();
  current.requestState!.requiresChecklist = true;
  recordRequestReceipt(current, {action: 'projects.get', input: {id: 'project-1'}}, {value: {title: '项目'}}, false, 'read');
  assert.deepEqual(requestCompletionIssues(current), []);
  recordRequestReceipt(current, {action: 'skills.write', input: {id: 'skill-1'}}, {value: {saved: true}}, true, 'write');
  assert.match(requestCompletionIssues(current).join(' '), /逐项核对/);
});
