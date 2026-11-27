import {RemovalButton} from '../app/RemovalButton';
import {videoInputCitations} from './video-input-citations';
import {readWorkbench, frameResource} from '../production/read-resources';
import {useImageDrop} from '../app/useImageDrop';
import type {FrameState} from '../../shared/frame-types';
import type {ProductionProject,ProductionTask} from '../../shared/production-types';
import {captureCompletion} from '../app/completion-feedback';
import {useEffect,useId,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {ArrowUp,AtSign,Check,ChevronDown,Box,Grid3X3,Clapperboard,FileText,Film,Image as Picture,Layers,Minus,Paperclip,Search,Settings2} from 'lucide-react';
import {chatAttachmentIssue, type AssistantChatAttachment, type AssistantChatPage, type AssistantChatMessage} from '../../shared/assistant-conversations';
import {matchesFeedbackRequest,storeFeedbackTurn,updateFeedbackTurn,useFeedbackDelivery,type FeedbackTurn} from './video-feedback-delivery';
import {mergeChatPage,ChatMessage,PixelSpeaker,chatAttachmentSelectionIssue,chatMaterialKey,pendingChatSubmission,shouldSendChat} from './AssistantConversations';
import {Media,useProductionData,type ProductionFocus} from '../production/shared';
import {productionErrorMessage} from '../app/production-errors';
import {citationRequest,messageReference,projectOutputs,type OutputCitation,type OutputGroup} from './result-target';
import {resultLocation} from './result-location';
import {useCurrentVideo} from './video-playback';
import {ChatModelSettings, chatModelSetupIssue, type ChatModelConnection} from './ChatModelSettings';

import {call} from '../app/production-client';
const get=(key:string)=>{try{return localStorage.getItem(key)||'';}catch{return '';}};
const set=(key:string,value:string)=>{try{localStorage.setItem(key,value);}catch{}};
const decode=<T,>(key:string,fallback:T):T=>{try{return JSON.parse(get(key))??fallback;}catch{return fallback;}};
const kinds={剧本:FileText,分场:Clapperboard,镜头:Clapperboard,资产:Picture,视频提示词:Layers,白模:Box,九宫格:Grid3X3,视频:Film};
const groups=Object.keys(kinds) as OutputGroup[];
const robot=<svg viewBox="0 0 32 32" aria-hidden="true" focusable="false" fill="none" stroke="#382d32" strokeWidth="1.8" strokeLinejoin="round"><path d="M16 9V5l4-1"/><circle cx="21" cy="4" r="2" fill="#ffcf61"/><path d="M3 14v6m26-6v6" strokeWidth="3"/><rect x="5" y="9" width="22" height="17" rx="5" fill="#fffae9"/><rect x="8" y="12" width="16" height="8" rx="3" fill="#43353d"/><path d="M12 15v2m8-2v2" stroke="#75d2be"/><path d="M13 23h6"/></svg>;

type OpenResult=(projectId:string,stage?:number,focus?:ProductionFocus)=>void;
export function CodexDock({currentProject,onOpenProject,modelConnection}:{currentProject:string;onOpenProject?:OpenResult;modelConnection?:ChatModelConnection}){
  const [open,setOpen]=useState(false),[keyboard,setKeyboard]=useState(false);
  const [project,setProject]=useState<{id:string;title:string}>();
  const launcher=useRef<HTMLButtonElement>(null);
  const settingsButton=useRef<HTMLButtonElement>(null);
  const [settingsProject,setSettingsProject]=useState('');
  const settingsOpen=!!modelConnection && settingsProject===currentProject;
  const settingsId=useId();
  const closeSettings=()=>{setSettingsProject('');settingsButton.current?.focus({preventScroll:true});};
  useEffect(()=>{if(!currentProject){setOpen(false);setSettingsProject('');}},[currentProject]);
  const close=()=>{setOpen(false);setSettingsProject('');launcher.current?.focus({preventScroll:true});};
  // The workspace owns the conversation scope. Never fall back to a previously selected project.
  if(!currentProject)return null;
  return createPortal(<div className="codex-dock">
    {open&&<section className="codex-panel" role="dialog" aria-label="Codex 对话" data-keyboard={keyboard||undefined} onKeyDown={e=>{if(e.key==='Escape'&&!e.nativeEvent.isComposing&&!e.defaultPrevented){e.stopPropagation();if(e.target instanceof Element&&e.target.closest('select,option'))return;if(settingsOpen)closeSettings();else close();}}}>
      <header className="codex-head"><span className="codex-head-robot">{robot}</span><strong>Codex</strong><span className="codex-head-project" title={project?.id===currentProject?project.title:undefined}>{project?.id===currentProject?project.title:'当前项目'}</span>
        {modelConnection&&<button ref={settingsButton} type="button" className="script-icon" aria-label="文字模型设置" title="文字模型设置" aria-expanded={settingsOpen} aria-controls={settingsOpen?settingsId:undefined} onClick={()=>settingsOpen?closeSettings():setSettingsProject(currentProject)}><Settings2 size={16}/></button>}
        <button type="button" className="script-icon" title="收起" aria-label="收起 Codex" onClick={close}><Minus size={17}/></button></header>
      {settingsOpen&&<div id={settingsId} className="codex-settings-surface"><ChatModelSettings key={currentProject} connection={modelConnection!} onClose={closeSettings}/></div>}
      <Conversation key={currentProject} projectId={currentProject} onProject={setProject} hidden={settingsOpen} modelConnection={modelConnection} onOpenModelSettings={()=>setSettingsProject(currentProject)} onOpenProject={onOpenProject?(...args)=>{setOpen(false);onOpenProject(...args);}:undefined}/>
    </section>}
    <button ref={launcher} type="button" className="codex-launch" aria-label={open?'收起 Codex 对话':'打开 Codex 对话'} aria-expanded={open} aria-haspopup="dialog" onClick={e=>{if(open){close();return;}setKeyboard(e.detail===0);setOpen(true);}}>{open?<ChevronDown size={22}/>:robot}</button>
  </div>,document.body);
}
export function VideoFeedback({projectId,taskId,onOpenProject}:{projectId:string;taskId:string;onOpenProject?:OpenResult}) {
  const {project,tasks}=useProductionData();
  const videoCatalog=useMemo(()=>({project,tasks}),[project,tasks]);
  return <section className="workbench-feedback" aria-label="视频复看对话">
    <Conversation key={taskId} projectId={projectId} feedbackTaskId={taskId} videoCatalog={videoCatalog} onOpenProject={onOpenProject} hidden={false}/>
  </section>;
}
function Conversation({projectId,feedbackTaskId,videoCatalog,onProject,onOpenProject,hidden,modelConnection,onOpenModelSettings}:{projectId:string;feedbackTaskId?:string;videoCatalog?:{project:ProductionProject;tasks:ProductionTask[]};onProject?:(project:{id:string;title:string})=>void;onOpenProject?:OpenResult;hidden:boolean;modelConnection?:ChatModelConnection;onOpenModelSettings?:()=>void}){
  const scope=feedbackTaskId?'frame-feedback:'+projectId+':'+feedbackTaskId:'codex-dock:chat:'+projectId;
  const playing=useCurrentVideo(projectId);
  const [chatId,setChatId]=useState(()=>get(scope)),idRef=useRef(chatId),[page,setPage]=useState<AssistantChatPage|null>(null);
  const [rows,setRows]=useState<OutputCitation[]>([]),[keys,setKeys]=useState<string[]>(()=>decode(scope+':citations',[]));
  const [catalog,setCatalog]=useState<{project:ProductionProject;tasks:ProductionTask[]}>();
  const [feedbackMode,setFeedbackMode]=useState<'auto'|'prompt'>('auto');
  const delivery=useFeedbackDelivery(scope);
  const outgoing=feedbackTaskId?delivery:null;
  const savedUser=outgoing&&page?.messages.find(m=>m.role==='user'&&matchesFeedbackRequest(m.requestId,outgoing));
  const reply=outgoing&&page?.messages.find(m=>m.role==='assistant'&&matchesFeedbackRequest(m.requestId,outgoing));
  const modelFailed=reply?.text.startsWith('本次消息未能完成：')||false;
  const waitingForReply=!!feedbackTaskId&&!reply&&(outgoing?outgoing.status!=='failed'||!!savedUser:page?.messages.at(-1)?.role==='user');

  useEffect(()=>{
    if(outgoing?.conversationId&&idRef.current!==outgoing.conversationId){
      idRef.current=outgoing.conversationId;setChatId(outgoing.conversationId);
    }
    if(outgoing&&reply&&!modelFailed)storeFeedbackTurn(scope,null);
    else if(outgoing?.status==='failed'&&savedUser&&!reply)updateFeedbackTurn(scope,outgoing,{status:'accepted',error:undefined});
  },[scope,outgoing,reply,modelFailed,savedUser]);
  const [picker,setPicker]=useState(false),[group,setGroup]=useState<OutputGroup|null>(null),[query,setQuery]=useState('');
  const [assetKind,setAssetKind]=useState<OutputCitation['assetKind']>();
  const [draft,setDraft]=useState(()=>get(scope+':draft')),[files,setFiles]=useState<AssistantChatAttachment[]>(()=>decode(scope+':files',[]));
  const [issue,setIssue]=useState(''),[readError,setReadError]=useState(''),[catalogError,setCatalogError]=useState(''),[retry,setRetry]=useState(0),[busy,setBusy]=useState(false);
  const [olderBusy,setOlderBusy]=useState(false),[olderError,setOlderError]=useState('');
  const olderLock=useRef(false),anchor=useRef<{id:string;offset:number}|null>(null);
  const mounted=useRef(false),lock=useRef(false),composing=useRef(false),nearEnd=useRef(true),messages=useRef<HTMLDivElement>(null),editor=useRef<HTMLTextAreaElement>(null);
  const selection=keys.map(key=>rows.find(r=>r.key===key)),missing=selection.some(x=>!x);
  // Older versions kept submitted citations in the composer. Release only an exact match to
  // the last sent selection, after both the project catalog and this conversation have loaded.
  useEffect(()=>{
    if(!playing||!page||!keys.length||busy||draft||files.length||get(scope+':citationState')==='draft')return;
    const citations=keys.map(key=>rows.find(row=>row.key===key));
    if(!citations.every((row):row is OutputCitation=>!!row))return;
    const lastUser=[...page.messages].reverse().find(msg=>msg.role==='user');
    if(!lastUser?.text.endsWith(citationRequest('',citations)))return;
    setKeys([]);set(scope+':citations','[]');set(scope+':citationState','');
  },[playing,page,keys,rows,busy,draft,files.length,scope]);
  const visible=useMemo(()=>rows.filter(r=>(!group||r.category===group)&&(!assetKind||group!=='资产'||r.assetKind===assetKind)&&[r.title,r.excerpt||'',feedbackTaskId?r.identity:''].join(' ').toLowerCase().includes(query.trim().toLowerCase())),[rows,group,query,assetKind,feedbackTaskId]);
  useEffect(()=>{mounted.current=true;if(!feedbackTaskId)editor.current?.focus({preventScroll:true});return()=>{mounted.current=false;};},[]);
  useEffect(()=>{
    if(videoCatalog && feedbackTaskId){
      const task=videoCatalog.tasks.find(item=>item.projectId===projectId && item.id===feedbackTaskId);
      setCatalog(videoCatalog);
      setRows(task?videoInputCitations(videoCatalog.project,task):[]);
      setCatalogError(task?'':'这个视频版本已不可用。');
      return;
    }
    let live=true,seq=0,pending=false,queued=false,timer:ReturnType<typeof setTimeout>|undefined;
    const load=async()=>{if(!live||document.visibilityState==='hidden')return;if(pending){queued=true;return;}pending=true;const n=++seq;try{
      const state=await readWorkbench(projectId);
      if(!live||seq!==n)return;
      if(!state.selectedProject||state.selectedProject.id!==projectId||state.selectedProject.archivedAt)throw new Error('此项目已不可用，请返回主页查看。');
      onProject?.({id:projectId,title:state.selectedProject.title});
      let previs:FrameState['previsTasks'];
      if(state.selectedProject.frame){try{previs=(await frameResource(projectId).ensure()).previsTasks;}catch{/* Current bound model versions remain available from the project. */}}
      if(!live||seq!==n)return;
      setCatalog({project:state.selectedProject,tasks:state.tasks});
      setRows(projectOutputs(state.selectedProject,state.tasks,previs));setCatalogError('');
    }catch(e){if(live&&seq===n){setCatalogError(productionErrorMessage(e));setCatalog(undefined);setRows([]);}}finally{pending=false;if(queued){queued=false;void load();}}};
    const schedule=()=>{clearTimeout(timer);timer=setTimeout(()=>void load(),220);};
    void load();document.addEventListener('visibilitychange',schedule);const off=window.studio.onEvent(e=>{if(e.type==='production'){frameResource(projectId).invalidate();schedule();}});
    return()=>{live=false;off();clearTimeout(timer);document.removeEventListener('visibilitychange',schedule);};
  },[projectId,retry,onProject,feedbackTaskId,videoCatalog]);
  useEffect(()=>{
    if(!chatId)return;let live=true,seq=0,pending=false,queued=false,timer:ReturnType<typeof setTimeout>|undefined;
    const reset=()=>{set(scope,'');set(scope+':files','');if(feedbackTaskId)storeFeedbackTurn(scope,null);setFiles([]);idRef.current='';setChatId('');setPage(null);setReadError('');};
    const read=async()=>{if(!live||document.visibilityState==='hidden')return;if(pending){queued=true;return;}pending=true;const n=++seq;try{const data=await call('conversations.get',{id:chatId});
      if(!live||seq!==n)return;
      if(data.conversation.projectId!==projectId||data.conversation.archivedAt){reset();return;}
      setPage(previous=>mergeChatPage(previous,data,false));setReadError('');
    }catch(e){if(live&&seq===n){const error=productionErrorMessage(e);if(error.includes('找不到这条对话')||error.includes('预览对话不存在'))reset();else setReadError(error);}}finally{pending=false;if(queued){queued=false;void read();}}};
    const schedule=()=>{clearTimeout(timer);timer=setTimeout(()=>void read(),150);};
    void read();const off=window.studio.onEvent(e=>{if(e.type==='production')schedule();});window.addEventListener('focus',schedule);document.addEventListener('visibilitychange',schedule);
    const poll=waitingForReply?setInterval(()=>void read(),2000):undefined;
    return()=>{live=false;off();clearInterval(poll);clearTimeout(timer);window.removeEventListener('focus',schedule);document.removeEventListener('visibilitychange',schedule);};
  },[projectId,scope,chatId,retry,waitingForReply,feedbackTaskId]);
  useEffect(()=>{if(nearEnd.current&&messages.current)messages.current.scrollTop=messages.current.scrollHeight;},[page?.conversation.messageCount,page?.conversation.messageRevision,outgoing?.requestId,waitingForReply]);
  useLayoutEffect(()=>{
    const saved=anchor.current,viewport=messages.current;
    if(saved&&viewport){const row=[...viewport.querySelectorAll<HTMLElement>('[data-message-id]')].find(item=>item.dataset.messageId===saved.id);if(row)viewport.scrollTop+=row.getBoundingClientRect().top-viewport.getBoundingClientRect().top-saved.offset;anchor.current=null;}
  },[page]);
  const loadOlder=async()=>{
    if(!page?.before||olderLock.current)return;
    const id=chatId,before=page.before;olderLock.current=true;setOlderBusy(true);setOlderError('');
    try{
      const data=await call('conversations.get',{id,before});
      if(!mounted.current||idRef.current!==id)return;
      if(data.conversation.id!==id||data.conversation.projectId!==projectId||data.conversation.archivedAt)throw new Error('这条对话已不可用。');
      const viewport=messages.current,row=viewport&&[...viewport.querySelectorAll<HTMLElement>('[data-message-id]')].find(item=>item.getBoundingClientRect().bottom>viewport.getBoundingClientRect().top);
      if(viewport&&row)anchor.current={id:row.dataset.messageId!,offset:row.getBoundingClientRect().top-viewport.getBoundingClientRect().top};
      nearEnd.current=false;setPage(previous=>mergeChatPage(previous,data,true));
    }catch(e){if(mounted.current&&idRef.current===id)setOlderError(productionErrorMessage(e));}
    finally{olderLock.current=false;if(mounted.current)setOlderBusy(false);}
  };
  const select=(key:string)=>{const next=keys.includes(key)?keys.filter(k=>k!==key):[...keys,key];setKeys(next);set(scope+':citations',JSON.stringify(next));set(scope+':citationState',next.length?'draft':'');setIssue('');};
  async function ensureChat(){
    if(idRef.current)return idRef.current;
    const chat=await call('conversations.create',{projectId});if(chat.projectId!==projectId)throw new Error('对话项目不匹配。');
    idRef.current=chat.id;set(scope,chat.id);if(mounted.current){setChatId(chat.id);setPage({conversation:chat,messages:[]});}return chat.id;
  }
  const run=async(fn:()=>Promise<void>)=>{if(lock.current)return;lock.current=true;setBusy(true);setIssue('');try{await fn();}catch(e){if(mounted.current)setIssue(productionErrorMessage(e));}finally{lock.current=false;if(mounted.current){setBusy(false);}}};
  const attach=(incoming?:string[])=>run(async()=>{
    const paths=incoming||await window.studio.call('dialog.files',{kind:'sources'});if(!paths.length||!mounted.current)return;
    const problem=chatAttachmentSelectionIssue(files,paths);if(problem)throw new Error(problem);
    const id=await ensureChat(),added=await call('conversations.attach',{id,paths}),next=[...files,...added];set(scope+':files',JSON.stringify(next));if(mounted.current)setFiles(next);
  });
  async function chatMaterials(id:string,attachments:AssistantChatAttachment[],sources:FeedbackTurn['sources']){
    const materials=[...attachments];
    for(const source of sources){
      const key=scope+':source:'+id+':'+source.key;
      let file=decode<AssistantChatAttachment|null>(key,null);
      if(!file){
        [file]=await call('conversations.attach',{id,paths:[source.path]});
        if(!file)throw Error('参考图未能加入对话。');
        set(key,JSON.stringify(file));
      }
      materials.push(file);
    }
    return materials;
  }
  async function deliverFeedback(turn:FeedbackTurn){
    storeFeedbackTurn(scope,{...turn,status:'sending',error:undefined});
    try{
      const id=turn.conversationId||await ensureChat();
      updateFeedbackTurn(scope,turn,{conversationId:id});
      const materials=await chatMaterials(id,turn.files,turn.sources);
      const receipt=await call('conversations.message',{id,text:turn.text,requestId:turn.requestId,modelScope:'video-codex',
        ...(turn.reference?{reference:turn.reference}:{}),...(materials.length?{attachmentIds:materials.map(f=>f.id)}:{})});
      if(!receipt.accepted||receipt.conversationId!==id)throw Error('这条消息未收到受理回执。');
      updateFeedbackTurn(scope,turn,{status:'accepted',error:undefined});
      if(mounted.current)setRetry(n=>n+1);
    }catch(error){
      updateFeedbackTurn(scope,turn,{status:'failed',error:productionErrorMessage(error)});
    }
  }
  const retryFeedback=()=>run(async()=>{
    if(!outgoing)return;
    const turn=modelFailed?{...outgoing,requestId:crypto.randomUUID(),createdAt:new Date().toISOString()}:outgoing;
    await deliverFeedback(turn);
  });
  const send=()=>run(async()=>{
    if(missing||composing.current||(!draft.trim()&&!files.length)||!!readError||!!catalogError)return;
    const citations=selection.filter((value):value is OutputCitation=>!!value),value=draft,video=feedbackTaskId?rows.find(row=>row.category==='视频'):undefined;
    if(feedbackTaskId&&!video)throw new Error('本次视频输入未能读取，请重新打开视频。');
    const promptOnly=feedbackMode==='prompt' || citations.length>0 && citations.every(row=>row.category==='视频提示词' || row.category==='视频');
    const context=video?[...new Map([...citations,...rows.filter(row=>row.category==='视频提示词'),video].map(row=>[row.key,row])).values()]:citations;
    const request=citationRequest(value.trim()||'请查看这份参考。',context);
    if(request.length>100000)throw new Error('引用内容较长，请减少本轮引用后发送。');
    const reference=feedbackTaskId?(promptOnly?video?.reference:citations.length===1?citations[0].reference:undefined):messageReference(citations,playing),sourceImages=citations.filter(c=>c.sourceFile&&(!reference||c.reference!==reference));
    const sources=sourceImages.map(row=>({key:row.key,path:row.sourceFile!}));
    const problem=chatAttachmentIssue([...files,...sources.map(()=>({kind:'image' as const}))]);if(problem)throw new Error(problem);
    if(feedbackTaskId){
      if(waitingForReply)return;
      const turn:FeedbackTurn={requestId:crypto.randomUUID(),createdAt:new Date().toISOString(),conversationId:idRef.current||undefined,
        text:request,reference,files:[...files],sources,status:'sending'};
      nearEnd.current=true;setPicker(false);setDraft('');setFiles([]);setKeys([]);
      set(scope+':draft','');set(scope+':files','[]');set(scope+':citations','[]');set(scope+':citationState','');
      await deliverFeedback(turn);return;
    }
    const id=await ensureChat(),materials=await chatMaterials(id,files,sources);
    const key=scope+':pending',submission=pendingChatSubmission(null,decode(key,null),id,request,()=>crypto.randomUUID(),chatMaterialKey(materials,reference||null));set(key,JSON.stringify(submission));
    await call('conversations.message',{id,text:request,requestId:submission.requestId,...(reference?{reference}:{}),...(materials.length?{attachmentIds:materials.map(f=>f.id)}:{})});
    set(key,'');if(get(scope+':draft')===value)set(scope+':draft','');set(scope+':files','[]');
    if(keys.length){set(scope+':citationState','');if(playing){set(scope+':citations','[]');if(mounted.current)setKeys([]);}}
    if(mounted.current){setDraft('');setFiles([]);setPicker(false);nearEnd.current=true;setRetry(n=>n+1);editor.current?.focus();}
  });
  const blocked=busy||waitingForReply||!!readError||!!catalogError||!!chatId&&!page;
  const visibleMessages=page?.messages.slice()||[];
  if(outgoing&&!savedUser&&!reply){
    const optimistic:AssistantChatMessage={id:outgoing.requestId,requestId:outgoing.requestId,role:'user',text:outgoing.text,
      createdAt:outgoing.createdAt,attachments:outgoing.files};
    visibleMessages.push(optimistic);
  }
  const drop=useImageDrop({disabled:blocked,onError:setIssue,onFiles:files=>attach(files.map(item=>item.path))});
  const profile=modelConnection?.profile;
  const modelConfigured=!!(profile?.baseUrl && profile.model && profile.hasKey);
  const latestReply=page?.messages.findLast(message=>message.role==='assistant');
  return <div {...drop} className="codex-body" hidden={hidden}>
    {picker&&<div className="codex-picker" role="region" aria-label="引用产出" onKeyDown={e=>{if(e.key==='Escape'){e.stopPropagation();setPicker(false);editor.current?.focus();}}}>
      <header><strong>引用产出 <small aria-live="polite">{keys.length ? `已选 ${keys.length}` : ''}</small></strong><button type="button" aria-label="收起引用列表" onClick={()=>{const done=captureCompletion();setPicker(false);editor.current?.focus();done();}}><Check size={14}/>完成</button></header>
      <label className="codex-search"><Search size={15}/><input autoFocus aria-label="搜索产出" placeholder="搜索名称或内容" value={query} onChange={e=>setQuery(e.target.value)}/></label>
      <div className="codex-kinds">{([null,...(feedbackTaskId?groups.filter(g=>rows.some(row=>row.category===g)):groups.filter(g=>g!=='分场'))] as const).map(g=><button key={g||'all'} type="button" aria-pressed={group===g} onClick={()=>setGroup(g)}>{g||'全部'}</button>)}</div>
      {group==='资产'&&<div className="codex-asset-kinds" role="group" aria-label="资产类型">{([undefined,'角色','场景','道具','氛围图','参考图'] as const).map(kind=><button type="button" key={kind||'all'} aria-pressed={assetKind===kind} onClick={()=>setAssetKind(kind)}>{kind||'全部资产'}</button>)}</div>}
      <div className="codex-output-list">{groups.filter(g=>visible.some(r=>r.category===g)).map(g=><section key={g} className={g==='资产'?'is-image-group':''}><h3>{g}<small>{visible.filter(r=>r.category===g).length}</small></h3><div>{visible.filter(r=>r.category===g).map(r=>{const Icon=kinds[r.category],selected=keys.includes(r.key);return <button type="button" key={r.key} aria-label={r.category+'：'+r.title} aria-pressed={selected} onClick={()=>select(r.key)}>
        <i className="codex-output-art">{r.image?<Media projectId={projectId} path={r.image}/>:<Icon size={20}/>}</i><span className="codex-output-copy"><strong>{r.title}</strong>{r.assetKind&&<em>{r.assetKind}</em>}{!r.image&&r.excerpt&&<small>{r.excerpt}</small>}</span><i className="codex-output-check">{selected&&<Check size={12}/>}</i>
      </button>;})}</div></section>)}{!visible.length&&<p>{query?'没有匹配的产出':group?`当前项目还没有${group}产出`:'暂无可引用的产出'}</p>}</div>
    </div>}
    <div className="codex-thread" hidden={picker} ref={messages} onScroll={e=>{const el=e.currentTarget;nearEnd.current=el.scrollHeight-el.scrollTop-el.clientHeight<85;}}>
      {page?.before&&<div className="codex-history"><button type="button" disabled={olderBusy} onClick={()=>void loadOlder()}>{olderBusy?'正在读取…':'加载更早消息'}</button>{olderError&&<p role="alert">{olderError}</p>}</div>}
      {!visibleMessages.length&&<div className="codex-empty">{feedbackTaskId?<div className="conversation-empty-art" aria-hidden="true"><PixelSpeaker role="user"/><span className="conversation-link"/><PixelSpeaker role="assistant"/></div>:robot}<p>{chatId&&!page?'读取对话…':feedbackTaskId?'想调整这版视频的哪一处？':'想聊聊哪一处？'}</p></div>}
      {visibleMessages.map(msg=>{
        const parts=msg.role==='user'?msg.text.split('\n\n〔引用产出〕'):null;
        const setupIssue=chatModelSetupIssue(msg,profile);
        const activeIssue=!!setupIssue && !!modelConnection && !modelConfigured && msg.id===latestReply?.id;
        const text=setupIssue?(activeIssue?setupIssue:'这条消息未能连接文字模型。'):parts?.[1]?parts[0]:msg.text;
        const local=msg.role==='user'&&outgoing&&matchesFeedbackRequest(msg.requestId,outgoing)&&!savedUser&&!reply?outgoing:undefined;
        const turnKey=msg.role==='user'&&msg.requestId?'user:'+msg.requestId.replace(/^chat-/,''):msg.id;
        return <div key={turnKey} className="codex-turn">{parts?.[1]&&<small className="codex-sent-refs"><AtSign size={12}/>{parts[1].split('\n')[0]}</small>}<ChatMessage projectId={projectId} project={catalog?.project} tasks={catalog?.tasks} message={text===msg.text?msg:{...msg,text,...(parts?.[1]?{reference:undefined}:{})}}
        delivery={local} onRetry={local?.status==='failed'?()=>void retryFeedback():undefined} retryDisabled={busy}
        onOpenMedia={onOpenProject?media=>onOpenProject(projectId,media.assetId?1:media.shotId?3:undefined,media.assetId?{kind:'asset',id:media.assetId,revisionId:media.revisionId}:media.shotId?{kind:'shot',id:media.shotId,taskId:media.taskId}:media.taskId?{kind:'task',id:media.taskId,taskId:media.taskId}:undefined):undefined}
        onOpenResult={onOpenProject?()=>{const target=resultLocation(msg.result);onOpenProject(projectId,target.stage,target.focus);}:undefined}/>
        {activeIssue&&<button type="button" className="codex-mention codex-model-fix" onClick={onOpenModelSettings}>设置文字模型</button>}
        {modelFailed&&msg.id===reply?.id&&<button className="codex-mention codex-retry" type="button" disabled={busy} onClick={()=>void retryFeedback()}>重试</button>}
        </div>;})}
      {waitingForReply&&<div className="codex-response-pending" role="status" aria-live="polite" aria-label="Codex 正在回复"><span className="codex-pending-avatar" aria-hidden="true"><PixelSpeaker role="assistant"/></span><span>Codex 正在回复</span><span className="codex-pending-pixels" aria-hidden="true"><i/><i/><i/></span></div>}
    </div>
    {(issue||readError||catalogError)&&<p className="codex-error" role="alert">{issue||readError||catalogError} {(readError||catalogError)&&<button onClick={()=>setRetry(n=>n+1)}>重试</button>}</p>}
    <form className="codex-compose" onSubmit={e=>{e.preventDefault();if(!blocked)void send();}}>
      {feedbackTaskId && <div className="workbench-feedback-mode" role="group" aria-label="反馈处理"><button type="button" aria-pressed={feedbackMode==='auto'} disabled={blocked} onClick={()=>setFeedbackMode('auto')}>自动判断</button><button type="button" aria-pressed={feedbackMode==='prompt'} disabled={blocked} onClick={()=>setFeedbackMode('prompt')}>修改提示词</button></div>}
      {!feedbackTaskId&&!keys.length&&playing&&<small className="codex-playing"><Film size={12}/>正在看：{playing.label}</small>}
      {(keys.length>0||files.length>0)&&<div className="codex-chips">{keys.map((k,i)=><RemovalButton key={k} disabled={busy} title="移除引用" label={'移除引用 '+(selection[i]?.title||'不可用的产出')} onClick={()=>select(k)}><AtSign size={12}/>{selection[i]?.title||'产出已不可用'}</RemovalButton>)}{files.map(f=><RemovalButton key={f.id} disabled={busy} label={'移除附件 '+f.name} onClick={()=>{const next=files.filter(x=>x.id!==f.id);setFiles(next);set(scope+':files',JSON.stringify(next));}}><Paperclip size={12}/>{f.name}</RemovalButton>)}</div>}
      <textarea ref={editor} rows={2} aria-label="对话内容" placeholder={feedbackTaskId?"描述要调整的画面、动作或节奏…":"发消息…"} value={draft} maxLength={88000} readOnly={busy} onChange={e=>{setDraft(e.target.value);set(scope+':draft',e.target.value);}} onCompositionStart={()=>{composing.current=true;}} onCompositionEnd={()=>{composing.current=false;}} onKeyDown={e=>{if(e.key==='@'&&!e.nativeEvent.isComposing&&(!draft||/\s$/.test(draft))){e.preventDefault();setQuery('');setPicker(true);}if(!e.nativeEvent.isComposing&&shouldSendChat(e,composing.current)){e.preventDefault();if(!blocked)void send();}}}/>
      <footer><button type="button" className="codex-mention" aria-expanded={picker} disabled={busy} onClick={()=>{if(!picker)setQuery('');setPicker(!picker);}}><AtSign size={15}/>引用产出</button><button type="button" className="script-icon" aria-label="添加附件" title="添加附件" disabled={blocked} onClick={()=>void attach()}><Paperclip size={15}/></button><button className="codex-send" type="submit" aria-busy={!!feedbackTaskId&&waitingForReply} aria-label="发送消息" title="发送 · ⌘ / Ctrl + Enter" disabled={blocked||missing||(!draft.trim()&&!files.length)}><ArrowUp size={18}/></button></footer>
    </form>
  </div>;
}
