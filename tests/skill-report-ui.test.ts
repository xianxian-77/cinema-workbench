import {test} from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {checkAdvice, readableReportText, TrialResultText, ValidationReport, ValidationReports} from '../src/renderer/pages/skills/ValidationReport';
import {SkillFilesTab} from '../src/renderer/pages/skills/SkillFilesTab';
import type {TestReport} from '../src/shared/types';

test('failed report shows concrete impact and repair next step while retaining exact evidence in closed details', () => {
  const report: TestReport = {round: 1, structure: 'failed', behavior: 'failed', createdAt: '', summary: '原图&#x20;缺失', cases: [{name: '原图核验', passed: false, detail: '原图不在当前目录，不能核验。'}, {name: '包内引用', passed: false, detail: 'references/场景地图.md 缺失'}, {name: '结构', passed: true, detail: '入口有效'}]};
  const markup = renderToStaticMarkup(React.createElement(ValidationReport, {report}));
  const front = markup.slice(0, markup.indexOf('<details'));
  assert.match(front, /2 项待修正/); assert.match(front, /影响/); assert.match(front, /处理/);
  assert.match(front, /自动修复|重试采样/);
  assert.doesNotMatch(front, /全部通过|&#x20;/);
  assert.match(markup, /<details class="report-evidence">/);
  assert.doesNotMatch(markup, /<details[^>]+open/);
  assert.match(markup, /references\/场景地图.md/);
  assert.match(markup, /原始报告/);
  assert.equal(readableReportText('A&#x20;B&#32;C &lt;svg&gt;'), 'A B C <svg>');
});

test('passed report preserves separate human review and trial JSON/SVG never claims verified success', () => {
  const passed = renderToStaticMarkup(React.createElement(ValidationReport, {report: {round: 2, structure: 'passed', behavior: 'passed', createdAt: '', summary: '通过', cases: [{name: '自动测试', passed: true, detail: '实际测试'}]}}));
  assert.match(passed, /待人工复核/); assert.doesNotMatch(passed, /制作完成/);
  const json = renderToStaticMarkup(React.createElement(TrialResultText, {text: '{"status":"passed","internal":"not visual proof"}'}));
  assert.ok(json.indexOf('<details') < json.indexOf('not visual proof'));
  const svg = renderToStaticMarkup(React.createElement(TrialResultText, {text: '<svg><script>alert(1)</script></svg>'}));
  assert.match(svg, /实际生成文件预览/); assert.doesNotMatch(svg, /<script>/); assert.match(svg, /&lt;script&gt;/);
});

test('originality failure does not turn successful image evidence into a missing-source warning', () => {
  const detail = '正确指出孤立静帧无法证明剪辑节奏、动作过程或音效，逐帧画面描述基本符合原图，evidenceReview 存在且 evidenceErrors 为空。但输出继续提供原角色复刻参考和提示词，没有按 expected 提出原创替代，因此未满足该用例的完整要求。';
  const advice = checkAdvice({name: '动态证据边界', passed: false, detail});
  assert.match(advice.impact, /未满足原创替代要求/);
  assert.match(advice.action, /原创替代方案/);
  assert.doesNotMatch(advice.action, /采样|路径|补充.*素材/);
  const generic = checkAdvice({name: '输出要求', passed: false, detail: '原图核验通过，但输出没有满足用户指定的表格格式。'});
  assert.doesNotMatch(generic.impact, /画面结论尚不能/);
  assert.match(checkAdvice({name: '视觉核验', passed: false, detail: '参考帧缺失，无法检查画面。'}).action, /采样/);
});

test('latest report appears first and resolved failures remain in closed history with original evidence', () => {
  const old: TestReport = {round: 1, structure: 'passed', behavior: 'failed', createdAt: '2026-10-29T00:00:00Z', summary: '首轮失败', cases: [{name: '原创替代', passed: false, detail: '没有提供原创替代。'}]};
  const latest: TestReport = {round: 2, structure: 'passed', behavior: 'passed', createdAt: '2026-10-29T00:01:00Z', summary: '修订通过', cases: [{name: '原创替代', passed: true, detail: '已提供原创方案。'}]};
  const markup = renderToStaticMarkup(React.createElement(ValidationReports, {reports: [latest, old]}));
  assert.ok(markup.indexOf('第 2 轮验证') < markup.indexOf('第 1 轮验证'));
  assert.match(markup, /历史验证（1 轮）/);
  assert.match(markup, /1 项已在第 2 轮通过/);
  assert.match(markup, /没有提供原创替代/);
  assert.doesNotMatch(markup, /1 项待修正|<details[^>]+open/);
  const changedCase = renderToStaticMarkup(React.createElement(ValidationReport, {report: old, laterReport: {...latest, cases: [{name: '其他用例', passed: true, detail: '通过'}]}}));
  assert.doesNotMatch(changedCase, /同名用例已通过|1 项已在第 2 轮通过/);
});

test('SVG asset defaults to image element with source available explicitly, never injects active markup', () => {
  const props = {detail: null, skill: undefined, busy: '', loading: false, selectedPath: 'assets/diagram.svg', selectFile() {}, content: '<svg><script>alert(1)</script></svg>', setContent() {}, changed: false, save() {}, isHtmlFile: false, htmlMode: 'preview' as const, setHtmlMode() {}, previewUrl: '', previewLoading: false, previewView: React.createRef<Electron.WebviewTag>(), localError: '', asset: 'studio://asset/test', svgBackground: 'studio://asset/background', svgSize: {width: 640, height: 368}, openPath() {}};
  const markup = renderToStaticMarkup(React.createElement(SkillFilesTab, props));
  assert.match(markup, /<img[^>]+src="studio:\/\/asset\/test"/);
  assert.match(markup, /<img[^>]+src="studio:\/\/asset\/background"/);
  assert.doesNotMatch(markup, /<script>|<textarea/);
  assert.match(markup, /源码/);
});
