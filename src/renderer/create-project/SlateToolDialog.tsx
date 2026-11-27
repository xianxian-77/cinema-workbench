import {FRAME_PRODUCT_CAPACITY} from '../../shared/frame-production';
import {useImageDrop,droppedImagePreview} from '../app/useImageDrop';
import {captureCompletion} from '../app/completion-feedback';
import '../production/frame/reference-editor.css';
import '../production/frame/reference-design-mode.css';
import {ReferenceDesignMode,ReferenceTypeChoices} from '../production/frame/ReferenceTypeChoices';
import {useState} from 'react';
import {Check,Image as ImageIcon,Plus} from 'lucide-react';
import {RemovalButton} from '../app/RemovalButton';
import type {FrameContentSettings} from '../../shared/frame-types';
import type {SkillRecord} from '../../shared/types';
import {FrameCreationParameters} from '../production/frame/FrameCreationParameters';
import {ScriptDialog} from '../production/frame/ScriptDialog';
import type {CreateProjectReference,CreateProjectDraft} from './types';
import {PhotoStack,toolNames,type SlateTool} from '../production/frame/WorkspaceTool';

export interface PreviewReference extends CreateProjectReference {thumbnail:string}
export interface SlateOptions {notes:string;styleGoal:string;skillId:string;skillBindings?:CreateProjectDraft['skillBindings'];settings:FrameContentSettings;references:PreviewReference[]}
export function SlateToolDialog({tool,motion,options,skills,onSave,onClose}:{tool:SlateTool;motion:'pointer'|'keyboard';options:SlateOptions;skills:SkillRecord[];onSave:(value:SlateOptions)=>void;onClose:()=>void}){
  const [draft,setDraft]=useState(options),[selected,setSelected]=useState(options.references[0]?.path||''),[picking,setPicking]=useState(false),[error,setError]=useState('');
  const bindings=draft.skillBindings??(draft.skillId?skills.filter(skill=>skill.id===draft.skillId).map(skill=>({id:skill.id,version:skill.version,role:'project-style' as const})):[]);
  const chooseSkills=(next:NonNullable<CreateProjectDraft['skillBindings']>)=>{if(next.length&&!next.some(item=>item.role==='project-style'))next=next.map((item,index)=>index?item:{...item,role:'project-style'});setDraft({...draft,skillId:next.find(item=>item.role==='project-style')?.id||'',skillBindings:next});};
  const current=draft.references.find(image=>image.path===selected)||draft.references[0];
  const duration=draft.settings.targetDurationSec;
  const issue=tool==='parameters'&&[...draft.notes].length>FRAME_PRODUCT_CAPACITY.instructionChars?`备注超过 ${FRAME_PRODUCT_CAPACITY.instructionChars} 字，全文已保留，请分批整理。`:tool==='parameters'&&(!Number.isInteger(duration)||duration!<1||duration!>FRAME_PRODUCT_CAPACITY.targetDurationSec)?`目标时长请输入 1–${FRAME_PRODUCT_CAPACITY.targetDurationSec} 秒的整数，超长作品请分集制作。`:undefined;
  const missing=tool==='references'?draft.references.find(image=>!image.name.trim()||!image.note.trim()):undefined;
  const patch=(values:Partial<PreviewReference>)=>setDraft(prev=>({...prev,references:prev.references.map(image=>image.path===current?.path?{...image,...values}:image)}));
  const pick=async()=>{
    if(picking)return;setPicking(true);setError('');
    try{
      const files=await window.studio.call('dialog.referenceImages',undefined);
      const next=[...draft.references];
      const additions=files.filter((file,index)=>!next.some(ref=>ref.path===file.path)&&files.findIndex(item=>item.path===file.path)===index);
      if(next.length+additions.length>FRAME_PRODUCT_CAPACITY.referenceLibraryItems)throw Error(`参考库最多 ${FRAME_PRODUCT_CAPACITY.referenceLibraryItems} 张；现有选择完整保留`);
      for(const file of additions){
        next.push({...file,name:(file.path.split(/[\\/]/).pop()||'').replace(/\.[^.]+$/,'').slice(0,120),type:'form',note:''});
      }
      if(next.length!==draft.references.length){setSelected(next[draft.references.length].path);setDraft({...draft,references:next});}
    }catch(e){setError(e instanceof Error?e.message:String(e));}finally{setPicking(false);}
  };
  const drop=useImageDrop({disabled:picking,onError:setError,onFiles:async files=>{if(draft.references.length+files.filter(item=>!draft.references.some(ref=>ref.path===item.path)).length>FRAME_PRODUCT_CAPACITY.referenceLibraryItems)throw Error(`参考库最多 ${FRAME_PRODUCT_CAPACITY.referenceLibraryItems} 张；现有选择完整保留`);setPicking(true);try{const next=[...draft.references];for(const {file,path} of files){if(next.some(ref=>ref.path===path))continue;next.push({path,thumbnail:await droppedImagePreview(file),name:file.name.replace(/\.[^.]+$/,'').slice(0,120),type:'form',note:''});}if(next.length>draft.references.length){setSelected(next[draft.references.length].path);setDraft({...draft,references:next});}setError('');}finally{setPicking(false);}}});
  return <ScriptDialog title={toolNames[tool]} motion={motion} onClose={onClose} busy={picking} footer={<button type="button" className="script-primary" disabled={picking||!!issue} onClick={()=>{
    if(missing){setSelected(missing.path);setError('请填写这张参考图的名称和用途。');return;}const done=captureCompletion();onSave(draft);done();
  }}><Check size={16}/>保存</button>}>
    {tool==='style'&&<div className="slate-style-editor"><div className="slate-skill-list" role="group" aria-label="风格 Skill 多选">{skills.map(skill=>{const binding=bindings.find(item=>item.id===skill.id);return <div key={skill.id} className={binding?'slate-skill-row is-selected':'slate-skill-row'}><label><input type="checkbox" checked={!!binding} disabled={skill.quality.human!=='approved'||!binding&&bindings.length>=8} onChange={event=>chooseSkills(event.target.checked?[...bindings,{id:skill.id,version:skill.version,role:bindings.length?'visual-reference':'project-style'}]:bindings.filter(item=>item.id!==skill.id))}/><span><strong>{skill.title}</strong><small>v{skill.version}{skill.quality.human!=='approved'?' · 待复核':''}</small></span></label>{binding&&<div className="slate-skill-role"><button type="button" aria-pressed={binding.role==='project-style'} onClick={()=>chooseSkills(bindings.map(item=>({...item,role:item.id===skill.id?'project-style':item.role==='project-style'?'visual-reference':item.role})))}>主风格</button>{binding.role!=='project-style'&&<select aria-label={skill.title+' 的用途'} value={binding.role} onChange={event=>chooseSkills(bindings.map(item=>item.id===skill.id?{...item,role:event.target.value as typeof item.role}:item))}><option value="visual-reference">视觉参考</option><option value="asset-method">资产方法</option></select>}</div>}</div>;})}{!skills.length&&<p>暂无风格 Skill</p>}</div><label>风格目标<textarea rows={3} value={draft.styleGoal} onChange={e=>setDraft({...draft,styleGoal:e.target.value})} placeholder="例如：自然光，克制的表演"/></label></div>}
    {tool==='parameters'&&<>
      <FrameCreationParameters settings={draft.settings} onSettingsChange={settings=>setDraft({...draft,settings})}/>
      <label className="script-dialog-text"><span>创作备注（可选）</span>
        <textarea rows={2} value={draft.notes} onChange={e=>setDraft({...draft,notes:e.target.value})}/>
      </label>
    </>}
    {tool==='references'&&<div {...drop} className="ref-desk">{!current?<button className="ref-photo-well" type="button" onClick={pick} disabled={picking}><PhotoStack/><strong>{picking?'正在读取…':'选择图片'}</strong></button>:<>
      <div className="ref-layout"><div className="ref-preview-column"><div className="ref-large-preview">{current.thumbnail?<img alt={current.name} src={current.thumbnail}/>:<ImageIcon size={40}/>}</div><div className="ref-contact-strip" role="group" aria-label="参考图片">{draft.references.map((image,i)=><button className="ref-slide" key={image.path} type="button" disabled={picking} aria-label={image.name||('参考图 '+(i+1))} aria-pressed={image.path===current.path} onClick={()=>{setError('');setSelected(image.path);}}>{image.thumbnail?<img alt="" src={image.thumbnail}/>:<ImageIcon size={20}/>}</button>)}
        {draft.references.length<FRAME_PRODUCT_CAPACITY.referenceLibraryItems&&<button className="ref-add" type="button" aria-label="添加参考图" disabled={picking} onClick={pick}><Plus size={19}/></button>}</div></div>
      <div className="ref-editor"><label>名称<input value={current.name} maxLength={120} onChange={e=>{patch({name:e.target.value});setError('');}}/></label><ReferenceTypeChoices value={current.type} disabled={picking} onChange={type=>patch({type})}/>
        <ReferenceDesignMode value={current.designMode} disabled={picking} onChange={designMode=>patch({designMode})}/>
        <label className="ref-usage">图片用途<textarea rows={4} value={current.note} maxLength={1000} onChange={e=>{patch({note:e.target.value});setError('');}} placeholder="采用哪些内容，排除哪些内容"/></label>
        <div className="ref-actions"><RemovalButton label="移除参考图" disabled={picking} onClick={()=>{setError('');setSelected('');setDraft({...draft,references:draft.references.filter(image=>image.path!==current.path)});}}/></div></div></div>
    </>}</div>}
    {(error||issue)&&<p role="alert" className="script-feedback">{error||issue}</p>}
  </ScriptDialog>;
}
