import {test} from 'node:test';
import assert from 'node:assert/strict';
import {enqueuePendingRequest, finishPendingReply, pendingRequestCapacityIssue, resolveCurrentControlRequest, selectPendingRequests} from '../src/main/production/assistant-pending-requests';
import {commitRequest, requestCompletionIssues, requestExecution} from '../src/main/production/assistant-request';
import {assistantLimits} from '../src/shared/assistant-limits';
import type {Session} from '../src/main/production/assistant-types';

function session(): Session {
  return {
    goal: '生成资产并采用全部图片', planningRequest: {text: '生成资产并采用全部图片'},
    execution: {objective: '生成资产并采用全部图片', revision: 1, needsReplan: false, steps: [], operations: []},
    requestState: {revision: 1, requiresChecklist: false, receipts: []},
  } as unknown as Session;
}

test('快速追问和重启不会丢失尚未提交的完整影片要求，继续也不能回旧采用目标', () => {
  let current = session();
  const instruction = {text: '保持写实、巨物巨构美学，研究用户指定影片并把借鉴方法补充到 Skill；不要只写片名。', workspaceReference: {kind: 'asset' as const, id: 'red', revisionId: 'red-v2', label: '红虫第2版'}};
  enqueuePendingRequest(current, instruction, 'film-request', 2);
  enqueuePendingRequest(current, {text: '你现在在做什么，为什么上一条会漏？'}, 'question', 3);
  finishPendingReply(current, ['question']);
  assert.equal(current.planningRequest?.text, '生成资产并采用全部图片');
  current = JSON.parse(JSON.stringify(current));
  enqueuePendingRequest(current, {text: '接着处理刚才没有完成的内容'}, 'resume', 4);
  resolveCurrentControlRequest(current);
  assert.deepEqual(current.candidateRequest, instruction);
  assert.equal(requestExecution(current)?.objective, instruction.text);
  assert.deepEqual(current.pendingRequests?.map(request => request.id), ['film-request']);
  assert.match(requestCompletionIssues(current).join(' '), /真实用户消息未核对/);
});

test('答复未声明结清的要求保持完整，问题可在后续显式结清', () => {
  const current = session();
  enqueuePendingRequest(current, {text: '研究影片并补充 Skill'}, 'film', 2);
  finishPendingReply(current);
  assert.equal(current.pendingRequests?.[0].input.text, '研究影片并补充 Skill');
  assert.equal(current.candidateRequest?.text, '研究影片并补充 Skill');
  assert.throws(() => finishPendingReply(current, ['invented']), /真实存在/);
  assert.equal(current.pendingRequests?.length, 1);
});

test('模型显式合并连续补充时保留全部真实消息与材料，提交前不覆盖原目标', () => {
  const current = session();
  enqueuePendingRequest(current, {text: '研究所选影片的空间与构图。', attachmentNotes: '影片片段说明'}, 'first', 2);
  enqueuePendingRequest(current, {text: '保留巨物美学，人物不要变脸。', attachmentNotes: '角色身份约束'}, 'second', 3);
  selectPendingRequests(current, {ids: ['second', 'first']});
  assert.equal(current.candidateRequest?.text, '研究所选影片的空间与构图。\n\n保留巨物美学，人物不要变脸。');
  assert.equal(current.candidateRequest?.attachmentNotes, '影片片段说明\n\n角色身份约束');
  assert.equal(current.planningRequest?.text, '生成资产并采用全部图片');
  commitRequest(current);
  assert.equal(current.pendingRequests?.length, 0);
  assert.match(current.planningRequest?.text || '', /研究所选影片.*\n\n保留巨物美学/);
});

test('后来的明确纠正可以替代旧待处理要求，不会随后执行被替代要求', () => {
  const current = session();
  enqueuePendingRequest(current, {text: '研究第一部影片'}, 'old', 2);
  enqueuePendingRequest(current, {text: '上条参考选错了，改用第二部影片并保留写实风格'}, 'correction', 3);
  selectPendingRequests(current, {ids: ['correction'], supersedes: ['old']});
  assert.equal(current.pendingRequests?.length, 2);
  commitRequest(current);
  assert.equal(current.planningRequest?.text, '上条参考选错了，改用第二部影片并保留写实风格');
  assert.deepEqual(current.pendingRequests, []);
  assert.equal(current.candidateRequestIds, undefined);
  assert.equal(current.candidateSupersedeIds, undefined);
});

test('队列满额时明确拒收额外要求，不能静默驱逐未处理原文', () => {
  const current = session();
  for (let index = 0; index < assistantLimits.pendingRequests; index++) enqueuePendingRequest(current, {text: `完整要求 ${index}`}, `request-${index}`, index);
  const snapshot = JSON.stringify(current);
  assert.match(pendingRequestCapacityIssue(current) || '', /完整保留/);
  assert.throws(() => enqueuePendingRequest(current, {text: '不该覆盖原要求'}, 'extra', 99), /完整保留/);
  assert.equal(JSON.stringify(current), snapshot);
});

test('即使规划选择过旧影片要求，恢复控制也只能结清本次控制消息', () => {
  const current = session();
  enqueuePendingRequest(current, {text: '研究影片并融入 Skill'}, 'film', 2);
  enqueuePendingRequest(current, {text: '继续之前的工作'}, 'resume', 3);
  current.humanTurn = 3;
  selectPendingRequests(current, {ids: ['film', 'resume']});
  resolveCurrentControlRequest(current);
  assert.deepEqual(current.pendingRequests?.map(request => request.id), ['film']);
  assert.equal(current.candidateRequest?.text, '研究影片并融入 Skill');
});
