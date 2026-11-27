import {test} from 'node:test';
import assert from 'node:assert/strict';
import {observeAssistantProgress, type AssistantProgressState} from '../src/main/production/assistant-progress-guard';
import {assistantLimits} from '../src/shared/assistant-limits';

const read = (action = 'projects.get', input: unknown = {id: 'project-1'}, result: unknown = {id: 'project-1', status: 'ready'}) => ({kind: 'tool' as const, action, input, result, mutation: false});

test('交替重复读取相同证据会警告并在重启后有限暂停', () => {
  let state: AssistantProgressState | undefined;
  let warning = false;
  let stopped = false;
  for (let index = 0; index < assistantLimits.progressStop + 3; index++) {
    const observed = observeAssistantProgress(state, index % 2 ? read('skills.inspect', {id: 'skill-1'}, {id: 'skill-1', checks: []}) : read());
    state = JSON.parse(JSON.stringify(observed.state));
    warning ||= observed.decision === 'warn';
    if (observed.decision === 'stop') {stopped = true; break;}
  }
  assert.equal(warning, true);
  assert.equal(stopped, true);
  assert.equal(state?.observations.length, 2);
});

test('读取对象的实际变化与成功修改重置停滞，计划重写不算实际修改', () => {
  let state = observeAssistantProgress(undefined, read()).state;
  for (let index = 0; index < assistantLimits.progressWarning; index++) state = observeAssistantProgress(state, read()).state;
  const changed = observeAssistantProgress(state, read('projects.get', {id: 'project-1'}, {id: 'project-1', status: 'completed'}));
  assert.equal(changed.state.stagnant, 0);
  assert.equal(changed.state.readAttempts, state.readAttempts + 1);
  const planned = observeAssistantProgress(changed.state, {kind: 'tool', action: 'execution.plan', input: {revision: 3}, result: {}, mutation: true});
  assert.equal(planned.state.stagnant, 1);
  const written = observeAssistantProgress(planned.state, {kind: 'tool', action: 'skills.write', input: {id: 'skill-1'}, result: {saved: true}, mutation: true});
  assert.equal(written.state.stagnant, 0);
  assert.equal(written.state.readAttempts, 0);
});

test('换查询参数但结果不变无法绕过停滞检查，哈希不保留原文', () => {
  let state: AssistantProgressState | undefined;
  let decision = 'continue';
  for (let index = 0; index < assistantLimits.progressStop + 1; index++) {
    const observed = observeAssistantProgress(state, read('projects.get', {id: 'private-project', query: index}, {secret: 'private-data'}));
    state = observed.state;
    decision = observed.decision;
  }
  assert.equal(decision, 'stop');
  assert.doesNotMatch(JSON.stringify(state), /private|projects|get|secret/);
  assert.ok(state?.observations.every(entry => /^[a-f0-9]{64}$/.test(entry.key) && /^[a-f0-9]{64}$/.test(entry.output)));
});

test('完成被拒绝与更新计划交替出现仍有限暂停', () => {
  let state: AssistantProgressState | undefined;
  let decision = 'continue';
  for (let index = 0; index < assistantLimits.progressStop; index++) {
    const observed = observeAssistantProgress(state, index % 2 ? {kind: 'refusal', reason: `未完成检查 ${index}`} : {kind: 'tool', action: 'execution.plan', input: {revision: index}, result: {updated: index}, mutation: true});
    state = observed.state;
    decision = observed.decision;
  }
  assert.equal(decision, 'stop');
});

test('同一请求反复成功写入相同参数不能靠版本变化重置预算，真实新编辑可以推进', () => {
  let state: AssistantProgressState | undefined;
  let stopped = false;
  for (let index = 0; index < assistantLimits.progressStop + 2; index++) {
    const written = observeAssistantProgress(state, {kind: 'tool', action: 'skills.write', input: {id: 'skill-1', content: 'same-content'}, result: {version: index}, mutation: true});
    state = JSON.parse(JSON.stringify(written.state));
    if (written.decision === 'stop') {stopped = true; break;}
    const observed = observeAssistantProgress(state, read());
    state = observed.state;
    if (observed.decision === 'stop') {stopped = true; break;}
  }
  assert.equal(stopped, true);
  const changed = observeAssistantProgress(state, {kind: 'tool', action: 'skills.write', input: {id: 'skill-1', content: 'new-content'}, result: {version: 'new'}, mutation: true});
  assert.equal(changed.decision, 'continue');
  assert.equal(changed.state.stagnant, 0);
  assert.equal(changed.state.readAttempts, 0);
});

test('不断变化的只读结果也有总预算，观察哈希有界', () => {
  let state: AssistantProgressState | undefined;
  let decision = 'continue';
  for (let index = 0; index < assistantLimits.progressReadStop; index++) {
    const observed = observeAssistantProgress(state, read('jobs.get', {id: index}, {id: index, timestamp: index}));
    state = observed.state;
    decision = observed.decision;
  }
  assert.equal(decision, 'stop');
  assert.equal(state?.stagnant, 0);
  assert.ok((state?.observations.length || 0) <= assistantLimits.progressObservations);
});

test('原生后台等待不消耗检查预算，字段顺序变化不伪装成新结果', () => {
  const initial = observeAssistantProgress(undefined, read('jobs.get', {id: 'job-1'}, {id: 'job-1', status: 'ready'}));
  let state = initial.state;
  for (let index = 0; index < 100; index++) state = observeAssistantProgress(state, {...read('jobs.get', {id: 'job-1'}, {status: 'running', progress: index}), waiting: true}).state;
  assert.deepEqual(state, initial.state);
  const reordered = observeAssistantProgress(state, read('jobs.get', {id: 'job-1'}, {status: 'ready', id: 'job-1'}));
  assert.equal(reordered.state.stagnant, 1);
});
