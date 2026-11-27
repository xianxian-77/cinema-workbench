import { test } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Bootstrap, SkillRecord, TestReport, TrainingJob } from "../src/shared/types";
import type { ProductionProject } from "../src/shared/production-types";
import { SkillPublishTab } from "../src/renderer/pages/skills/SkillPublishTab";
import { researchNextStep } from "../src/renderer/app/research-next-step";
import { JobNextStep } from "../src/renderer/pages/JobsPage";

const skill = { id: "current-skill", sourceJobId: "current-job", version: '0.1.0', quality: {structure: 'passed', behavior: 'passed', human: 'pending', coverage: 'partial'} } as SkillRecord;
const report = (round: number, passed: boolean): TestReport => ({ round, skillVersion: '0.1.0', createdAt: `2026-10-29T00:0${round}:00Z`, structure: "passed", behavior: passed ? "passed" : "failed", cases: [{ name: "角色原创替代", passed, detail: "需要修订角色提示词" }], summary: "" });
const job = (reports: TestReport[]): TrainingJob => ({ id: "current-job", skillId: "current-skill", status: "review", reports } as TrainingJob);

test("最新检查通过提供单一主动作，精确打开本次Skill复核页而不进行人工确认", () => {
  const current = job([report(2, true), report(1, false)]);
  const next = researchNextStep(current, skill);
  assert.equal(next.passed, true);
  assert.equal(next.report?.round, 2);
  assert.equal(next.status, "自动检查通过 · 待复核");
  const opened: unknown[] = [];
  const element = JobNextStep({ job: current, skill, onOpenSkill: (...values) => opened.push(values) });
  const markup = renderToStaticMarkup(element);
  assert.equal((markup.match(/<button/g) || []).length, 1);
  assert.match(markup, /查看并复核Skill/);
  assert.match(markup, /由你确认/);
  assert.doesNotMatch(markup, /角色原创替代|已人工确认|已绑定|自动发布/);
  const button = element!.props.children[2] as React.ReactElement<{ onClick: () => void }>;
  button.props.onClick();
  assert.deepEqual(opened, [["current-skill", "publish"]]);
});

test("未通过指向最新具体失败及修订路径，不引导人工通过", () => {
  const current = job([report(1, true), report(2, false)]);
  const opened: unknown[] = [];
  const element = JobNextStep({ job: current, skill, onOpenSkill: (...values) => opened.push(values) });
  const markup = renderToStaticMarkup(element);
  assert.match(markup, /第 2 轮未通过：角色原创替代/);
  assert.match(markup, /修订对应内容后重新试跑/);
  assert.match(markup, /查看并修订Skill/);
  assert.doesNotMatch(markup, /查看并复核Skill|等待人工检查|自动检查已通过/);
  assert.equal((markup.match(/<button/g) || []).length, 1);
  const button = element!.props.children[2] as React.ReactElement<{ onClick: () => void }>;
  button.props.onClick();
  assert.deepEqual(opened, [["current-skill", "files"]]);
});

test("没有当前Skill、所属任务不符或验证未完成时不会误跳别人的资产", () => {
  for (const candidate of [undefined, { ...skill, id: "other-skill" }, { ...skill, sourceJobId: "other-job" }]) {
    const markup = renderToStaticMarkup(JobNextStep({ job: job([report(1, true)]), skill: candidate, onOpenSkill() { assert.fail("must not navigate"); } }));
    assert.doesNotMatch(markup, /<button/);
    assert.match(markup, /未跳转到其他资产/);
  }
  const next = researchNextStep(job([]), skill);
  assert.equal(next.status, "尚待验证");
  assert.equal(next.tab, "files");
  assert.equal(next.passed, false);
  const inconsistent = { ...report(1, false), behavior: "passed" as const };
  assert.equal(researchNextStep(job([inconsistent]), skill).passed, false);
});

test('关联研究可从复核返回对应项目，未人工通过时禁止应用项目风格', () => {
  const data = {settings: {nasId: '', author: ''}} as Bootstrap;
  const projects = [{id: 'project-1', title: '暴躁厨房'}] as ProductionProject[];
  const render = (human: 'pending' | 'approved') => renderToStaticMarkup(React.createElement(SkillPublishTab, {
    data, projects, skill: {...skill, quality: {structure: 'passed', behavior: 'passed', human, coverage: 'partial'}}, busy: '',
    approve() {}, publishVersion: '0.1.0', setPublishVersion() {}, publishNotes: '', setPublishNotes() {}, publish() {},
    onApplyToProject() {}, onOpenProject() {},
  }));
  const pending = render('pending');
  assert.match(pending, /暴躁厨房/);
  assert.match(pending, /disabled="">应用到项目/);
  assert.match(pending, /返回项目/);
  const approved = render('approved');
  assert.match(approved, /<button class="button primary">应用到项目/);
  assert.match(approved, /发布到团队库为可选操作/);
  assert.match(approved, /disabled="">.*确认发布此版本/);
});

test('修改版本后旧通过报告只作历史，撤销人审保留当前自动验证', () => {
  const current = {...job([report(1, true)]), status: 'completed' as const};
  const edited = {...skill, version: '0.1.1', quality: {...skill.quality, behavior: 'unverified' as const, human: 'pending' as const}};
  const next = researchNextStep(current, edited);
  assert.equal(next.status, '产物已更新 · 待重新验证');
  assert.equal(next.action, '验证当前版本');
  assert.equal(next.tab, 'publish');
  assert.equal(next.passed, false);
  const markup = renderToStaticMarkup(React.createElement(SkillPublishTab, {
    data: {settings: {nasId: '', author: ''}, jobs: [current]} as Bootstrap,
    skill: edited, busy: '', approve() {}, validate() {}, publishVersion: edited.version, setPublishVersion() {}, publishNotes: '', setPublishNotes() {}, publish() {},
  }));
  assert.match(markup, /验证当前版本/);
  assert.match(markup, /历史版本记录/);
  assert.doesNotMatch(markup, /自动检查通过 · 待人工复核/);
  const revoked = researchNextStep({...current, status: 'review'}, {...skill, quality: {...skill.quality, human: 'pending'}});
  assert.equal(revoked.passed, true);
  assert.equal(revoked.status, '自动检查通过 · 待复核');
});
