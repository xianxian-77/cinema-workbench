import {RemovalButton} from '../app/RemovalButton';
import {VideoSamplingFields} from "./VideoSamplingFields";
import React, { useEffect, useRef, useState } from "react";
import {
  ArrowRight,
  File,
  Plus,
  Upload,
  AlignLeft,
  Clapperboard,
  Check,
  Settings2,
  PlugZap,
} from "lucide-react";
import {captureCompletion} from "../app/completion-feedback";
import {ScriptDialog} from "../production/frame/ScriptDialog";
import type { NewJob, SourceInput, TrainingJob } from "../../shared/types";
import {emptyResearchDraft,readResearchDraft,researchDraftKey,writeResearchDraft,type ResearchDraft} from '../app/research-draft';
import { inputParts } from "../../shared/materials";
import {
  Spinner,
  useUnsavedChanges,
  configured,
  filename,
  type SharedProps,
} from "../app/shared";

type ResearchProps=SharedProps & {
  onCreated:(job:TrainingJob)=>void;
  pickedMovie:{url:string;at:number}|null;
  onMovieConsumed:()=>void;
};
export function CreateView(props:ResearchProps){return <ResearchView key={props.data.settings.workspacePath} {...props}/>;}
function ResearchView({
  data,
  run,
  busy,
  navigate,
  onCreated,
  pickedMovie,
  onMovieConsumed,
}: ResearchProps) {
  const draftKey=researchDraftKey(data.settings.workspacePath);
  const [draft,setDraft]=useState(()=>readResearchDraft(draftKey));
  const currentDraft=useRef(draft);
  const [persisted,setPersisted]=useState(true);
  const {brief,files,videoOptions}=draft;
  const updateDraft=(patch:Partial<ResearchDraft>)=>{
    const next={...currentDraft.current,...patch};currentDraft.current=next;
    setPersisted(writeResearchDraft(draftKey,next));setDraft(next);
  };
  const setBrief=(value:React.SetStateAction<string>)=>updateDraft({brief:typeof value==='function'?value(currentDraft.current.brief):value});
  const setFiles=(value:React.SetStateAction<string[]>)=>updateDraft({files:typeof value==='function'?value(currentDraft.current.files):value});
  const [samplingDraft,setSamplingDraft]=useState<typeof videoOptions|null>(null);
  useUnsavedChanges('研究草稿',!persisted);
  const [dragging, setDragging] = useState(false);
  const ready = configured(data);
  const { notes, urls } = inputParts(brief);
  const hasMaterials = files.length > 0 || notes.length > 0 || urls.length > 0;
  const addPaths = (paths: string[]) =>
    setFiles((existing) => [...new Set([...existing, ...paths])]);
  const addFiles = async () => {
    const chosen = await run("选择素材", () =>
      window.studio.call("dialog.files", { kind: "sources" }),
    );
    if (chosen) addPaths(chosen);
  };
  useEffect(() => {
    if (!pickedMovie) return;
    setBrief((existing) =>
      existing.includes(pickedMovie.url)
        ? existing
        : [existing.trim(), pickedMovie.url].filter(Boolean).join("\n\n"),
    );
    onMovieConsumed();
  }, [pickedMovie]);
  const dropFiles = (event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragging(false);
    const paths = [...event.dataTransfer.files]
      .map((file) => {
        try {
          return window.studio.pathForFile(file);
        } catch {
          return "";
        }
      })
      .filter(Boolean);
    if (paths.length) addPaths(paths);
  };
  const create = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!hasMaterials || !ready) return;
    const sources: SourceInput[] = [
      ...(notes
        ? [{ kind: "text" as const, value: notes, name: "需求与资料" }]
        : []),
      ...urls.map((value) => ({ kind: "url" as const, value })),
      ...files.map((value) => ({ kind: "file" as const, value })),
    ];
    const request: NewJob = {
      title: "",
      slug: "",
      template: "film",
      goal: "",
      autoPlan: true,
      autoPlanHint: brief.trim(),
      sources,
      tests: [],
      maxRounds: 3,
      videoOptions,
    };
    const submittedDraft=currentDraft.current;
    const created = await run("启动训练", () =>
      window.studio.call("jobs.create", request),
    );
    if (created) {
      if(currentDraft.current===submittedDraft)updateDraft(emptyResearchDraft());
      onCreated(created);
    }
  };
  return <section className="research-desk">
    <header className="research-heading"><span className="research-heading-icon"><Clapperboard size={23}/></span><h1>风格研究</h1></header>
    {!persisted&&<p role="alert">草稿未能保存到本机，请保留此页面。</p>}
    <form onSubmit={create} className="research-layout">
      <section className="research-module research-editor">
        <header><AlignLeft size={16}/><h2><label htmlFor="research-brief">研究方向</label></h2></header>
        <textarea id="research-brief" aria-label="需求与素材链接" value={brief} onChange={event=>setBrief(event.target.value)} placeholder="写下研究方向，或粘贴影片链接…" />
        {urls.length>0&&<small className="research-link-count">{urls.length} 个链接</small>}
      </section>
      <section className={`research-module research-inputs ${dragging ? "dragging" : ""}`}
        onDragEnter={event=>{event.preventDefault();setDragging(true);}}
        onDragOver={event=>event.preventDefault()}
        onDragLeave={event=>{if(!event.currentTarget.contains(event.relatedTarget as Node))setDragging(false);}}
        onDrop={dropFiles}>
        <header><File size={16}/><h2>研究素材</h2>{files.length>0&&<button type="button" aria-label="添加素材" disabled={!!busy} onClick={addFiles}><Plus size={16}/></button>}</header>
        {files.length ? <div className="research-file-list">{files.map(path=><div key={path}><File size={16}/><span title={path}>{filename(path)}</span><RemovalButton disabled={!!busy} label={`移除${filename(path)}`} onClick={()=>setFiles(existing=>existing.filter(item=>item!==path))}/></div>)}</div>
          : <button type="button" className="research-upload" aria-label="添加素材" disabled={!!busy} onClick={addFiles}><Upload size={23}/><span>拖入素材或点击添加</span></button>}
      </section>
      <section className="research-module research-options">
        <header><Settings2 size={16}/><h2>视频采样</h2></header>
        <button type="button" className="research-options-button" aria-haspopup="dialog" aria-label="视频采样" disabled={!!busy} onClick={()=>setSamplingDraft({...videoOptions})}>
          <span>{videoOptions.samplingMode==='distributed'?'全片均匀':`${videoOptions.intervalSeconds} 秒间隔`} · {videoOptions.maxFrames} 帧</span><ArrowRight size={16}/>
        </button>
      </section>
      <footer className="research-actions">
        {!ready&&<div className="research-connection"><PlugZap size={18}/><span>尚未连接模型</span><button type="button" className="button" onClick={()=>navigate("settings","model")}>连接模型 <ArrowRight size={14}/></button></div>}
        <button type="submit" className="script-primary research-start" aria-busy={busy==="启动训练"} disabled={!!busy||!ready||!hasMaterials}>{busy==="启动训练"?<Spinner label="正在整理"/>:<>开始研究<ArrowRight size={16}/></>}</button>
      </footer>
    </form>
    {samplingDraft&&<ScriptDialog className="research-sampling-window" title="视频采样" onClose={()=>setSamplingDraft(null)} footer={<button className="script-primary" type="submit" form="research-sampling"><Check size={16}/>保存</button>}>
      <form id="research-sampling" className="research-sampling" onSubmit={event=>{event.preventDefault();updateDraft({videoOptions:samplingDraft,samplingSaved:true});setSamplingDraft(null);captureCompletion()();}}>
        <VideoSamplingFields value={samplingDraft} onChange={setSamplingDraft} expanded/>
      </form>
    </ScriptDialog>}
  </section>;
}
