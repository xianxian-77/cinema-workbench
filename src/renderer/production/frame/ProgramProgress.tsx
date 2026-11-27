import type {ProductionAction} from '../../../shared/production-commands';
import { useState } from 'react';
import { Check, Copy, History, Pause, Play, X } from 'lucide-react';
import type { FramePromptTask } from '../../../shared/frame-types';
import type { ProductionProject } from '../../../shared/production-types';
import { Button } from '../shared';
import { PromptReferenceText } from './PromptReferences';
import {ProgramProcessingScene} from './ProgramProcessingScene';
import {useProgramOutputMotion} from './useProgramProcessingMotion';
import {formatProgramError} from './program-error';

export function ProgramProgress({ project, task, busy, run, animateOutput=true }: { project: ProductionProject; task: FramePromptTask; animateOutput?:boolean; busy: boolean; run: (action: ProductionAction, payload?: Record<string, unknown>) => Promise<unknown> }) {
  const outputMotion=useProgramOutputMotion(task,animateOutput);  const [copied, setCopied] = useState('');
  const saved = [...(task.partialSegments || [])].sort((a, b) => a.order - b.order);
  const running = task.status === 'running';
  const resumeBlocked = !running && !!task.resumeBlockedReason;
  const canAdoptHistorical = resumeBlocked && saved.length > 0;
  const total = task.totalSegments;
  const active = task.segmentIndex >= 0 ? task.segmentIndex : task.completedSegments;
  const label = resumeBlocked ? '旧任务记录' : running ? task.phase === 'planning' ? '正在规划片段' : task.phase === 'repairing' ? '正在核对提示词' : '正在编写提示词' : task.status === 'failed' ? '编写未完成' : task.status === 'interrupted' ? '编写已中断' : '编写已停止';
  const errorText = resumeBlocked ? task.resumeBlockedReason : task.error;
  const error = errorText ? formatProgramError(errorText) : undefined;
  return <section ref={outputMotion} className="program-progress-window" data-historical={resumeBlocked||undefined} aria-label="制作方案进程">
    <header className="program-progress-head"><span className="script-window-dots" aria-hidden="true"><i/><i/><i/></span><h3>{label}</h3><span role="status">{task.completedSegments}{total === undefined ? '' : ` / ${total}`} 段已保存</span></header>
    <div className="program-progress-body">
      {!resumeBlocked && <ProgramProcessingScene task={task}/>}
      {!resumeBlocked && total ? <ol className="program-progress-track" aria-label="片段编写进度">{Array.from({ length: total }, (_, index) => {
        const segment = saved.find(item => item.order === index);
        const done = index < task.completedSegments;
        const current = !done && index === active;
        const tone = done ? 'saved' : current ? running ? 'writing' : 'paused' : 'waiting';
        return <li key={index} data-state={tone} aria-current={current ? 'step' : undefined}><span className="program-progress-order">{String(index + 1).padStart(2, '0')}</span><strong>{segment?.title || `片段 ${index + 1}`}</strong><span className="program-progress-state">{done ? <Check size={13}/> : current && !running ? <Pause size={13}/> : current ? <span className="program-writing-dots" aria-hidden="true"><i/><i/><i/></span> : <span className="program-waiting-dash" aria-hidden="true"/>}{done ? '已保存' : current ? running ? task.phase === 'repairing' ? '核对中' : '编写中' : '未完成' : '待编写'}</span></li>;
      })}</ol> : null}
      {canAdoptHistorical&&<p className="frame-hint">已保存片段仍可人工采用。系统会先按当前输入重新规划；只有原文来源、镜头、素材、时长和状态边界都兼容的前置片段会沿用，其余片段按当前输入重新编写。</p>}
      <div className="program-progress-actions">{error && <div className="program-progress-error"><div className="program-progress-error-summary">{resumeBlocked ? <History size={15} aria-hidden="true"/> : <X size={15} aria-hidden="true"/>}<ul className="program-progress-error-reasons" aria-label="未完成原因" tabIndex={0}>{error.reasons.map(reason=><li key={reason}>{reason}</li>)}</ul></div>{!resumeBlocked && <details><summary>原始详情</summary><pre tabIndex={0} aria-label="原始错误详情">{error.details}</pre></details>}</div>}{running ? <Button onClick={() => void run('frame.program.cancel', { id: task.id })}><Pause size={14}/>停止编写</Button> : resumeBlocked ? canAdoptHistorical&&<Button disabled={busy} onClick={() => { if(window.confirm('将保留旧任务及其片段，并新建当前任务。只有与当前规划兼容的前置片段会沿用，其余片段按当前输入生成。确定继续吗？')) void run('frame.program.resume', { id: task.id, acceptHistorical: true }); }}><History size={14}/>采用已保存片段并继续</Button> : <Button disabled={busy} onClick={() => void run('frame.program.resume', { id: task.id })}><Play size={14}/>继续未完成部分</Button>}</div>
    </div>
    {saved.length > 0 && <div className="program-saved-output" aria-label="已保存片段">{saved.map((segment, index) => <article key={segment.id} className="program-saved-segment" data-segment-id={segment.id} data-segment-order={segment.order}><header><span>{String(segment.order + 1).padStart(2, '0')}</span><h4>{segment.title}</h4><small>{segment.duration} 秒</small><button type="button" aria-label={`复制片段 ${index + 1}`} title="复制此段" onClick={async () => { try { await navigator.clipboard.writeText(segment.prompt); setCopied(segment.id); } catch { setCopied(''); } }}>{copied === segment.id ? <Check size={15}/> : <Copy size={15}/>}</button></header><div className="program-saved-text" tabIndex={0} aria-label={`${segment.title}的已保存提示词`}><PromptReferenceText project={project} referenceAssetIds={segment.referenceAssetIds} text={segment.prompt}/></div></article>)}</div>}
  </section>;
}
