import {saveWorkspacePages} from '../app/page-save';
import {useGenerationFlight,startGenerationFlight} from '../app/generation-flight';
import {CompletionFeedback,captureCompletion} from '../app/completion-feedback';
import {useButtonFeedback} from '../app/useButtonFeedback';
import { Suspense, lazy, startTransition, useCallback, useEffect, useRef, useState } from "react";
import {
  CheckCircle2,
  CircleAlert,
  ArrowLeft,
  X,
  Film,
} from "lucide-react";
import type { Bootstrap, Input } from "../../shared/types";
import { PagePanel } from "../app/PagePanel";
import { AppNavigation } from "../app/AppNavigation";
import { MovieSearchDialog } from "../app/MovieSearchDialog";
import {
  Empty,
  Spinner,
  unsavedSections,
  useUnsavedChanges,
  pages,
  type Notification,
  type Page,
  type SettingsDestination,
  type RunAction,
} from "../app/shared";
import type { SkillDestination } from "../app/research-next-step";
import { assistantCache } from "../app/task-cache";
import type { ProductionFocus } from "../production/shared";
import {useWorkspaceNavigation} from "../app/useWorkspaceNavigation";
import {WorkspaceBackdrop} from "../app/WorkspaceBackdrop";

const CodexDock=lazy(()=>import('../assistant/ResultChat').then(m=>({default:m.CodexDock})));
const ProductionView = lazy(() => import("../ProductionView").then(module => ({default: module.ProductionView})));
const CreateView = lazy(() => import("./CreatePage").then(module => ({default: module.CreateView})));
const JobsView = lazy(() => import("./JobsPage").then(module => ({default: module.JobsView})));
const LibraryAssetShelf = lazy(() => import("./library/LibraryAssetShelf").then(module => ({default: module.LibraryAssetShelf})));
const LibraryView = lazy(() => import("./LibraryPage").then(module => ({default: module.LibraryView})));
const SettingsView = lazy(() => import("./SettingsPage").then(module => ({default: module.SettingsView})));
const SkillsView = lazy(() => import("./SkillsPage").then(module => ({default: module.SkillsView})));
const UnifiedTaskCenter = lazy(() => import("./UnifiedTaskCenter").then(module => ({default: module.UnifiedTaskCenter})));

export function App({initialProjectView="home",initialPage="projects",initialOpen,workspaceReturn}:{initialProjectView?:"home"|"create";initialPage?:Page;workspaceReturn?:{label:string;close:()=>void;home:()=>void;openProject?:(id:string,stage?:number,focus?:ProductionFocus)=>Promise<boolean>;sessionTasks?:React.ReactNode;taskView?:'tasks'|'conversations';initialTaskAttention?:boolean;preferredProjectId?:string;settings?:React.ReactNode;setCaption?:(title?:string,backLabel?:string,onBack?:()=>void)=>void};initialOpen?:{projectId:string;stage:number;at:number}}={}) {
  useButtonFeedback();
  useGenerationFlight();
  const [workspaceTitle,setWorkspaceTitle]=useState('');
  const {page,setPage,backPage,returnLabel,returnToWork,resetToHome}=useWorkspaceNavigation(initialPage,workspaceTitle);
  const [settingsTarget,setSettingsTarget]=useState<{section:SettingsDestination;at:number}>();
  const [workspaceProject,setWorkspaceProject]=useState('');
  const rememberWorkspace=useCallback((id:string,title='')=>{setWorkspaceProject(id);setWorkspaceTitle(title);},[]);
  const [productionDirty, setProductionDirty] = useState(false);
  useUnsavedChanges("项目工作区", productionDirty);
  const [data, setData] = useState<Bootstrap | null>(null);
  const [bootError, setBootError] = useState("");
  const [notification, setNotification] = useState<Notification | null>(null);
  const [busy, setBusy] = useState("");
  const [selectedJob, setSelectedJob] = useState("");
  const [openSkill, setOpenSkill] = useState<SkillDestination | null>(null);
  const [jobDetailOpen, setJobDetailOpen] = useState(false);
  const [openProject, setOpenProject] = useState<{ projectId: string; stage?: number; focus?: ProductionFocus; at: number } | null>(initialOpen||null);
  const [moviePick, setMoviePick] = useState<{url: string; at: number} | null>(null);
  const [movieOpen, setMovieOpen] = useState(false);
  const mounted = useRef(true);
  const refreshing = useRef<Promise<void> | null>(null);
  const initialBootstrap = useRef(true);
  const embedded = Boolean(workspaceReturn);
  const refresh = useCallback(async () => {
    if (!window.studio) {
      setBootError("桌面连接尚未建立。请从源筑映画应用启动影视创作台。");
      return;
    }
    if (refreshing.current) return refreshing.current;
    refreshing.current = (async () => {
      const next = await window.studio.call("bootstrap");
      if (mounted.current) {
        const show = () => {
          setData(next);
          setBootError("");
        };
        if (embedded && initialBootstrap.current) startTransition(show);
        else show();
        initialBootstrap.current = false;
      }
    })();
    try { await refreshing.current; } finally { refreshing.current = null; }
  }, [embedded]);
  const saveTextModel = useCallback(async (input: Input<'settings.saveTextModel'>) => {
    const settings = await window.studio.call('settings.saveTextModel', input);
    setData(current => current ? {...current, settings} : current);
  }, []);
  const run: RunAction = useCallback(
    async (name, operation) => {
      setBusy(name);
      const completion=captureCompletion();
      const flight=startGenerationFlight(name);
      try {
        const result = await operation();
        await flight(result!==undefined);
        if(result!==undefined)completion();
        await refresh().catch(() =>
          setNotification({
            kind: "info",
            message: "操作已完成，列表暂时未能刷新。稍后可重新打开对应页面。",
          }),
        );
        return result;
      } catch (error) {
        await flight(false);
        setNotification({
          kind: "error",
          message: error instanceof Error ? error.message : String(error),
        });
        return undefined;
      } finally {
        setBusy("");
      }
    },
    [refresh],
  );
  useEffect(() => {
    mounted.current = true;
    refresh().catch((error) => setBootError(String(error)));
    let timer: ReturnType<typeof setTimeout>;
    const unsubscribe = window.studio?.onEvent((event) => {
      if (event.type === "movie" && event.url) {
        setMoviePick({url: event.url, at: Date.now()});
        setPage(current => current === "projects" ? "projects" : "create");
      }
      if (event.type === "production") {
        assistantCache.invalidate();
      } else {
        clearTimeout(timer);
        timer = setTimeout(() => { if (document.visibilityState !== "hidden") void refresh().catch(() => undefined); }, 160);
      }
    });
    const onFocus = () => { if (document.visibilityState !== "hidden") void refresh().catch(() => undefined); };
    window.addEventListener("focus", onFocus);
    return () => {
      mounted.current = false;
      clearTimeout(timer);
      window.removeEventListener("focus", onFocus);
      unsubscribe?.();
    };
  }, [refresh]);
  useEffect(() => {
    if (!notification || notification.kind === "error") return;
    const timer = setTimeout(() => setNotification(null), 6000);
    return () => clearTimeout(timer);
  }, [notification]);
  useEffect(() => {
    if(workspaceReturn)return;
    const warn = (event: BeforeUnloadEvent) => {
      if (unsavedSections.size && !window.confirm(`${[...unsavedSections].join("、")}有未保存的修改。确定关闭并丢弃这些修改吗？`)) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [workspaceReturn]);
  const navigate = (next: Page, section?:SettingsDestination) => {
    setMovieOpen(false);
    if(page==='create'&&next==='skills'){returnToWork();return;}
    if(next==='jobs')setJobDetailOpen(false);
    if(next==='settings'&&section)setSettingsTarget({section,at:Date.now()});
    setPage(next);
  };
  const leaving=useRef(false);
  useEffect(()=>{
    if(!workspaceReturn?.setCaption||initialPage!=='skills'&&initialPage!=='images'&&initialPage!=='library')return;
    const title=page==='create'?'新建风格资产':pages.find(item=>item.id===page)?.title;
    if(page==='create'||page==='settings'&&(backPage==='create'||backPage==='images'||backPage==='library')){
      workspaceReturn.setCaption(title,returnLabel,()=>{
        if(leaving.current||busy)return;
        leaving.current=true;
        void saveWorkspacePages().then(saved=>{if(saved)returnToWork();})
          .catch(error=>setNotification({kind:'error',message:String(error)}))
          .finally(()=>{leaving.current=false;});
      });
    }else workspaceReturn.setCaption(title);
  },[backPage,busy,initialPage,page,returnLabel,returnToWork,workspaceReturn]);
  async function leaveWorkspace(home=false){
    if(!workspaceReturn||leaving.current||busy)return;
    leaving.current=true;
    try{if(await saveWorkspacePages())(home?workspaceReturn.home:workspaceReturn.close)();}
    catch(error){setNotification({kind:'error',message:String(error)})}
    finally{leaving.current=false;}
  }
  async function visitProject(projectId:string,stage?:number,focus?:ProductionFocus){
    if(workspaceReturn?.openProject){
      if(leaving.current||busy)return;
      leaving.current=true;
      try{
        if(!await saveWorkspacePages())return;
        if(await workspaceReturn.openProject(projectId,stage,focus))return;
      }catch(error){setNotification({kind:'error',message:String(error)});return;}
      finally{leaving.current=false;}
    }
    setOpenProject({projectId,stage,focus,at:Date.now()});setPage("projects");
  }
  const goHome = () => {if(workspaceReturn){void leaveWorkspace(true);return;}setMovieOpen(false);setOpenProject({projectId:"",at:Date.now()});resetToHome();};
  const addMovieReference = (url: string) => {
    setMoviePick({url, at: Date.now()});
    setMovieOpen(false);
    setPage(current => current === "projects" ? "projects" : "create");
  };
  const props = data ? { data, refresh, run, busy, navigate } : null;
  return (
    <div className="app-shell" onClickCapture={event=>{if(event.target instanceof Element && event.target.closest("[data-open-project]"))setMovieOpen(false);}} onPointerDownCapture={event => {event.currentTarget.dataset.lastInput = 'pointer';}} onKeyDownCapture={event => {event.currentTarget.dataset.lastInput = 'keyboard';}}>
      <header className="workspace-header">
        <div className="workspace-window-clearance" aria-hidden="true"/>
        {workspaceReturn && page==='projects' && <button className="workspace-return" onClick={()=>void leaveWorkspace()}><ArrowLeft size={17}/>{workspaceReturn.label}</button>}
        {page === 'projects' ? <div id="production-toolbar"/> : <div className="workspace-route-heading"><button type="button" className="workspace-return" aria-label={workspaceReturn?.label || returnLabel} title={workspaceReturn?.label || returnLabel} onClick={()=>{setMovieOpen(false);workspaceReturn ? void leaveWorkspace() : returnToWork();}}><ArrowLeft size={17}/><span>{workspaceReturn?.label || returnLabel}</span></button><div className="workspace-route-title">{pages.find(item => item.id === page)?.title}</div></div>}
        {page !== "projects" && <div className="workspace-header-tools">
          <button type="button" className="desk-icon" title="影片检索" aria-label="影片检索" disabled={!data} onClick={() => setMovieOpen(true)}><Film size={20}/></button>
        </div>}
      </header>
      {!workspaceReturn && <AppNavigation
        page={page}
        testMode={data?.testMode===true}
        navigate={navigate}
        onHome={goHome}
      />}
      <div className="workspace">
        <WorkspaceBackdrop page={page}/>
        {!data ? (
          <div className="boot-screen">
            {bootError ? (
              <Empty
                icon={CircleAlert}
                title="暂时无法打开工作台"
                detail={bootError}
              >
                <button
                  className="button primary"
                  onClick={() =>
                    refresh().catch((error) => setBootError(String(error)))
                  }
                >
                  重新连接
                </button>
              </Empty>
            ) : (
              <Spinner label="正在打开本地工作台…" />
            )}
          </div>
        ) : (
          <main>
            <PagePanel active={page === "projects"} label="创作台" resetKey={page}>
                <ProductionView onWorkspaceProject={rememberWorkspace} initialView={initialProjectView} onMovieSearch={()=>setMovieOpen(true)} onOpenTasks={() => navigate('jobs')} onTrySkill={(skillId, projectId) => { setOpenSkill({skillId, projectId, tab: "try", at: Date.now()}); setPage("skills"); }} active={page === "projects"} data={data} pickedMovie={page === "projects" ? moviePick : null} onMovieConsumed={() => setMoviePick(null)} onDirtyChange={setProductionDirty} openRequest={openProject} onOpenConsumed={() => setOpenProject(null)}/>
            </PagePanel>
            <PagePanel active={page === "create"} label="风格研究" resetKey={page}>
              <CreateView
                {...props!}
                pickedMovie={page === "projects" ? null : moviePick}
                onMovieConsumed={() => setMoviePick(null)}
                onCreated={(job) => {
                  setSelectedJob(job.id);
                  setJobDetailOpen(true);
                  setPage("jobs");
                }}
              />
            </PagePanel>
            <PagePanel active={page === "jobs"} label="任务中心" resetKey={`${page}:${jobDetailOpen}`}>
              {jobDetailOpen ? <><button className="button task-center-back" onClick={() => setJobDetailOpen(false)}><ArrowLeft size={15} />返回任务中心</button><JobsView
                {...props!}
                selectedId={selectedJob}
                setSelectedId={setSelectedJob}
                onOpenSkill={(skillId, tab) => { setOpenSkill({ skillId, tab, at: Date.now() }); setPage("skills"); }}
              /></> : <UnifiedTaskCenter fixedView={workspaceReturn?.taskView} initialAttention={workspaceReturn?.initialTaskAttention} sessionTasks={workspaceReturn?.sessionTasks} active={page === "jobs"} data={data} run={run} busy={busy} onOpenJob={id => { setSelectedJob(id); setJobDetailOpen(true); }} onOpenProject={visitProject} />}
            </PagePanel>
            <PagePanel active={page === "skills"} label="风格资产" resetKey={page}>
                <SkillsView {...props!} saveOnLeave={!!workspaceReturn} notify={setNotification} openSkill={openSkill} active={page === 'skills'} onOpenProject={visitProject} />
            </PagePanel>
            <PagePanel active={page === "images"} label="图片资产库" resetKey={page}>
                <LibraryAssetShelf libraryId={data.settings.nasId} preferredProjectId={workspaceReturn?.preferredProjectId||workspaceProject} onConnect={()=>navigate('settings','storage')}/>
            </PagePanel>
            <PagePanel active={page === "library"} label="团队资料库" resetKey={page}>
                <LibraryView {...props!} />
            </PagePanel>
            <PagePanel active={page === "settings"} label="设置" resetKey={page}>
                <SettingsView {...props!} target={settingsTarget} notify={setNotification} />
                {workspaceReturn?.settings}
            </PagePanel>
          </main>
        )}
      </div>
      <CompletionFeedback/>
      {data&&<Suspense fallback={null}><CodexDock currentProject={page==="projects"?workspaceProject:""} modelConnection={{profile:data.settings.provider,save:saveTextModel}} onOpenProject={visitProject}/></Suspense>}
      {notification && (
        <div role="status" className={`toast ${notification.kind}`}>
          <div>
            {notification.kind === "error" ? (
              <CircleAlert size={18} />
            ) : (
              <CheckCircle2 size={18} />
            )}
            <span>{notification.message}</span>
          </div>
          <button
            className="icon-button"
            aria-label="关闭提示"
            onClick={() => setNotification(null)}
          >
            <X size={16} />
          </button>
        </div>
      )}
      {movieOpen && data && <MovieSearchDialog onHome={goHome} onClose={() => setMovieOpen(false)} onPick={addMovieReference} onSettings={() => navigate('settings','movies')}/>}
    </div>
  );
}
