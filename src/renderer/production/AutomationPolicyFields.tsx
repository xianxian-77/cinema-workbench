import {Check,GitBranch,Workflow} from 'lucide-react';
import type { AutomationPolicy } from "../../shared/production-types";
import {AUTOMATION_SUBMISSION_LIMIT,AUTOMATION_RETRY_LIMIT} from '../../shared/frame-automation-budget';

export const initialAutomationPolicy: AutomationPolicy = { mode: "manual", maxSubmissions: 500, maxRetries: 1 };
export function AutomationPolicyFields({ value, onChange, disabled = false }: { value: AutomationPolicy; onChange: (value: AutomationPolicy) => void; disabled?: boolean }) {
  return <fieldset className="policy-controls" disabled={disabled}>
    <legend>制作方式</legend>
    <div className="policy-choices">
      {([{mode:'manual',label:'逐步确认',icon:GitBranch},{mode:'draft-auto',label:'自动制作到待验收',icon:Workflow}] as const).map(({mode,label,icon:Icon})=>
        <label className="policy-choice" key={mode}>
          <input type="radio" name="production-method" checked={mode===value.mode} onChange={()=>onChange({...value,mode})}/>
          <Icon className="policy-glyph" size={24}/><span>{label}</span><i>{mode===value.mode&&<Check size={13}/>}</i>
        </label>)}
    </div>
    {value.mode === "draft-auto" && <div className="policy-limits">
      <p>可在后台提交图片和视频生成，完成后等待验收。</p>
      <details><summary>运行限制</summary>
        <label>生成提交上限<input aria-label="生成提交上限" type="number" min={1} max={AUTOMATION_SUBMISSION_LIMIT} step={1} value={value.maxSubmissions} onChange={event => onChange({ ...value, maxSubmissions: Number(event.target.value) })}/></label>
        <label>每项失败重试上限<input aria-label="每项失败重试上限" type="number" min={0} max={AUTOMATION_RETRY_LIMIT} step={1} value={value.maxRetries} onChange={event => onChange({ ...value, maxRetries: Number(event.target.value) })}/></label>
      </details>
    </div>}
  </fieldset>;
}
