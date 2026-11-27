import {UserRound,Mountain,Scan,Check,Package,Palette} from 'lucide-react';
import type {FrameCreativeReference} from '../../../shared/frame-references';
export function ReferenceTypeChoices({value,onChange,disabled=false}:{value:FrameCreativeReference['type'];onChange:(value:FrameCreativeReference['type'])=>void;disabled?:boolean}){
 return <fieldset className="ref-type-choices"><legend>参考类型</legend><div>{([['character','角色',UserRound],['scene','场景',Mountain],['prop','道具',Package],['atmosphere','氛围',Palette],['form','构图',Scan]] as const).map(([id,name,Icon])=><button key={id} type="button" aria-pressed={value===id} disabled={disabled} onClick={()=>onChange(id)}><Icon size={20}/><span>{name}</span>{value===id&&<Check size={12}/>}</button>)}</div></fieldset>;
}

export function ReferenceDesignMode({value='adapt',onChange,disabled=false}:{value?:FrameCreativeReference['designMode'];onChange:(value:NonNullable<FrameCreativeReference['designMode']>)=>void;disabled?:boolean}){
 return <label className="ref-design-mode"><span>本集设计方式</span><select aria-label="本集设计方式" value={value} disabled={disabled} onChange={event=>onChange(event.target.value as NonNullable<FrameCreativeReference['designMode']>)}><option value="adapt">结合剧情重新设计</option><option value="preserve">保持参考图原貌</option></select><small>{value==='preserve'?'保留图中的形象与结构，按图片用途说明处理变化。':'结合故事主动设计装扮、表演和场景细节，保留角色身份与身体结构。'}</small></label>;
}
