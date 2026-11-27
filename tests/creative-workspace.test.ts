import assert from 'node:assert/strict';
import test from 'node:test';
import type { ProductionProjectSummary, ProductionTask } from '../src/shared/production-types';
import { filterWorkspaceTasks, sameWorkspaceDay, tasksForWorkspace, workspaceWeek, taskTimeRanges, taskRangesForDay, workspaceMonth, durationLabel } from '../src/renderer/production/workspace-model';

const task = (patch: Partial<ProductionTask>): ProductionTask => ({id: 'task', projectId: 'active', kind: 'video', targetId: '', status: 'completed', prompt: '', inputRevisionIds: [], createdAt: '2026-11-05T08:00:00Z', updatedAt: '2026-11-05T08:00:00Z', ...patch});
test('workspace excludes archived project tasks, includes child episodes, and sorts latest first', () => {
  const tasks = [task({id: 'older'}), task({id: 'archived', projectId: 'archived'}), task({id: 'episode', projectId: 'episode', updatedAt: '2026-11-06T08:00:00Z'})];
  const projects = [{id: 'active'}, {id: 'episode', parentProjectId: 'active'}] as ProductionProjectSummary[];
  assert.deepEqual(tasksForWorkspace(tasks, projects).map(task => task.id), ['episode', 'older']);
});

test('task usage excludes queued and unknown intervals and separates resumed work', () => {
  const events = [
    ['queued', '08:00'], ['running', '09:00'], ['pending', '09:30'], ['unknown', '10:00'],
    ['queued', '11:00'], ['running', '12:00'], ['completed', '13:30'],
  ].map(([status, time], i) => ({id: String(i), status: status as ProductionTask['status'], type: status, message: '', createdAt: `2026-11-05T${time}:00Z`}));
  const ranges = taskTimeRanges([task({events})], Date.parse('2026-11-05T18:00:00Z'));
  assert.equal(ranges.length, 2);
  assert.equal(ranges.reduce((total, range) => total + range.end - range.start, 0), 150 * 60000);
  assert.equal(durationLabel(150 * 60000), '2 小时 30 分钟');
});

test('task usage never fabricates a start from creation time; running ranges stop at now', () => {
  assert.deepEqual(taskTimeRanges([task({})], Date.now()), []);
  const start = Date.parse('2026-11-05T08:00:00Z');
  const events = [{id: 'start', type: 'running', status: 'running' as const, message: '', createdAt: new Date(start).toISOString()}];
  const ranges = taskTimeRanges([task({status: 'running', events})], start + 90000);
  assert.equal(ranges[0].end - ranges[0].start, 90000);
  assert.deepEqual(taskTimeRanges([task({status: 'running', events})], start - 1), []);
});

test('calendar clips overnight tasks at local midnight and includes all month days', () => {
  const day = new Date(2026, 10, 5, 12);
  const ranges = taskRangesForDay([{task: task({}), start: new Date(2026, 10, 4, 23).getTime(), end: new Date(2026, 10, 5, 2).getTime()}], day);
  assert.equal(ranges[0].end - ranges[0].start, 2 * 3600000);
  const days = workspaceMonth(new Date(2026, 10, 1));
  assert.equal(days.length % 7, 0);
  assert.equal(days[0].getDay(), 1);
  assert.equal(days.filter(date => date.getMonth() === 10).length, 30);
});
test('uncertain submission and paused work remain actionable, never normal processing or completion', () => {
  const tasks = [task({id: 'unknown', status: 'unknown'}), task({id: 'paused', status: 'queued', queuePaused: true}), task({id: 'ambiguous', status: 'completed', submissionState: 'unknown'}), task({id: 'done'}), task({id: 'running', status: 'running'}), task({id: 'cancelled', status: 'cancelled', submissionState: 'not-submitted'})];
  assert.deepEqual(filterWorkspaceTasks(tasks, 'attention').map(task => task.id), ['unknown', 'paused', 'ambiguous']);
  assert.deepEqual(filterWorkspaceTasks(tasks, 'processing').map(task => task.id), ['running']);
  assert.deepEqual(filterWorkspaceTasks(tasks, 'completed').map(task => task.id), ['done']);
});
test('calendar uses local days and Monday weeks across month and year boundaries', () => {
  const anchor = new Date(2027, 0, 1, 15);
  const days = workspaceWeek(anchor);
  assert.equal(days[0].getDay(), 1);
  assert.equal(days[0].getMonth(), 11);
  assert.equal(days[0].getDate(), 28);
  assert.equal(days[6].getFullYear(), 2027);
  assert.equal(days[6].getDate(), 3);
  assert.ok(sameWorkspaceDay(new Date(2027, 0, 1, 23, 59).toISOString(), anchor));
  assert.equal(sameWorkspaceDay('invalid', anchor), false);
  assert.equal(anchor.getHours(), 15);
});
