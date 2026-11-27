import {EditButton} from '../../app/EditButton';
import {useProductionActions, useProductionData, useProductionEditing, useProductionNavigation} from '../shared';
import {useEffect,useRef,useState,type MouseEvent} from 'react';
import {ArrowLeft,Check,FileText,LoaderCircle} from 'lucide-react';
import {frameProjectCreativeReferences} from '../../../shared/frame-references';
import {storyInputProblem,storyLength} from '../../../shared/script-input';
import {useDirty} from '../shared';
import {ProductionMeadow} from '../ProductionMeadow';
import {projectFrame} from './model';
import {contentSettings,contentSettingsNotice,contentSettingsSaveProblem,useContentSettings} from './use-content-settings';
import {FrameContentControls} from './FrameCreationParameters';
import {FrameInputReferences,type ReferenceEditorHandle} from './FrameInputReferences';
import {StoryInputEditor} from './StoryInputEditor';
import {ScriptDialog} from './ScriptDialog';
import {WorkspaceTool} from './WorkspaceTool';
import {shotSceneLabel} from './shot-scene-label';

function ScreenplayBody({text}:{text:string}) {
  return <pre className="script-prose">{text.split(/(\n)/).map((line,index)=>
    /^(第\s*[一二三四五六七八九十百零\d]+\s*场|[内外]景[ ·—.-]|(?:INT|EXT)[. /])/i.test(line.trim())
      ? <span className="script-scene-heading" key={index}>{shotSceneLabel(line)}</span>
      : /^[\p{L}\p{N}·]{1,12}[：:][“「"']/u.test(line.trim())
        ? <span className="script-dialogue" key={index}>{line}</span> : line
  )}</pre>;
}

export function FrameScript({onAdopted}:{onAdopted?:()=>void}={}) {
  const {act,busy}=useProductionActions(),{project}=useProductionData(),{hasUnsavedScope,dirty}=useProductionEditing();
  const {scriptVersion}=useProductionNavigation();
  const frame=projectFrame(project),input=useContentSettings('script');
  const projectReferences=frameProjectCreativeReferences(project);
  const [mode,setMode]=useState<'input'|'review'|'edit'>(project.script?'review':'input');
  const [draft,setDraft]=useState(project.script),[baseDraft,setBaseDraft]=useState(project.script);
  const [dialog,setDialog]=useState<'parameters'|'references'|null>(null),[motion,setMotion]=useState<'pointer'|'keyboard'>('pointer');
  const [settingsDraft,setSettingsDraft]=useState(input.settings);
  const settingsDraftRef=useRef(settingsDraft),settingsDraftDirtyRef=useRef(false);
  const [message,setMessage]=useState(''),[pending,setPending]=useState(''),[reading,setReading]=useState(false);
  const [parametersSaved,setParametersSaved]=useState(!!frame?.scriptSettings);
  const referenceEditor=useRef<ReferenceEditorHandle>(null),lock=useRef(false);
  const disabled=!!busy||!!pending||reading,editDirty=mode==='edit'&&draft!==baseDraft;
  const normalizedSettingsDraft=contentSettings(settingsDraft,'script');
  const settingsDraftKey=JSON.stringify(normalizedSettingsDraft),settingsDraftDirty=dialog==='parameters'&&settingsDraftKey!==JSON.stringify(contentSettings(input.settings,'script'));
  useDirty('frame-script',editDirty);
  useDirty('frame-script-parameters',settingsDraftDirty);
  settingsDraftRef.current=settingsDraft;settingsDraftDirtyRef.current=settingsDraftDirty;
  useEffect(()=>{
    if(!settingsDraftDirty)return;
    const timer=setTimeout(()=>{void input.save({settings:normalizedSettingsDraft}).then(saved=>{if(saved)setParametersSaved(true);});},450);
    return()=>clearTimeout(timer);
  },[settingsDraftDirty,settingsDraftKey,input.save]);
  useEffect(()=>()=>{if(settingsDraftDirtyRef.current)void input.save({settings:contentSettings(settingsDraftRef.current,'script')});},[input.save]);
  useEffect(()=>{if(scriptVersion?.text){setDraft(scriptVersion.text);setBaseDraft(scriptVersion.text);setMode('edit');}},[scriptVersion?.at]);
  useEffect(()=>{if(!editDirty&&mode!=='edit'){setDraft(project.script);setBaseDraft(project.script);}},[project.script,editDirty,mode]);
  const leave=()=>!editDirty||window.confirm('放弃当前尚未提交的修改？');
  const switchMode=(next:typeof mode)=>{if(!leave())return;setMessage('');if(next==='edit'){setDraft(project.script);setBaseDraft(project.script);}setMode(next);};
  const openDialog=(kind:NonNullable<typeof dialog>,event:MouseEvent)=>{setSettingsDraft(input.settings);setMotion(event.detail===0?'keyboard':'pointer');setMessage('');setDialog(kind);};
  const closeDialog=()=>{if(disabled)return;if(dialog==='references'&&hasUnsavedScope?.('frame-reference')){setMessage('请先保存或撤销图片修改。');return;}setDialog(null);setMessage('');};
  const run=async(label:string,work:()=>Promise<void>)=>{if(lock.current||busy||reading)return;lock.current=true;setPending(label);setMessage('');try{await work();}catch(error){setMessage(error instanceof Error?error.message:String(error));}finally{lock.current=false;setPending('');}};
  const save=()=>run('正在保存…',async()=>{
    const text=mode==='edit'?draft:input.idea;
    const problem=storyInputProblem(text);
    if(problem){setMessage(problem);return;}
    const updated=await act('frame.script.save',{projectId:project.id,text,expectedText:project.script});
    if(!updated){setMessage('未能保存剧本，当前内容已保留，请重试。');return;}
    setDraft(text);setBaseDraft(text);dirty('frame-script',false);setMode('review');onAdopted?.();
  });
  const saveSettings=()=>run('正在保存…',async()=>{
    if(dialog==='parameters'&&await input.save({settings:settingsDraft})){setParametersSaved(true);setDialog(null);}
  });
  const inputMode=mode!=='review',body=inputMode?(mode==='edit'?draft:input.idea):project.script;
  const problem=storyInputProblem(body);
  const tool=(kind:'parameters'|'references',saved=false,summary?:string)=>
    <WorkspaceTool kind={kind} saved={saved} summary={summary} disabled={disabled} onClick={event=>openDialog(kind,event)}/>;
  return <div className="screenplay-workspace">
    <div className="script-stage-toolbar"><div className="script-mode-heading"><FileText size={21}/><h2>{mode==='edit'?'编辑剧本':mode==='input'?'填写剧本':'剧本'}</h2></div><div className="script-tool-group">{inputMode&&!!project.script&&<button className="script-icon" aria-label="返回剧本" title="返回剧本" disabled={disabled} onClick={()=>switchMode('review')}><ArrowLeft size={17}/></button>}{mode==='review'&&<EditButton className="script-icon" label="编辑剧本" disabled={disabled} onClick={()=>switchMode('edit')}/>}</div></div>
    <div className="script-desk">
      <div className="script-paper-column">{inputMode?<StoryInputEditor value={body} onChange={mode==='edit'?setDraft:input.setIdea} label="剧本正文" disabled={disabled} onReadingChange={setReading}/>:<article className="screenplay-paper">
        <header className="script-paper-bar"><span className="script-window-dots" aria-hidden="true"><i/><i/><i/></span><strong>当前剧本</strong><EditButton className="script-icon" label="编辑当前剧本" disabled={disabled} onClick={()=>switchMode('edit')}/></header>
        <div className="script-reading"><div className="script-document-heading"><div className="script-heading-copy"><h3>{project.title}</h3><small>{storyLength(project.script).toLocaleString('zh-CN')} 字</small></div><ProductionMeadow/></div><ScreenplayBody text={project.script}/></div>
      </article>}
      {!dialog&&(message||input.problem)&&<p className="script-feedback" role="alert">{message||input.problem}{input.problem&&<button onClick={()=>void input.save()}>重试保存</button>}</p>}
      {!dialog&&pending&&<div className="script-feedback script-thinking-status" role="status"><LoaderCircle size={16} className="spin"/><span>{pending}</span></div>}</div>
      <aside className="script-inspector" aria-label="剧本操作">
        <div className="script-tool-entries"><>{tool('parameters',parametersSaved,`${input.settings.targetDurationSec??90} 秒`)}{tool('references',!!frame?.creativeReferences?.length)}</></div>
        {projectReferences.length>0&&<div className="script-reference-signal"><Check size={17}/><span><strong>参考图已就绪</strong><small>{projectReferences.length} 张参考会参与后续分场、角色资产与镜头上下文，不会改写剧本正文。</small></span></div>}
        <div className="script-inspector-bottom">{inputMode?<button className="script-primary" disabled={disabled||!!problem||!body.trim()} onClick={()=>void save()}><Check size={17}/>保存剧本</button>:<EditButton label="编辑剧本" disabled={disabled} onClick={()=>switchMode('edit')}/>}</div>
      </aside>
    </div>
    {dialog&&<ScriptDialog showCancel={dialog!=='references'} title={{parameters:'创作参数',references:'上传参考图'}[dialog]} busy={disabled} onClose={closeDialog} motion={motion} footer={dialog==='references'?<button className="script-primary" disabled={disabled} onClick={async()=>{if(await referenceEditor.current?.save()){setDialog(null);setMessage('');}}}><Check size={17}/>保存并完成</button>:<button className="script-primary" disabled={disabled||dialog==='parameters'&&!!contentSettingsSaveProblem(settingsDraft,'script',input.settings)} onClick={()=>void saveSettings()}><Check size={17}/>{pending||'保存'}</button>}>
      {dialog==='parameters'&&<><FrameContentControls settings={settingsDraft} onChange={setSettingsDraft} scope="script"/>{contentSettingsNotice(normalizedSettingsDraft)&&<p className="frame-hint">{contentSettingsNotice(normalizedSettingsDraft)}</p>}</>}
      {dialog==='references'&&<FrameInputReferences ref={referenceEditor}/>}
    </ScriptDialog>}
    {mode==='review'&&<EditButton className="script-review-edit" label="编辑剧本正文" onClick={()=>switchMode('edit')}/>}
  </div>;
}
