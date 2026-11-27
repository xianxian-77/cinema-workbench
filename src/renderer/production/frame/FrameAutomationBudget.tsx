import {useState} from 'react';
import {AUTOMATION_RETRY_LIMIT,AUTOMATION_SUBMISSION_LIMIT,validateFrameAutomationBudget,type FrameAutomationBudgetUpdate} from '../../../shared/frame-automation-budget';
import type {FrameState} from '../../../shared/frame-types';
import {Button} from '../shared';
import './frame-automation-budget.css';

type Run=NonNullable<FrameState['frame']['automation']>;
export function FrameAutomationBudget({run,usage,retryExhausted,busy,onContinue}:{run:Run;usage:NonNullable<FrameState['automationUsage']>;retryExhausted:boolean;busy:boolean;onContinue:(budget:FrameAutomationBudgetUpdate)=>Promise<boolean>}) {
  const [expanded,setExpanded]=useState(false);
  const [additions,setAdditions]=useState({maxSubmissions:'0',maxModelCalls:'0',maxRetries:'0',projectMaxSubmissions:'0'});
  const [error,setError]=useState('');
  const [submitting,setSubmitting]=useState(false);
  const current={maxSubmissions:run.maxSubmissions,maxModelCalls:run.maxModelCalls,maxRetries:run.maxRetries,projectMaxSubmissions:usage.projectSubmissionLimit};
  const labels={maxSubmissions:'生成提交',maxModelCalls:'文字调用',maxRetries:'每项重试与修复',projectMaxSubmissions:'当前集累计提交'};
  const fields=Object.keys(labels) as Array<keyof typeof labels>;
  const values=Object.fromEntries(fields.map(field=>[field,current[field]+Number(additions[field])])) as typeof current;
  return <div className="frame-automation-budget">
    <Button disabled={busy||submitting} onClick={()=>setExpanded(value=>!value)}>{expanded?'收起追加额度':'追加额度'}</Button>
    {expanded&&<form aria-label="追加自动制作额度" onSubmit={async event=>{
      event.preventDefault();setError('');
      try{
        if(fields.some(field=>!/^\d+$/.test(additions[field])))throw new Error('追加次数须为非负整数');
        validateFrameAutomationBudget(current,values);
        if(retryExhausted&&values.maxRetries<=run.maxRetries)throw new Error('请追加每项重试与修复次数后继续');
        if(usage.modelCalls>=values.maxModelCalls)throw new Error('文字调用额度已用完，请追加后继续');
        setSubmitting(true);
        if(await onContinue({...values,runId:run.id})){setExpanded(false);setAdditions({maxSubmissions:'0',maxModelCalls:'0',maxRetries:'0',projectMaxSubmissions:'0'});}
      }catch(reason){setError(reason instanceof Error?reason.message:String(reason));}
      finally{setSubmitting(false);}
    }}>
      <p>填写本次追加次数。已有用量、重试和任务记录保留；提交后按新的总额度继续，可能产生外部生成费用。</p>
      {fields.map(field=><label key={field} className="frame-field"><span>{labels[field]}追加次数</span><input aria-label={`${labels[field]}追加次数`} type="number" min="0" max={Math.max(0,(field==='maxRetries'?AUTOMATION_RETRY_LIMIT:AUTOMATION_SUBMISSION_LIMIT)-current[field])} step="1" value={additions[field]} disabled={busy||submitting} onChange={event=>setAdditions({...additions,[field]:event.target.value})}/><small>当前总额度 {current[field]}；追加后 {Number.isSafeInteger(values[field])?values[field]:'—'}{field==='maxRetries'?'；已有重试与修复计数保留':`；已用 ${field==='maxSubmissions'?usage.submissions:field==='maxModelCalls'?usage.modelCalls:usage.projectSubmissions} 次`}</small></label>)}
      {error&&<p role="alert">{error}</p>}
      <button className="button primary" disabled={busy||submitting} type="submit">{submitting?'正在调整…':'确认追加并继续'}</button>
    </form>}
  </div>;
}
