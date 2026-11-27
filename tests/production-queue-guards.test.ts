import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blocksNewSubmission, hasUnresolvedSubmission } from '../src/main/production/queue';
import type { ProductionTask } from '../src/shared/production-types';

const task = (patch: Partial<ProductionTask> = {}): ProductionTask => ({
  id: 'task-1',
  projectId: 'project-1',
  targetId: 'shot-1',
  kind: 'image',
  status: 'queued',
  prompt: '',
  inputRevisionIds: [],
  createdAt: '2026-10-30T00:00:00Z',
  updatedAt: '2026-10-30T00:00:00Z',
  ...patch,
} as ProductionTask);

test('排队中的任务没有未确认提交', () => {
  assert.equal(hasUnresolvedSubmission(task()), false);
});

test('状态未知的任务视为提交结果不明', () => {
  assert.equal(hasUnresolvedSubmission(task({status: 'unknown'})), true);
});

test('提交状态未知或提交中的任务视为结果不明', () => {
  assert.equal(hasUnresolvedSubmission(task({submissionState: 'unknown'})), true);
  assert.equal(hasUnresolvedSubmission(task({submissionState: 'submitting'})), true);
});

test('人工核对过的任务不再视为结果不明', () => {
  assert.equal(hasUnresolvedSubmission(task({status: 'unknown', remoteResolution: 'failed'})), false);
});

test('已取消但已提交远端的任务视为结果不明', () => {
  assert.equal(hasUnresolvedSubmission(task({status: 'cancelled', submissionState: 'submitted'})), true);
  assert.equal(hasUnresolvedSubmission(task({status: 'cancelled', remoteId: 'remote-1'})), true);
});

test('排队、运行与等待中的任务阻塞新的提交', () => {
  assert.equal(blocksNewSubmission(task({status: 'queued'})), true);
  assert.equal(blocksNewSubmission(task({status: 'running'})), true);
  assert.equal(blocksNewSubmission(task({status: 'pending'})), true);
  assert.equal(blocksNewSubmission(task({status: 'unknown'})), true);
});

test('已完成与失败的任务不阻塞新的提交', () => {
  assert.equal(blocksNewSubmission(task({status: 'completed'})), false);
  assert.equal(blocksNewSubmission(task({status: 'failed'})), false);
});

test('已取消且从未提交的图片任务不阻塞新的提交', () => {
  assert.equal(blocksNewSubmission(task({status: 'cancelled', kind: 'image'})), false);
});

test('已取消但提交状态不明的视频任务仍阻塞新的提交', () => {
  assert.equal(blocksNewSubmission(task({status: 'cancelled', kind: 'video'})), true);
});

test('已取消且已提交远端的视频任务阻塞新的提交', () => {
  assert.equal(blocksNewSubmission(task({status: 'cancelled', kind: 'video', submissionState: 'submitted'})), true);
});
