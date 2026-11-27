import { test } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Bootstrap, TrainingJob } from "../src/shared/types";
import { sourceFailure, trainingRecovery } from "../src/renderer/app/source-diagnostics";
import { collectCenterTasks } from "../src/renderer/app/task-center-state";
import { JobFailure, JobRecovery, JobsView } from "../src/renderer/pages/JobsPage";
import { checkAdvice } from "../src/renderer/pages/skills/ValidationReport";

test("来源错误仅按日志区分 TLS、HTTP、登录和超时，不将普通 I/O 错误猜成握手失败", () => {
  assert.match(sourceFailure("Unable to negotiate TLS/SSL session: -9806").reason, /TLS/);
  assert.match(sourceFailure("HTTP error 403 Forbidden").reason, /拒绝访问/);
  assert.match(sourceFailure("HTTP error 503 Service Unavailable").reason, /503/);
  assert.match(sourceFailure("Please sign in to view").reason, /登录/);
  assert.match(sourceFailure("Connection timed out").reason, /超时/);
  assert.equal(sourceFailure("Input/output error").reason, "来源未能读取");
  assert.doesNotMatch(sourceFailure("HTTP error 403 Forbidden").reason, /需要登录/);
});

test("模型图片检查等待显示真实原因和重试时间，保留采样但不冒充分析完成", () => {
  const job = {
    id: "research", title: "风格研究", status: "queued", stage: "检查模型图片能力", round: 1, maxRounds: 3,
    createdAt: "2026-10-29T00:00:00Z", updatedAt: "2026-10-29T00:00:00Z", logs: [], reports: [],
    request: { template: "film", goal: "研究摄影", sources: [] },
    sources: [{ id: "source", name: "电影", status: "ready", detail: "实际采样 60 帧", frames: Array.from({ length: 60 }, (_, index) => ({ id: `frame-${index}`, seconds: index, path: `frames/${index}.jpg` })) }],
    retry: { attempts: 1, retryAt: "2026-10-29T00:01:00Z", reason: "network", lastError: "vision probe timed out" },
  } as unknown as TrainingJob;
  const recovery = trainingRecovery(job)!;
  assert.equal(recovery.waiting, true);
  assert.equal(recovery.label, "网络重连");
  assert.match(recovery.next, /超时.*后自动继续原研究.*可暂停/);
  assert.match(recovery.next, new RegExp(recovery.retryTime));
  const markup = renderToStaticMarkup(React.createElement(JobRecovery, { job }));
  assert.match(markup, /视觉分析完成后才进入复核/);
  assert.match(markup, /vision probe timed out/);
  assert.doesNotMatch(markup, /<details[^>]*\bopen/);
  const task = collectCenterTasks(null, [job], [])[0];
  assert.equal(task.group, "active");
  assert.equal(task.status, "网络重连");
  assert.match(task.next, /自动继续原研究/);
  const data = { jobs: [job], settings: { provider: { hasKey: true } } } as unknown as Bootstrap;
  const full = renderToStaticMarkup(React.createElement(JobsView, { data, busy: "", run: async (_name, operation) => operation(), async refresh() {}, navigate() {}, selectedId: job.id, setSelectedId() {} }));
  assert.match(full, /检查模型图片能力/);
  assert.match(full, /暂停研究/);
  assert.match(full, /60<!-- --> 帧|60 帧|60/);
  assert.doesNotMatch(full, /待人工复核|继续研究<\/button>/);
  for (const status of ["stopped", "failed"] as const) {
    const stopped = { ...job, status };
    const state = trainingRecovery(stopped)!;
    assert.equal(state.waiting, false);
    const task = collectCenterTasks(null, [stopped], [])[0];
    assert.equal(task.group, "attention");
    assert.doesNotMatch(task.next, /后自动继续/);
  }
  const exhausted = { ...job, status: "failed" as const, retry: { ...job.retry!, attempts: 5 } };
  const exhaustedMarkup = renderToStaticMarkup(React.createElement(JobsView, { data: { ...data, jobs: [exhausted] }, busy: "", run: async (_name, operation) => operation(), async refresh() {}, navigate() {}, selectedId: job.id, setSelectedId() {} }));
  assert.match(exhaustedMarkup, /检查服务后继续/);
  assert.match(exhaustedMarkup, /已自动等待 5 次/);
  assert.doesNotMatch(exhaustedMarkup, /后自动继续原研究/);
  assert.equal(trainingRecovery({ ...job, status: "running" })?.next, "");
});

test("失败研究显示具体来源和原任务恢复路径，原始 TLS 日志折叠，不再强制新建", () => {
  const job = { id: "research", title: "暴躁厨房 · 项目风格", status: "failed", updatedAt: "now", error: "所有来源都未能读取，请新建任务", sources: [{ id: "S001", name: "影片来源.m3u8", status: "failed", detail: "Unable to negotiate TLS/SSL session: -9806", frames: [] }] } as unknown as TrainingJob;
  const markup = renderToStaticMarkup(React.createElement(JobFailure, { job }));
  const front = markup.slice(0, markup.indexOf("<details"));
  assert.match(front, /影片来源.m3u8/);
  assert.match(front, /TLS 安全连接失败/);
  assert.match(markup, /继续研究/);
  assert.match(markup, /无需新建任务/);
  assert.doesNotMatch(front, /-9806|请新建任务/);
  assert.doesNotMatch(markup, /<details[^>]*\bopen/);
  assert.match(markup, /-9806/);
  const task = collectCenterTasks(null, [job], [])[0];
  assert.match(task.next, /影片来源.m3u8.*TLS.*继续原研究/);
  const advice = checkAdvice({ name: "来源读取", passed: false, detail: job.sources[0].detail });
  assert.match(advice.action, /继续原研究/);
  assert.doesNotMatch(advice.action, /跳过证书|禁用.*TLS/);
});
