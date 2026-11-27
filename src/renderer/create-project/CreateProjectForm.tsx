import {FRAME_PRODUCT_CAPACITY} from '../../shared/frame-production';
import {StoryInputEditor} from '../production/frame/StoryInputEditor';
import {storyInputProblem} from '../../shared/script-input';
import '../production/frame/screenplay-workspace.css';
import { useEffect, useRef, useState } from "react";
import {ArrowRight,Pencil,X} from 'lucide-react';
import {createPortal} from 'react-dom';
import {GenerationWait} from '../production/GenerationWait';
import {SlateRunner} from './SlateRunner';
import {WorkspaceTool,type SlateTool} from '../production/frame/WorkspaceTool';
import {SlateToolDialog} from './SlateToolDialog';
import type { SkillRecord } from "../../shared/types";
import type { CreateProjectDraft, CreateProjectIntent } from "./types";
import {creationDraftKey,readCreationDraft,writeCreationDraft,clearCreationDraft,initialFrameSettings,type CreationFormDraft} from './creation-draft';
import "../production/frame/frame.css";
import "./create-project.css";

export function CreateProjectForm({
  workspacePath='',
  skills,
  busy,
  onCreate,
  onChooseScript,
  onCancel,
  onDirtyChange,
}: {
  workspacePath?:string;
  skills: SkillRecord[];
  busy: string;
  onCreate: (
    draft: CreateProjectDraft,
    intent: CreateProjectIntent,
    sourcePath?: string,
  ) => Promise<boolean>;
  onChooseScript: () => Promise<string | undefined>;
  onCancel: () => void;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const draftKey=creationDraftKey(workspacePath);
  const [savedDraft,setSavedDraft]=useState(()=>readCreationDraft(draftKey));
  const latestDraft=useRef(savedDraft);
  const [persisted,setPersisted]=useState(true);
  const {title,brief,importedDocument,options,paramsSaved}=savedDraft;
  const patchDraft=(patch:Partial<CreationFormDraft>)=>{
    const next={...latestDraft.current,...patch};latestDraft.current=next;
    setPersisted(writeCreationDraft(draftKey,next));setSavedDraft(next);
  };
  const setTitle=(title:string)=>patchDraft({title});
  const setBrief=(brief:string)=>patchDraft({brief});
  const setImportedDocument=(importedDocument:CreationFormDraft['importedDocument'])=>patchDraft({importedDocument});
  const [writingTitle,setWritingTitle]=useState(false);
  const penTimer=useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(()=>()=>clearTimeout(penTimer.current),[]);
  const stopPen=()=>{clearTimeout(penTimer.current);setWritingTitle(false);};
  const writeWithPen=()=>{
    clearTimeout(penTimer.current);
    setWritingTitle(true);
    penTimer.current=setTimeout(stopPen,540);
  };
  const beforeImport=useRef<{document?:typeof importedDocument}>({});
  const [localError, setLocalError] = useState("");

  const {styleGoal,skillId,skillBindings,settings,references,notes}=options;
  const [dialog,setDialog]=useState<{tool:SlateTool;motion:'keyboard'|'pointer'}>();

  const [submitting, setSubmitting] = useState(false);
  const [reading,setReading]=useState(false);
  const submissionLock = useRef(false);
  const disabled = !!busy || submitting || reading;
  const frameChanged = JSON.stringify(settings) !== JSON.stringify(initialFrameSettings()) || !!references.length || !!notes;

  useEffect(() => {
    onDirtyChange(!!(title || brief || styleGoal || skillId || frameChanged));
    return () => onDirtyChange(false);
  }, [brief, onDirtyChange, skillId, styleGoal, title, frameChanged, settings, references]);

  const inputError = (): string | undefined => {
    if (!title.trim()) return "请先填写项目名称。";
    if (!brief.trim()) return "请先上传或填写剧本正文。";
    if (storyInputProblem(brief)) return storyInputProblem(brief);
    const duration = settings.targetDurationSec;
    if (!Number.isInteger(duration) || duration! < 1 || duration! > FRAME_PRODUCT_CAPACITY.targetDurationSec) return `目标时长请输入 1–${FRAME_PRODUCT_CAPACITY.targetDurationSec} 秒的整数，超长作品请分集制作。`;
    if (references.some(item => !item.name.trim() || !item.note.trim())) return "请填写每张参考图的名称和采用／排除用途。";
    return undefined;
  };

  const submit = async (intent: CreateProjectIntent) => {
    if (submissionLock.current || busy || reading) return;
    setLocalError("");
    const issue = inputError();
    if (issue) {setLocalError(issue); return;}
    submissionLock.current = true; setSubmitting(true);
    try {
      const created=await onCreate(
        {title, brief, styleGoal, skillId, skillBindings, aspectRatio:"16:9", workflow:"frame-v1",
          ...(importedDocument?.text===brief ? {importedScriptName:importedDocument.name}:{}),
          frameConfig: {settings, notes, references:references.map(({path,name,type,note,designMode})=>({path,name,type,note,designMode}))}},
        intent, undefined,
      );
      if(created)clearCreationDraft(draftKey);else setLocalError('项目未创建，内容已保留。请稍后重试。');
    } catch (error) {setLocalError(error instanceof Error ? error.message : String(error));}
    finally {submissionLock.current = false; setSubmitting(false);}
  };
  const toolbar=document.getElementById('production-toolbar');
  const close=<button type="button" className="slate-close desk-icon" title="返回项目列表" aria-label="返回项目列表" disabled={disabled} onClick={onCancel}><X size={19}/></button>;
  return <>
    {toolbar&&createPortal(close,toolbar)}
    <form className="slate-desk" aria-label="新建项目" onSubmit={event=>{event.preventDefault();void submit('import');}}>
      <div className="slate-writing">
        {!toolbar&&close}
        <label className="slate-title" data-writing={writingTitle}><span>项目名称</span>
          <input autoFocus required disabled={disabled} value={title} onChange={e=>{setTitle(e.target.value);writeWithPen();}} onBlur={stopPen} onCompositionUpdate={writeWithPen} placeholder="写下片名" maxLength={120}/>
          <Pencil aria-hidden="true" size={25}/>
        </label>
        <div className="slate-page"><StoryInputEditor label="剧本正文" quiet footer={<SlateRunner/>} onImport={(name,text)=>{
            beforeImport.current={document:importedDocument};
            setImportedDocument({name,text});
            setLocalError('');
          }} onUndoImport={()=>{setImportedDocument(beforeImport.current.document);}} value={brief} onChange={setBrief} chooseFile={onChooseScript} disabled={disabled} onReadingChange={setReading}/>
          <i className="slate-fold" aria-hidden="true"/></div>
      </div>
      <aside className="script-inspector slate-inspector" aria-label="立项工具">
        <div className="script-tool-entries">
          <WorkspaceTool kind="style" saved={!!(styleGoal.trim()||skillId)} disabled={disabled}
            summary={skillBindings?.length?skillBindings.map(item=>skills.find(skill=>skill.id===item.id)?.title).filter(Boolean).join(' · '):skills.find(skill=>skill.id===skillId)?.title || styleGoal || undefined}
            onClick={e=>setDialog({tool:'style',motion:e.detail===0?'keyboard':'pointer'})}/>
          <WorkspaceTool kind="parameters" saved={paramsSaved} disabled={disabled}
            summary={`${settings.targetDurationSec} 秒 · ${settings.count} 案`}
            onClick={e=>setDialog({tool:'parameters',motion:e.detail===0?'keyboard':'pointer'})}/>
          <WorkspaceTool kind="references" saved={references.length>0} disabled={disabled}
            summary={references.length ? `${references.length} 张` : undefined}
            onClick={e=>setDialog({tool:'references',motion:e.detail===0?'keyboard':'pointer'})}/>
        </div>
        <div className="script-inspector-bottom">{!persisted&&<p role="alert" className="script-feedback">草稿未能保存到本机，请保留此窗口。</p>}{localError&&<p role="alert" className="script-feedback">{localError}</p>}
          <button type="submit" className="script-primary" disabled={disabled||!title.trim()||!brief.trim()||!!storyInputProblem(brief)}>{submitting?'正在创建…':'创建项目'}<ArrowRight aria-hidden="true" size={16}/></button>
        </div>
      </aside>
    </form>
    {submitting&&<GenerationWait title="正在创建项目"/>}
    {dialog&&<SlateToolDialog key={dialog.tool} tool={dialog.tool} motion={dialog.motion} options={options} skills={skills} onClose={()=>setDialog(undefined)} onSave={options=>{patchDraft({options,paramsSaved:paramsSaved||dialog.tool==='parameters'});setLocalError('');setDialog(undefined);}}/>}
  </>;
}
