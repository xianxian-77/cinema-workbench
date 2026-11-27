import {test} from 'node:test';
import assert from 'node:assert/strict';
import {summarizeAssistantSession} from '../src/main/production/assistant-overview';
import type {Session, SessionStatus} from '../src/main/production/assistant-types';

const at = '2026-10-30T00:00:00Z';

function session(status: SessionStatus): Session {
  return {id: 'overview', senderId: 'sender', epoch: 1, status, goal: '制作资产', steps: 1, history: [], failures: {}, auditedErrors: [], auditFindings: {}, auditRefusals: 0, dirtyProjects: [], dirtySkills: [], dirtyTrials: [], images: [], uncertain: [], outbox: [], activity: {action: 'planner', startedAt: at}, updatedAt: at};
}

test('assistant summaries expose activity only while the session is running', () => {
  assert.equal(summarizeAssistantSession(session('running')).currentAction, 'planner');
  for (const status of ['ready', 'waiting', 'review', 'paused', 'interrupted', 'blocked', 'complete', 'idle'] as const) {
    const saved = session(status);
    assert.equal(summarizeAssistantSession(saved).currentAction, undefined, status);
    saved.inFlight = {id: 'retained-call', action: 'assets.generate', input: {}, mutates: true};
    assert.equal(summarizeAssistantSession(saved).currentAction, undefined, status);
    assert.equal(summarizeAssistantSession(saved).hasPendingWork, true, status);
    assert.equal(saved.activity?.action, 'planner', status);
  }
});

test('running tool execution takes precedence over the planner while blocked errors and replies are preserved', () => {
  const running = session('running');
  running.inFlight = {id: 'active-call', action: 'assets.generate', input: {}, mutates: true};
  assert.equal(summarizeAssistantSession(running).currentAction, 'assets.generate');
  const blocked = session('blocked');
  blocked.lastReply = {text: '本次制作中断，请调整要求后继续。'};
  const overview = summarizeAssistantSession(blocked);
  assert.equal(overview.blockedReason, blocked.lastReply.text);
  assert.equal(overview.lastReply, blocked.lastReply.text);
  assert.equal(overview.currentAction, undefined);
});

test('已回答的临时查看不会覆盖仍待执行的制作要求标题', () => {
  const blocked = session('blocked');
  blocked.input = {senderId: 'sender', text: '快速查看结果'};
  blocked.planningRequest = {text: '调整项目风格并研究指定影片'};
  blocked.candidateRequest = {text: '调整项目风格并研究指定影片'};
  blocked.pendingRequests = [{id: 'unresolved', humanTurn: 1, input: blocked.candidateRequest}];
  assert.equal(summarizeAssistantSession(blocked).currentRequest, blocked.planningRequest.text);
  delete blocked.candidateRequest;
  assert.equal(summarizeAssistantSession(blocked).currentRequest, blocked.planningRequest.text);
});
