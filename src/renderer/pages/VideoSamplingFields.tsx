import type {VideoOptions} from '../../shared/types';
import {useId} from 'react';

export const defaultVideoSampling: VideoOptions = {startSeconds: 0, intervalSeconds: 30, maxFrames: 60, continuous: false, samplingMode: 'interval'};

export function VideoSamplingFields({value, onChange, expanded=false}: {value: VideoOptions; onChange: (value: VideoOptions) => void; expanded?:boolean}) {
  const modeGroup=useId();
  return <details className={`production-reference-record ${expanded?"sampling-expanded":""}`} open={expanded||undefined}><summary>视频采样 · {value.samplingMode === 'distributed' ? '全片均匀' : `每 ${value.intervalSeconds} 秒`} · 每份最多 {value.maxFrames} 帧</summary>
    <div className="form-grid">
      <fieldset className="sampling-modes">
        <legend>采样方式</legend>
        {([['interval','固定时间间隔'],['distributed','全区间均匀采样']] as const).map(([mode,label])=><label key={mode}>
          <input name={modeGroup} type="radio" checked={(value.samplingMode||'interval')===mode} onChange={()=>onChange({...value,samplingMode:mode,continuous:false})}/>
          <span className="sampling-mode-icon" data-mode={mode} aria-hidden="true"/>
          <span>{label}</span>
        </label>)}
      </fieldset>
      <label>目标间隔（秒）<input type="number" min="0.25" max="3600" step="0.25" required value={value.intervalSeconds} onChange={event=>onChange({...value,intervalSeconds:Number(event.target.value)})}/></label>
      <label>每份视频最多抽取（帧）<input type="number" min="1" max="300" step="1" required value={value.maxFrames} onChange={event=>onChange({...value,maxFrames:Number(event.target.value)})}/></label>
      <label>开始时间（秒）<input type="number" min="0" step="0.25" required value={value.startSeconds} onChange={event=>onChange({...value,startSeconds:Number(event.target.value)})}/></label>
      <label>结束时间（秒，可留空）<input type="number" min={value.startSeconds + 0.25} step="0.25" value={value.endSeconds ?? ''} onChange={event=>onChange({...value,endSeconds:event.target.value===''?undefined:Number(event.target.value)})}/></label>
    </div>
    {!expanded&&<p>{value.samplingMode === 'distributed' ? '按帧数预算均匀覆盖所选区间，实际间隔可能大于目标间隔，并记录在采样结果中。' : '严格保持间隔，达到帧数预算后停止，并记录剩余帧数和下一批起点。较长影片可增加预算，分析会分批保存。'}抽帧和分析分别统计；静帧不能证明连续动作或声音。</p>}
  </details>;
}
