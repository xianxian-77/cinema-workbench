import {FRAME_PRODUCT_CAPACITY} from '../../../shared/frame-production';
import {useState} from 'react';
import {Check, ChevronDown, Image, Images, Layers, LockKeyhole, PenLine} from 'lucide-react';
import type {ProductionAsset, ProductionProject} from '../../../shared/production-types';
import {framePlanningReferenceRevision, frameAssetInEpisode, frameSourceAssetChoices} from '../../../shared/frame-asset-state';
import {Media, useDirty} from '../shared';
import {ScriptDialog} from './ScriptDialog';
import {RemovalButton} from '../../app/RemovalButton';

type Props={
  project:ProductionProject;
  notes:string;
  referenceIds:string[];
  running:boolean;
  blocked:boolean;
  hasProgram:boolean;
  manualRequirementsBlocked?:boolean;
  manualRequirements?:Array<{id:string;text:string;locked:boolean}>;
  validReference:(id:string)=>boolean;
  onClose:()=>void;
  onSave:(notes:string,referenceIds:string[],manualRequirements:Array<{id:string;text:string;locked:boolean}>)=>Promise<boolean>;
};
function omittedReason(project:ProductionProject,asset:ProductionAsset|undefined):string {
  if(!asset)return '已移除';
  if(asset.purpose==='atmosphere')return '氛围裁图在视频片段使用';
  if(asset.purpose==='expression'||asset.purpose==='action')return '旧版表情 / 动作图';
  if(!frameAssetInEpisode(project,asset))return '其他分集素材';
  const revision=framePlanningReferenceRevision(project,asset);
  if(!revision)return '未采用图片';
  if(!revision.imagePath)return '尚无图片';
  return '参考已变更';
}

/** Local editing transaction: closing never changes the parent's next-generation inputs. */
export function ProgramPlanningDialog(props:Props){
  const {project,running,validReference}=props;
  const [notes,setNotes]=useState(props.notes);
  const [referenceIds,setReferenceIds]=useState(props.referenceIds);
  const [manualRequirements,setManualRequirements]=useState(props.manualRequirements||[]);
  const [saving,setSaving]=useState(false);
  const [failed,setFailed]=useState(false);
  const manualChanged=JSON.stringify(manualRequirements)!==JSON.stringify(props.manualRequirements||[]);
  const close=()=>{if(!manualChanged||window.confirm('人工保留要求尚未保存，确定放弃本次修改吗？'))props.onClose();};
  const changed=notes!==props.notes||JSON.stringify(referenceIds)!==JSON.stringify(props.referenceIds)||JSON.stringify(manualRequirements)!==JSON.stringify(props.manualRequirements||[]);
  useDirty('frame-program-settings',changed);
  const invalidIds=referenceIds.filter(id=>!validReference(id));
  const usableIds=referenceIds.filter(validReference);
  const overLimit=usableIds.length>FRAME_PRODUCT_CAPACITY.referenceSelectionItems,notesTooLong=notes.length>FRAME_PRODUCT_CAPACITY.instructionChars;
  const locked=running||saving;
  // Unavailable history is inspectable, but not a checklist the user must repair.
  // Keep the original selection untouched until the explicit save action.
  // Keep gallery positions stable while toggling; only the submitted IDs track selection order.
  const choices=frameSourceAssetChoices(project.assets.filter(asset=>validReference(asset.id)),props.referenceIds);
  const toggle=(id:string,selected:boolean)=>{setFailed(false);setReferenceIds(ids=>selected?[...ids,id]:ids.filter(value=>value!==id));};
  const save=async()=>{
    if(running){props.onClose();return;}
    if(saving||props.blocked||overLimit||notesTooLong)return;
    setSaving(true);setFailed(false);
    try{if(await props.onSave(notes,usableIds,manualRequirements.filter(item=>item.text.trim())))props.onClose();else setFailed(true);}
    catch{setFailed(true);}
    finally{setSaving(false);}
  };
  return <ScriptDialog title="规划设置" className="program-settings-dialog" busy={saving} showCancel={!running} onClose={close} footer={<>
    <span className="program-settings-feedback" role={failed||overLimit||notesTooLong?'alert':undefined}>
      {running?<><LockKeyhole size={14}/>正在规划 · 只读</>:failed?'未保存，重试':notesTooLong?'要求超出产品容量，原文保留，请分批处理':overLimit?`已选 ${usableIds.length} / ${FRAME_PRODUCT_CAPACITY.referenceSelectionItems} 张`:null}
    </span>
    <button type="button" className="script-primary" disabled={saving||!running&&(props.blocked||overLimit||notesTooLong)} onClick={()=>void save()}>{!running&&<Check size={16}/>}{running?'关闭':saving?'保存中…':invalidIds.length?usableIds.length?`使用 ${usableIds.length} 张并保存`:'清空选择并保存':props.hasProgram?'保存设置':'完成'}</button>
  </>}>
    <div className="program-settings-layout">
      <section className="program-settings-notes">
        <div className="program-settings-paper">
          <header><PenLine size={19}/><label htmlFor="program-planning-notes">补充要求</label><span>选填</span></header>
          <textarea id="program-planning-notes" value={notes} onChange={event=>{setNotes(event.target.value);setFailed(false);}} aria-invalid={notesTooLong} readOnly={locked} placeholder="希望怎样安排节奏和画面…"/>
          <small className="program-settings-count" data-invalid={notesTooLong}>{notes.length} / {FRAME_PRODUCT_CAPACITY.instructionChars}</small>
        </div>
        {props.hasProgram?<><fieldset disabled={locked||props.manualRequirementsBlocked}><legend>人工保留要求</legend>{manualRequirements.map((item,index)=><div key={item.id}><textarea aria-label="人工保留要求" value={item.text} onChange={event=>setManualRequirements(rows=>rows.map(row=>row.id===item.id?{...row,text:event.target.value}:row))}/><label><input type="checkbox" checked={item.locked} onChange={event=>setManualRequirements(rows=>rows.map(row=>row.id===item.id?{...row,locked:event.target.checked}:row))}/>锁定，后续改稿保留</label><RemovalButton label={`移除第 ${index+1} 项人工保留要求`} onClick={()=>setManualRequirements(rows=>rows.filter(row=>row.id!==item.id))}/></div>)}<button type="button" onClick={()=>setManualRequirements(rows=>[...rows,{id:crypto.randomUUID(),text:'',locked:true}])}>新增保留要求</button></fieldset>{props.manualRequirementsBlocked&&<p className="frame-muted">先保存当前片段修改，再编辑人工保留要求。</p>}</>:<p className="frame-muted">生成方案或创建空白方案后，可添加锁定的人工保留要求。</p>}
      </section>
      <section className="program-settings-assets" aria-label="规划参考素材">
        <header><Images size={19}/><strong>参考素材</strong><span>已选 <b>{running?referenceIds.length:usableIds.length}</b> / {FRAME_PRODUCT_CAPACITY.referenceSelectionItems}</span></header>
        <div className="program-settings-gallery" role="group" aria-label="参与规划的已采用素材">
          {choices.map(asset=>{
            const checked=referenceIds.includes(asset.id),revision=framePlanningReferenceRevision(project,asset);
            return <label className="program-settings-reference" key={asset.id} data-selected={checked}>
              <input type="checkbox" aria-label={asset.name} checked={checked} disabled={locked||usableIds.length>=FRAME_PRODUCT_CAPACITY.referenceSelectionItems&&!checked} onChange={event=>toggle(asset.id,event.target.checked)}/>
              <span className="program-settings-photo" aria-hidden="true">{revision?.imagePath?<Media projectId={project.id} path={revision.imagePath}/>:<Image size={24}/>}</span>
              <span className="program-settings-reference-name">{asset.name}</span><span className="program-settings-check" aria-hidden="true">{checked&&<Check size={12}/>}</span>
            </label>;
          })}
          {choices.length===0&&<div className="program-settings-empty"><Images size={36}/><span>暂无可用角色图</span></div>}
        </div>
        {invalidIds.length>0&&<details className="program-settings-omitted">
          <summary><Layers size={16}/><span>{running?`${invalidIds.length} 张当前不可用于新规划`:`保存时略过 ${invalidIds.length} 张`}</span><ChevronDown size={16}/></summary>
          <ul aria-label="不参与新规划的素材">{invalidIds.map((id,index)=>{
            const asset=project.assets.find(item=>item.id===id),revision=asset&&framePlanningReferenceRevision(project,asset);
            return <li key={id}><span className="program-settings-omitted-photo" aria-hidden="true">{revision?.imagePath?<Media projectId={project.id} path={revision.imagePath}/>:<Image size={20}/>}</span><span><strong>{asset?.name||`已移除素材 ${index+1}`}</strong><small>{omittedReason(project,asset)}</small></span></li>;
          })}</ul>
        </details>}
      </section>
    </div>
  </ScriptDialog>;
}
