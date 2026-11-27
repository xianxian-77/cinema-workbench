import {FRAME_PRODUCT_CAPACITY} from '../../../shared/frame-production';
import {PlanChoice} from '../../app/PlanChoice';
import {Layers2} from 'lucide-react';
import type {FrameContentSettings} from '../../../shared/frame-types';
import {FramePacing} from './FramePacing';
import {resizePacingStages} from './pacing';

/** The same timing controls are used before project creation and for later revisions. */
export function FrameContentControls({scope,settings,onChange,disabled=false}:{scope:'script'|'breakdown';settings:FrameContentSettings;onChange:(settings:FrameContentSettings)=>void;disabled?:boolean}) {
  return <div className="frame-content-controls">
    <div className="frame-duration-composer">
      <label className="frame-duration"><span>目标时长</span><div><input aria-label={scope==='script'?'创作目标时长':'拆解目标时长'} type="number" min={1} max={FRAME_PRODUCT_CAPACITY.targetDurationSec} step={1} disabled={disabled} value={settings.targetDurationSec??''} placeholder={scope==='script'?'90':'自动'} onChange={event=>onChange({...settings,targetDurationSec:event.target.value===''?(scope==='script'?90:null):Number(event.target.value)})}/><span>秒</span></div></label>
      <div className="frame-duration-ruler"><input type="range" aria-label="拖动调整目标时长" min={1} max={FRAME_PRODUCT_CAPACITY.targetDurationSec} step={1} value={settings.targetDurationSec??90} disabled={disabled} onChange={event=>onChange({...settings,targetDurationSec:Number(event.target.value)})}/><div aria-hidden="true"><span>1s</span><span>1h</span><span>2h</span></div></div>
    </div>
    <div className="frame-content-options">
      <fieldset><legend>镜头密度</legend><div className="frame-choice-row density-choices">{([['relaxed','舒缓',4],['balanced','均衡',7],['brisk','紧凑',11]] as const).map(([value,label,bars])=><button key={value} data-density={value} type="button" disabled={disabled} aria-pressed={settings.density===value} onClick={()=>onChange({...settings,density:value})}><span className="density-bars" aria-hidden="true">{Array.from({length:bars},(_,i)=><i key={i} style={{height:12+(i%3)*6}}/>)}</span>{label}</button>)}</div></fieldset>
      {scope==='breakdown'&&<fieldset><legend>拆解方案</legend><div className="frame-choice-row count-choices">{Array.from({length:FRAME_PRODUCT_CAPACITY.candidateCount},(_,index)=>index+1).map(count=><PlanChoice key={count} type="button" disabled={disabled} active={settings.count===count} onClick={()=>onChange({...settings,count})}><Layers2 size={22}/><span>{count} 案</span></PlanChoice>)}</div></fieldset>}
    </div>
    <label><span>叙事阶段数</span><input aria-label="叙事阶段数" type="number" min={1} max={FRAME_PRODUCT_CAPACITY.narrativeItems} step={1} disabled={disabled} value={settings.pacing.stage_weights.length} onChange={event=>{const count=Number(event.target.value);if(Number.isInteger(count)&&count>=1&&count<=FRAME_PRODUCT_CAPACITY.narrativeItems)onChange({...settings,pacing:{stage_weights:resizePacingStages(settings.pacing.stage_weights,count)}});}}/><small>新增阶段先分配 0%；减少阶段时，将移除阶段的占比合并到最后一段。</small></label>
    <FramePacing weights={settings.pacing.stage_weights} total={settings.targetDurationSec??(scope==='script'?90:null)} disabled={disabled} onChange={stage_weights=>onChange({...settings,pacing:{stage_weights}})}/>
  </div>;
}

export function FrameCreationParameters({settings,onSettingsChange,disabled=false}:{settings:FrameContentSettings;onSettingsChange:(value:FrameContentSettings)=>void;disabled?:boolean}) {
  return <div className="frame-creation-parameters"><FrameContentControls scope="script" settings={settings} onChange={onSettingsChange} disabled={disabled}/></div>;
}
