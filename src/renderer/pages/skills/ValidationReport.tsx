import {CheckCircle2, CircleAlert} from 'lucide-react';
import type {TestCaseResult, TestReport} from '../../../shared/types';
import {Badge, SectionHeading} from '../../app/shared';
import {sourceFailure} from '../../app/source-diagnostics';

export function readableReportText(value: string): string {
  return value.replace(/&#x([0-9a-f]+);|&#(\d+);/gi, (whole, hexadecimal, decimal) => {
    const code = Number.parseInt(hexadecimal || decimal, hexadecimal ? 16 : 10);
    return Number.isFinite(code) && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : whole;
  }).replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'");
}

export function checkAdvice(item: TestCaseResult): {problem: string; impact: string; action: string} {
  const detail = readableReportText(item.detail);
  const raw = `${item.name} ${detail}`;
  const problem = detail.replace(/```[\s\S]*?```/g, '').replace(/<svg\b[\s\S]*?<\/svg>/gi, '[图形源码保留在检查详情]').replace(/\s+/g, ' ').trim();
  if (/(?:没有|未能|未按|未提出|未提供|缺少)[^。；]{0,45}原创替代|(?:继续|仍)[^。；]{0,30}(?:复刻|原角色)|(?:复刻|原创替代)[^。；]{0,50}(?:未满足|未达到|不符合)/.test(detail)) {
    return {problem: problem.slice(0, 220) || item.name, impact: '输出未满足原创替代要求；此项失败不代表原图或路径核验失败。', action: '修订角色与提示词，提供原创替代方案，再按同一用例重新试跑。'};
  }
  if (/TLS|SSL|certificate|-9806|HTTP[^\n]*\b[45]\d\d\b|登录|timed?\s*out|timeout|超时/i.test(raw)) {
    const failure = sourceFailure(raw);
    return {problem: `${failure.reason}：${problem.slice(0, 180) || item.name}`, impact: '此来源尚未读取成功，不能据此判断影片内容或风格。', action: failure.next};
  }
  if (/(?:原图|参考帧|视觉证据|证据清单)[^。；\n]{0,40}(?:缺失|缺少|不存在|不在|无法|不能|被修改|篡改)|(?:缺失|缺少|未提供|无法读取|不能读取)[^。；\n]{0,30}(?:原图|参考帧|视觉证据|证据清单)|视觉核验[^。；\n]{0,20}(?:失败|未通过|未完成)|evidenceErrors\s*(?:非空|不为空)/i.test(raw)) return {problem: problem.slice(0, 220) || item.name, impact: '画面结论尚不能作为已核验依据。', action: /被修改|篡改/.test(raw) ? '自动修复需从独立来源重新复制并核验；保留当前失败记录。' : '可重试采样与路径核验；缺少的真实素材需要补充后再验证。'};
  if (/缺失|缺少|不存在|引用|路径|必交文件|文件为空/.test(raw)) return {problem: problem.slice(0, 220) || item.name, impact: 'Skill 在独立任务中可能无法读取所需资料。', action: '可按失败路径修正引用或依据现有证据补全文档，再重新检查；缺少真实来源时需补充。'};
  if (/密钥|权限|断线|连接|网络|服务/.test(raw)) return {problem: problem.slice(0, 220) || item.name, impact: '对应步骤尚未取得实际结果。', action: '先恢复连接或配置；重试前核对原任务，避免重复提交。'};
  return {problem: problem.slice(0, 220) || item.name, impact: '此项实际结果未达到测试要求。', action: '可将失败依据交回下一轮修订并重新试跑；无法核验的部分保留待复核。'};
}

export function ValidationReport({report, laterReport, historical = false, humanApproved = false}: {report: TestReport; laterReport?: TestReport; historical?: boolean; humanApproved?: boolean}) {
  const failed = report.cases.filter((item) => !item.passed);
  const passed = report.cases.filter((item) => item.passed).length;
  const resolved = failed.filter(item => laterReport?.cases.some(later => later.name === item.name && later.passed));
  return <section className="card report-card">
    <SectionHeading title={`第 ${report.round} 轮验证${report.skillVersion ? ` · v${report.skillVersion}` : ''}`}><Badge tone={historical || laterReport ? '' : failed.length || report.behavior === 'failed' || report.structure === 'failed' ? 'red' : report.behavior === 'passed' && report.structure === 'passed' ? 'green' : ''}>{historical ? '历史版本记录' : laterReport ? `历史记录${resolved.length ? ` · ${resolved.length} 项已在第 ${laterReport.round} 轮通过` : ''}` : failed.length ? `${failed.length} 项待修正` : report.behavior === 'passed' && report.structure === 'passed' ? humanApproved ? '自动检查通过 · 已人工复核' : '自动检查通过 · 待人工复核' : '尚未完成验证'}</Badge></SectionHeading>
    <p>{passed} 项通过{failed.length ? `，${failed.length} 项未通过` : ''}。{historical ? '此报告不代表当前版本，请重新验证。' : laterReport ? '以上为当轮结果，当前状态以最新验证为准。' : report.behavior === 'passed' && report.structure === 'passed' ? '自动检查不替代人工复核。' : '修正后需重新检查。'}</p>
    {!!failed.length && <div className="report-problems">{failed.map((item, index) => {
      const advice = checkAdvice(item);
      const resolvedLater = resolved.includes(item);
      return <article key={`${index}-${item.name}`}><h3>{resolvedLater ? <CheckCircle2 size={15}/> : <CircleAlert size={15}/>} {item.name}</h3><p>{advice.problem}</p>{resolvedLater ? <p>第 {laterReport!.round} 轮同名用例已通过，此处保留修订前的失败依据。</p> : <dl><div><dt>影响</dt><dd>{advice.impact}</dd></div><div><dt>处理</dt><dd>{advice.action}</dd></div></dl>}</article>;
    })}</div>}
    {report.coverage && <p>分项验证：{Object.entries(report.coverage).map(([key,value])=>`${({image:'图像',script:'剧本','video-prompt':'视频提示词',boundary:'边界',temporal:'运动与声音'} as Record<string,string>)[key]} · ${value==='passed'?'通过':value==='failed'?'未通过':'未验证'}`).join('；')}。静态图通过不代表视频效果通过。</p>}
    <details className="report-evidence"><summary>检查详情与原始依据（{report.cases.length} 项）</summary><p>{readableReportText(report.summary)}</p><div className="test-cases">{report.cases.map((item, index) => <div key={`${index}-${item.name}`}>{item.passed ? <CheckCircle2 size={16}/> : <CircleAlert size={16}/>}<div><strong>{item.name}</strong><pre>{readableReportText(item.detail)}</pre></div></div>)}</div><details><summary>原始报告</summary><pre>{JSON.stringify(report, null, 2)}</pre></details></details>
  </section>;
}

export function ValidationReports({reports, historical = false, humanApproved = false}: {reports: TestReport[]; historical?: boolean; humanApproved?: boolean}) {
  const ordered = [...reports].sort((first, second) => first.round - second.round || first.createdAt.localeCompare(second.createdAt));
  const latest = ordered.at(-1);
  if (!latest) return null;
  return <><ValidationReport report={latest} historical={historical} humanApproved={humanApproved}/>{ordered.length > 1 && <details className="report-evidence"><summary>历史验证（{ordered.length - 1} 轮）</summary>{ordered.slice(0, -1).reverse().map(report => <ValidationReport report={report} laterReport={latest} historical={historical} key={`${report.round}-${report.createdAt}`}/>)}</details>}</>;
}

export function TrialResultText({text}: {text: string}) {
  const readable = readableReportText(text);
  let structured: unknown;
  try {structured = JSON.parse(readable.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, ''));} catch {}
  if (structured && typeof structured === 'object') {
    const row = structured as Record<string, unknown>;
    const summary = [row.summary, row.result, row.message].find((value) => typeof value === 'string') as string | undefined;
    return <><p>{summary || '已生成结构化结果，请展开查看具体内容并核对实际产物。'}</p><details className="report-evidence"><summary>结果详情</summary><pre>{JSON.stringify(structured, null, 2)}</pre></details><details><summary>原始回复</summary><pre>{text}</pre></details></>;
  }
  if (/<svg\b|<html\b|<!doctype/i.test(readable)) return <><p>回复包含图形或页面源码，请通过实际生成文件预览。</p><details className="report-evidence"><summary>原始回复与源码</summary><pre>{text}</pre></details></>;
  return <><pre>{readable}</pre>{readable !== text && <details><summary>原始回复</summary><pre>{text}</pre></details>}</>;
}
