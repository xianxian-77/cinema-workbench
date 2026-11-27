import {confirmWorkspaceAction} from './app/workspace-confirm';
import {RemovalButton} from './app/RemovalButton';
import {createProductionAction} from './app/production-client';
import {generationTaskLabel} from './production/generation-activity';
import {ProductionActionCoordinator} from './production/workspace-owners';
import {useWorkspaceEditing} from './production/use-workspace-editing';
import {useWorkspaceNavigation} from './production/use-workspace-navigation';
import {startGenerationFlight} from './app/generation-flight';
import {captureCompletion} from './app/completion-feedback';
import { useCallback, useMemo, useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  ArrowLeft,
  LayoutDashboard,
  History,
  LoaderCircle,
  MessageSquare,
  X,
} from "lucide-react";
import type { Bootstrap } from "../shared/types";
import type { AssistantChatReference } from "../shared/assistant-conversations";
import { taskIsProcessing } from "../shared/task-state";
import type {
  ProductionProject,
  ProductionProjectSummary,
} from "../shared/production-types";
import { assistantCache, useCachedResource } from "./app/task-cache";
import { useWorkbench } from "./production/use-workbench";
import {useFrameGenerationActivity, useGenerationActivity} from './production/use-generation-activity';
import { AssistantConversations } from "./assistant/AssistantConversations";
import { CreateProjectForm } from "./create-project/CreateProjectForm";
import { createProjectWithContent } from "./create-project/creation-flow";
import type {
  CreateProjectDraft,
  CreateProjectIntent,
} from "./create-project/types";
import { AssetsPanel } from "./production/panels/AssetsPanel";
import {ScriptDialog} from "./production/frame/ScriptDialog";
import { ReferencePanel } from "./production/panels/ReferencePanel";
import { ScriptPanel } from "./production/panels/ScriptPanel";
import { ProductionStageRail } from "./production/ProductionStageRail";
import {ProjectFirstSetup} from "./create-project/ProjectFirstSetup";
import { ProjectDashboard } from "./production/ProjectDashboard";
import { episodesForProject, groupedProjects, projectGroupId } from "./production/project-episodes";
import { assetReady, projectBlockers, shotVideoPath, stageReady } from "./production/project-status";
import { dirtyScope } from "./production/selection-guard";
import { ShotPlanPanel } from "./production/panels/ShotPlanPanel";
import { VideoPanel } from "./production/panels/VideoPanel";
import {
  TaskPanel,
  VersionDrawer,
  WorkflowFooter,
} from "./production/panels/WorkflowExtras";
import { EditingPanel } from "./production/EditingPanel";
export { ProductionConfig } from "./production/EditingPanel";
import {Button, ProductionProviders, type Action, stages, text, useDialogFocus, type ProductionFocus} from "./production/shared";
import "./production.css";
import { FrameWorkflow } from "./production/frame/FrameWorkflow";
import { projectFrame } from "./production/frame/model";
import { CreativeWorkspace } from './production/CreativeWorkspace';
import { ProductionMeadow } from './production/ProductionMeadow';
import {enterWorkspace} from './production/workspace-entry';
import {ProjectTrash} from './production/ProjectTrash';
import {BackgroundGenerationContext,GenerationWait,generationLabel,type BackgroundGenerationEntry} from './production/GenerationWait';
import { WorkspaceChrome } from './production/WorkspaceChrome';
import {ProjectFormatDialog} from './production/ProjectFormatDialog';
import './production-styles/creative-workspace.css';
import './production-styles/task-usage.css';

export function ProductionView({
  data,
  pickedMovie,
  onMovieConsumed,
  onDirtyChange,
  active = true,
  initialView="home",
  openRequest,
  onOpenConsumed,
  onTrySkill,
  onOpenTasks, onMovieSearch, onWorkspaceProject,
}: {
  data: Bootstrap;
  pickedMovie: { url: string; at: number } | null;
  onMovieConsumed: () => void;
  onDirtyChange: (dirty: boolean) => void;
  active?: boolean;
  initialView?:"home"|"create";
  openRequest?: { projectId: string; stage?: number; focus?: ProductionFocus; at: number } | null;
  onOpenConsumed?: () => void;
  onTrySkill?: (skillId: string, projectId: string) => void;
  onOpenTasks: () => void; onMovieSearch?: () => void; onWorkspaceProject?:(id:string,title?:string)=>void;
}) {
  const production = useWorkbench(active);
  const generationActivity=useGenerationActivity(!active);
  const frameGenerationActivity=useFrameGenerationActivity(!active);
  const state = production.value;
  const generationWorkspace=useRef(state);generationWorkspace.current=state;
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [step, setStep] = useState(0);
  const [selectedShotId, setSelectedShotId] = useState("");
  const [focus, setFocus] = useState<ProductionFocus | null>(null);
  const [overviewOpen, setOverviewOpen] = useState(false);
  const [referenceOpen, setReferenceOpen] = useState(false);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [formatOpen,setFormatOpen]=useState(false);
  const [meadowFooter,setMeadowFooter]=useState<HTMLDivElement|null>(null);
  const [assistantOpen, setAssistantOpen] = useState(false);
  const [assistantReference, setAssistantReference] = useState<AssistantChatReference>();
  const [returnTarget, setReturnTarget] = useState<ProductionFocus | null>(null);
  const [scriptVersion, setScriptVersion] = useState<{
    projectId: string;
    text: string;
    at: number;
  } | null>(null);
  const [creating, setCreating] = useState(initialView==="create");
  const [actionBusy, setBusy] = useState("");
  const generationSequence=useRef(0);
  const generationForegroundTask=useRef<{sequence:number;id:string}|undefined>(undefined);
  const [generationMinimized,setGenerationMinimized]=useState(true);
  const [generationActivities,setGenerationActivities]=useState<Array<{id:number;title:string;name:string;projectId:string;projectTitle:string;submitting:boolean;taskId?:string}>>([]);
  const [backgroundGenerations,setBackgroundGenerations]=useState<Record<string,BackgroundGenerationEntry[]>>({});
  const reportBackgroundGeneration=useCallback((source:string,entries:BackgroundGenerationEntry[])=>{
    setBackgroundGenerations(current=>{
      if(JSON.stringify(current[source]||[])===JSON.stringify(entries))return current;
      const next={...current};if(entries.length)next[source]=entries;else delete next[source];return next;
    });
  },[]);
  const [creationPending, setCreationPending] = useState(false);
  const creationLock = useRef(false);
  const busy = actionBusy || (creationPending ? "projects.create" : "");
  const [trashOpen, setTrashOpen] = useState(false);
  const [projectQuery, setProjectQuery] = useState("");
  const [archivedRequest, setArchivedRequest] = useState<{ projectId: string; stage?: number; focus?: ProductionFocus } | null>(null);
  const editing = useWorkspaceEditing(active, onDirtyChange);
  const {dirty, dirtyEpoch, resetDirty, discardDirty, hasUnsaved, hasUnsavedScope} = editing;
  const {selected, navigate} = useWorkspaceNavigation(production, editing, setError);
  const [actions] = useState(() => new ProductionActionCoordinator());
  const actionVersion = useSyncExternalStore(actions.subscribe, actions.getSnapshot, actions.getSnapshot);
  const refresh = production.refresh;
  useEffect(() => {if (production.error) setError(production.error);}, [production.error]);
  useEffect(() => {
    if (!active || !openRequest || !state) return;
    if (hasUnsaved() && !window.confirm("当前项目有未保存的修改，确定切换项目吗？")) {
      onOpenConsumed?.();
      return;
    }
    if (openRequest.projectId === '') {
      discardDirty();
      void navigate('', () => {setCreating(false); setTrashOpen(false); setProjectQuery(''); setNotice(''); setError('');});
      onOpenConsumed?.();
      return;
    }
    const target = state.projects.find(project => project.id === openRequest.projectId);
    if (target) {
      discardDirty();
      void navigate(target.id, () => {
        setSelectedShotId(openRequest.focus?.kind === "shot" ? openRequest.focus.id : "");
        setFocus(openRequest.focus || null);
        setCreating(false);
        setTrashOpen(false);
        setOverviewOpen(openRequest.stage === undefined);
        setReferenceOpen(false);
        setReturnTarget(null);
        setStep(openRequest.stage ?? 0);
      });
    } else if (state.archivedProjects?.some(project => project.id === openRequest.projectId)) {
      setTrashOpen(true);
      setArchivedRequest({ projectId: openRequest.projectId, stage: openRequest.stage, focus: openRequest.focus });
      setError("任务关联的项目已在回收站，请先恢复项目，再回到对应阶段继续。");
    } else setError("此项目已不存在，任务记录仍会保留，但无法打开制作内容。");
    onOpenConsumed?.();
  }, [active, openRequest, state, onOpenConsumed, onDirtyChange, navigate]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 5000);
    return () => clearTimeout(timer);
  }, [notice]);
  const act: Action = useMemo(() => createProductionAction(
    async (action, payload, invoke) => {
      const operation = actions.begin(action, payload);
      if (!operation) return undefined;
      const generationTitle=generationLabel(action);
      const generationId=generationTitle?++generationSequence.current:0;
      if(generationTitle){
        setGenerationMinimized(false);
        const snapshot=generationWorkspace.current,current=snapshot?.selectedProject;
        const projectId=String(payload.projectId||current?.id||'');
        const name=current?.id===projectId?(current.assets.find(a=>a.id===payload.assetId)?.name||''):'';
        const projectTitle=snapshot?.projects.find(p=>p.id===projectId)?.title||current?.title||'';
        setGenerationActivities(items=>[...items.filter(item=>item.submitting||item.taskId),{id:generationId,title:generationTitle,name,projectId,projectTitle,submitting:true}]);
      }
      const foreground=operation.foreground;
      const completion=captureCompletion(action);
      const flight=startGenerationFlight(action,typeof payload.count==="number"?payload.count:3);
      if(foreground)setBusy(action);
      setError("");
      setNotice("");
      try {
        const result = await invoke();
        await flight(true);
        completion();
        if(action==='frame.program.generate'&&result&&typeof result==='object'&&'id' in result&&typeof result.id==='string'&&'status' in result&&result.status==='running'){
          generationForegroundTask.current={sequence:generationId,id:`frame-prompt:${result.id}`};
        }
        if(generationLabel(action)&&result&&typeof result==='object'&&'id' in result&&typeof result.id==='string'&&'kind' in result&&
          (result.kind==='image'||result.kind==='video')) {
          const taskId=result.id;
          setGenerationActivities(items=>items.map(item=>item.id===generationId?{...item,taskId}:item));
        }
        /**
         * 操作本身成功、但刷新失败时要分开处理：
         * 直接把刷新错误抛出去会让用户以为操作失败，
         * 甚至重复提交。正确做法是保留结果，另外提示刷新失败。
         */
        try {
          await refresh(true);
        } catch (refreshError) {
          setError(`操作已完成，但刷新工作区失败：${text(refreshError)}`);
        }
        return result as never;
      } catch (error) {
        await flight(false);
        setError(text(error));
        operation.fail(text(error).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, ''));
        return undefined;
      } finally {
        operation.finish();
        if(generationId)setGenerationActivities(items=>items.map(item=>item.id===generationId?{...item,submitting:false}:item));
        if (foreground) setBusy("");
      }
    }),
    [refresh, actions],
  );
  const isActing = actions.isActing;
  const project = state?.selectedProject || undefined;
  useEffect(()=>{if(active){const id=!creating&&selected&&project?.id===selected?selected:'';onWorkspaceProject?.(id,id?project?.title:'');}},[active,creating,selected,project?.id,project?.title,onWorkspaceProject]);
  const switching = production.loading && production.requestedId !== selected || !!project && project.id !== selected;
  const episodes = useMemo(() => project ? episodesForProject(state?.projects || [], project) : [], [project,state?.projects]);
  const groupRoot = project ? state?.projects.find((item) => item.id === projectGroupId(project)) : undefined;
  const groupIds = useMemo(() => new Set(episodes.map((episode) => episode.id)), [episodes]);
  const visibleProjects = groupedProjects(state?.projects || []);
  const matchingProjects = visibleProjects.filter((item) => item.title.toLocaleLowerCase().includes(projectQuery.trim().toLocaleLowerCase()));

  useEffect(() => {setAssistantOpen(false); setAssistantReference(undefined); setVersionsOpen(false);setFormatOpen(false);}, [selected]);
  const blockers = project ? projectBlockers(project, state?.tasks || []) : [];
  const projectTasks = useMemo(() => project ? (state?.tasks || []).filter((task) => task.projectId === project.id || task.kind === "image" && groupIds.has(task.projectId)) : [], [project,state?.tasks,groupIds]);
  const projectBatches = useMemo(() => project ? (state?.batches || []).filter(batch => batch.projectId === project.id || batch.kind === "image" && groupIds.has(batch.projectId)) : [], [project,state?.batches,groupIds]);
  const providerActions = useMemo(()=>({act,isActing,activeAction:actions.activeAction,actionError:actions.actionError,busy}),[act,isActing,actions,busy,actionVersion]);
  const providerEditing = useMemo(()=>({dirty,dirtyEpoch,hasUnsaved,hasUnsavedScope}),[dirty,dirtyEpoch,hasUnsaved,hasUnsavedScope]);
  const providerData = useMemo(()=>project?{project,projectEpisodes:episodes,tasks:projectTasks,batches:projectBatches,settings:state!.settings}:undefined,[project,episodes,projectTasks,projectBatches,state?.settings]);
  const activeTasks = projectTasks.filter(taskIsProcessing).length;
  const readyAssets = project?.assets.filter((asset) => assetReady(project, asset)).length || 0;
  const readyVideos = project?.shots.filter((shot) => !!project && !!shotVideoPath(project, shot, projectTasks)).length || 0;
  const workflowProgress = project ? Math.round((stages.filter((stage) => stageReady(project, stage.id)).length / stages.length) * 100) : 0;
  const progressLabel = project?.automationPolicy?.mode === "draft-auto" ? "草稿检查进度" : "制作进度";
  const leave = (operation: () => void) => {
    if (
      hasUnsaved() &&
      !window.confirm("当前页面有未保存的修改，确定离开吗？")
    )
      return false;
    discardDirty();
    operation();
    return true;
  };
  const goToStage = (index: number) => {
    const target = Math.max(0, Math.min(stages.length - 1, index));
    const navigate = () => {
      setNotice("");
      setOverviewOpen(false);
      setReferenceOpen(false);
      setStep(target);
      setReturnTarget(null);
    };
    if (target === step && !referenceOpen) navigate();
    else leave(navigate);
  };
  const goToTarget = (index: number, target: ProductionFocus, returnTo?: ProductionFocus) => leave(() => {
    const targetProjectId = target.projectId || selected;
    if (targetProjectId !== selected && !state?.projects.some((item) => item.id === targetProjectId)) {setError("关联分集暂不可用，请先在回收站中恢复项目。"); return;}
    void navigate(targetProjectId, () => {
      setNotice("");
      setOverviewOpen(false);
      setReferenceOpen(false);
      setSelectedShotId(target.kind === "shot" ? target.id : "");
      setFocus({...target});
      setStep(Math.max(0, Math.min(stages.length - 1, index)));
      setReturnTarget(returnTo ? {...returnTo, projectId: returnTo.projectId || selected} : null);
    });
  });
  const openAssistant = (reference?: AssistantChatReference) => {
    const shot = project?.shots.find((item) => item.id === selectedShotId);
    setAssistantReference(reference || (shot && (step === 2 || step === 3) ? {kind: "shot", id: shot.id, label: `镜头 ${shot.order} · ${shot.title}`} : undefined));
    setVersionsOpen(false);
    setAssistantOpen(true);
  };
  const openAssistantResult = (projectId: string, stage?: number, target?: ProductionFocus) => {
    const nextProject = state?.projects.find((item) => item.id === projectId);
    if (!nextProject) {setError("关联项目暂不可用，请先在回收站中恢复。"); return;}
    leave(() => {
      void navigate(projectId, () => {
        setSelectedShotId(target?.kind === "shot" ? target.id : "");
        setFocus(target ? {...target} : null);
        setStep(stage ?? 0);
        setOverviewOpen(stage === undefined);
        setReferenceOpen(false);
        setReturnTarget(null);
        setAssistantOpen(false);
      });
    });
  };
  const movieSeen = useRef(0);
  const setCreateDirty = useCallback(
    (value: boolean) => dirty(dirtyScope.project, value),
    [dirty],
  );
  const setEditDirty = useCallback((value: boolean) => dirty(dirtyScope.projectEdit, value), [dirty]);
  const archiveProject = async (item: ProductionProjectSummary) => {
    /**
     * 先确认归档，再走 leave()。
     * 反过来会让"确认放弃未保存修改"先执行，
     * 用户随后取消归档时未保存登记已经被清空，
     * 下次离开就不会再提示，修改可能被静默丢弃。
     */
    if (!await confirmWorkspaceAction(`将「${item.title}」移到回收站？文件和制作进度会保留，可以恢复。`)) return;
    leave(() => {
      void act("projects.archive", { id: item.id }).then(result => {
        if (result) {
          if (project && projectGroupId(project) === item.id) void navigate('');
          setNotice("项目已移到回收站，可以恢复。");
        }
      });
    });
  };
  const purgeProject = async (item: ProductionProjectSummary) => {
    if (!await confirmWorkspaceAction(`永久删除「${item.title}」？项目文件、聊天记录和制作历史将一并清理，无法从回收站恢复。关联的共享 Skill 和研究记录会保留。`)) return;
    void act("projects.purge", {id: item.id, confirmation: item.title}).then(result => {
      if (!result?.deleted) return;
      if (project && projectGroupId(project) === item.id) void navigate('');
      if (archivedRequest && (state?.archivedProjects || []).some((archived) => archived.id === archivedRequest.projectId && projectGroupId(archived) === item.id)) setArchivedRequest(null);
      setNotice(result.cleanupPending ? `已删除「${item.title}」的项目记录，部分本地文件暂未清理完成。` : `已永久删除「${item.title}」。`);
    });
  };
  const restoreProject=async(item:ProductionProjectSummary)=>{
    if(!await act('projects.restore',{id:item.id}))return;
    const request=archivedRequest&&(state?.archivedProjects||[]).some(p=>p.id===archivedRequest.projectId&&projectGroupId(p)===item.id)?archivedRequest:null;
    if(request){setTrashOpen(false);setArchivedRequest(null);void navigate(request.projectId,()=>{setSelectedShotId(request.focus?.kind==='shot'?request.focus.id:'');setFocus(request.focus||null);setStep(request.stage??0);setOverviewOpen(request.stage===undefined);setReferenceOpen(false);});}
    setNotice(`已恢复「${item.title}」`);
  };
  const createProject = useCallback(
    async (
      draft: CreateProjectDraft,
      intent: CreateProjectIntent,
      sourcePath?: string,
    ) => {
      if (creationLock.current || actions.hasPending()) {setError('当前操作尚未完成，请稍后创建项目。草稿已保留。');return false;}
      creationLock.current = true; setCreationPending(true);
      try {
        const result = await createProjectWithContent(draft, intent, sourcePath, act, async saved => {
          // Creation is committed even if opening the new project needs another try.
          setCreating(false); resetDirty();
          return navigate(saved.id, () => {
            setSelectedShotId(""); setFocus(null); setStep(0);
            setOverviewOpen(false); setReferenceOpen(false); setScriptVersion(null);
          });
        },true);
        if (!result) return false;
        if(result.bindingIssue)setError('项目已创建，但风格绑定未完成，请在风格资产中重新绑定。');
        if (!result.opened) setNotice(`「${result.project.title}」已创建，可从项目列表打开继续。`);
        return true;
      } finally {creationLock.current = false; setCreationPending(false);}
    },
    [act, navigate, resetDirty],
  );
  const chooseScript = useCallback(async () => {
    setError("");
    try {
      const files = await window.studio.call("dialog.files", {
        kind: "scripts",
      });
      return files[0];
    } catch (error) {
      setError(text(error));
      return undefined;
    }
  }, []);
  useEffect(() => {
    if (!pickedMovie || !project || movieSeen.current === pickedMovie.at)
      return;
    movieSeen.current = pickedMovie.at;
    void act("references.add", {
      projectId: project.id,
      name: "影片参考",
      kind: "url",
      value: pickedMovie.url,
      startSeconds: 0,
    }).then((result) => {
      if (result) {
        setReferenceOpen(true);
        setOverviewOpen(false);
        setNotice("已加入待确认参考。请填写片名及采样范围，再确认用于训练。");
        onMovieConsumed();
      } else movieSeen.current = 0;
    });
  }, [pickedMovie, project?.id, act, onMovieConsumed]);
  const allGenerationTasks=!active&&generationActivity.value!==null?generationActivity.value:[...(state?.tasks||[]),...(state?.workspaceTasks||[])];
  const waitingEntries:BackgroundGenerationEntry[]=generationActivities.flatMap(activity=>{
    const task=allGenerationTasks.find(task=>task.id===activity.taskId);
    const taskLabel=task&&generationTaskLabel(task);
    if(!activity.submitting&&!taskLabel)return [];
    const label=taskLabel||activity.title;
    return [{id:String(activity.id),title:[activity.name,label].filter(Boolean).join(' · '),projectId:activity.projectId,project:activity.projectTitle,phase:task?.status==='queued'?'queued':task?'running':'starting'}];
  });
  const knownTaskIds=new Set(generationActivities.map(activity=>activity.taskId));
  const recoveredTaskIds=new Set<string>();
  for(const task of allGenerationTasks){
    const label=generationTaskLabel(task);
    if(!label||knownTaskIds.has(task.id)||recoveredTaskIds.has(task.id))continue;
    recoveredTaskIds.add(task.id);
    const name=('targetName' in task?task.targetName:'')||state?.selectedProject?.assets.find(asset=>asset.id===task.targetId)?.name;
    const projectTitle='projectTitle' in task&&typeof task.projectTitle==='string'?task.projectTitle:'';
    waitingEntries.unshift({id:task.id,title:[name,label].filter(Boolean).join(' · '),projectId:task.projectId,project:projectTitle||state?.projects.find(project=>project.id===task.projectId)?.title||'',phase:task.status==='queued'?'queued':'running'});
  }
  const frameEntries = !active && frameGenerationActivity.value !== null ? frameGenerationActivity.value : Object.values(backgroundGenerations).flat();
  for(const entry of frameEntries){
    // A submission and its durable frame task are one operation, not two windows.
    if(entry.action&&generationActivities.some(activity=>activity.submitting&&activity.projectId===entry.projectId&&activity.title===generationLabel(entry.action!)))continue;
    if(!waitingEntries.some(item=>item.id===entry.id))waitingEntries.push(entry);
  }
  const multipleProjects=new Set(waitingEntries.map(entry=>entry.projectId)).size>1;
  const waitEntries=waitingEntries.map(entry=>({...entry,project:!active||multipleProjects||entry.projectId!==selected?entry.project:undefined}));
  const waitTitle=waitEntries.at(-1)?.title||'';
  const foregroundWaitId=waitEntries.find(entry=>entry.id===String(generationSequence.current))?.id||
    (generationForegroundTask.current?.sequence===generationSequence.current?waitEntries.find(entry=>entry.id===generationForegroundTask.current?.id)?.id:undefined);
  useEffect(()=>{
    if(!active||!generationActivities.length)return;
    const timer=window.setInterval(()=>void refresh().catch(()=>undefined),2000);
    return()=>window.clearInterval(timer);
  },[active,generationActivities.length,refresh]);
  useEffect(()=>{
    const activityComplete=(taskId:string)=>!active&&generationActivity.value!==null
      ?!generationActivity.value.some(task=>task.id===taskId&&generationTaskLabel(task))
      :state?.workspaceTaskCounts!==undefined
        ?!(state.workspaceTasks||[]).some(task=>task.id===taskId&&generationTaskLabel(task))
        :[...(state?.tasks||[]),...(state?.workspaceTasks||[])].some(task=>task.id===taskId&&!generationTaskLabel(task));
    setGenerationActivities(items=>items.some(item=>!item.submitting&&(!item.taskId||activityComplete(item.taskId)))
      ?items.filter(item=>item.submitting||item.taskId&&!activityComplete(item.taskId)):items);
  },[active,generationActivity.value,state?.tasks,state?.workspaceTasks,state?.workspaceTaskCounts]);
  const openWorkspaceProject = (item: ProductionProjectSummary, source?:HTMLElement) => leave(() => {
    setNotice('');
    enterWorkspace(source,()=>navigate(item.id, () => {
      setCreating(false); setTrashOpen(false); setSelectedShotId(''); setFocus(null);
      setArchivedRequest(null); setReturnTarget(null); setScriptVersion(null);
      setStep(item.nextStage); setReferenceOpen(false); setOverviewOpen(false);
    }));
  });
  if (!state)
    return (
      <div className="production-loading">
        {error ? (
          <>
            <p className="production-error">{error}</p>
            <Button
              onClick={() => refresh().catch((error) => setError(text(error)))}
            >
              重新连接
            </Button>
          </>
        ) : (
          <>
            <LoaderCircle className="spin" /> 正在打开项目工作区…
          </>
        )}
      </div>
    );
  return (
    <BackgroundGenerationContext.Provider value={reportBackgroundGeneration}>
    {waitTitle && <GenerationWait persistAcrossPages minimizeOnPageLeave key={generationSequence.current} title={waitTitle} entries={waitEntries} foregroundId={foregroundWaitId} initiallyMinimized={!active||generationMinimized} onMinimizedChange={setGenerationMinimized}/>}
    {active && <WorkspaceChrome projects={groupedProjects(state.projects)} selectedId={groupRoot?.id} title={groupRoot?.title} query={projectQuery} creating={creating} trash={trashOpen} busy={!!busy}
      onMovieSearch={onMovieSearch} onQuery={setProjectQuery} onOpen={openWorkspaceProject}
      onFormat={project&&!project.initialSetup?()=>leave(()=>{setError('');setFormatOpen(true);}):undefined}
      onArchive={archiveProject}/>}
    {active&&project&&formatOpen&&<ProjectFormatDialog key={project.id} project={project} busy={!!busy} error={error} onDirty={setEditDirty} onClose={()=>{setFormatOpen(false);setEditDirty(false);}} onSave={ratio=>act('projects.update',{id:project.id,patch:{aspectRatio:ratio,createFormatVersion:true}})} onTasks={()=>{setFormatOpen(false);setEditDirty(false);onOpenTasks();}}/>}
    {switching && <div role="status" className="production-working"><LoaderCircle className="spin" size={15} />正在打开项目…</div>}
    <section inert={switching} aria-busy={switching}
      className={`production-root ${creating && !project ? "is-creating" : ""} ${!project && !creating ? 'is-creative-home' : ''}`}
    >
      {project && <header className="production-heading">
        <div className="production-project-identity">
          <h1>{groupRoot?.title || project.title}</h1>
        </div>
        <div className="button-row">
          {!onWorkspaceProject && project && !project.initialSetup && !project.frame && (
            <button type="button" className={`button secondary ${assistantOpen ? "is-current" : ""}`} aria-label="助手" title="助手" aria-pressed={assistantOpen} onClick={() => openAssistant()}><MessageSquare size={15} /><span className="sr-only">助手</span></button>
          )}
          {project && !projectFrame(project) && (
            <button
              type="button"
              className={`button secondary ${overviewOpen ? "is-current" : ""}`}
              aria-label="概览" title="概览" aria-pressed={overviewOpen}
              onClick={() => {
                const toggle = () => { setOverviewOpen(!overviewOpen); setReferenceOpen(false); };
                if (referenceOpen) leave(toggle);
                else toggle();
              }}
            ><LayoutDashboard size={15}/><span className="sr-only">概览</span></button>
          )}
          {!project.frame && <button type="button" className="button secondary"
            aria-label="项目版本与恢复点" title="项目版本与恢复点" aria-haspopup="dialog"
            onClick={()=>setVersionsOpen(true)}><History size={16}/></button>}
          {project && !projectFrame(project) && <Button disabled={!!busy} onClick={() => leave(() => {void act("frame.enable", {projectId: project.id});})}>启用新版制作流程</Button>}
          {groupRoot && !project?.frame && <RemovalButton label="删除" title="移到回收站" disabled={!!busy} onClick={() => archiveProject(groupRoot)}/>}

        </div>
      </header>}
      {project && !projectFrame(project) && <section className="production-context-bar" aria-label="当前项目上下文">
        <div className="production-context-title">
          <span className="production-context-kicker">正在制作</span>
          <strong>{stages[step]?.label || "项目概览"}</strong>
          <span className="production-context-meta">{project.aspectRatio || "16:9"} · {project.assets.length} 个资产 · {project.shots.length} 个镜头</span>
        </div>
        <div className="production-context-progress" aria-label={`${progressLabel} ${workflowProgress}%`}>
          <div className="production-context-progress-copy"><span>{progressLabel}</span><strong>{workflowProgress}%</strong></div>
          <div className="production-context-progress-track"><span style={{ width: `${workflowProgress}%` }} /></div>
        </div>
        <div className="production-context-stats">
          <span><b>{readyAssets}</b>/{project.assets.length} 资产可用</span>
          <span><b>{readyVideos}</b>/{project.shots.length} 视频可用</span>
          <span className={blockers.length ? "is-warning" : ""}><b>{blockers.length}</b> 项待处理</span>
          {activeTasks > 0 && <span className="is-active"><b>{activeTasks}</b> 项运行中</span>}
        </div>
      </section>}
      {error && (
        <div role="alert" className="production-message error">
          <span>{error}</span>
          <button aria-label="关闭错误" onClick={() => setError("")}>
            <X size={15} />
          </button>
        </div>
      )}
      {notice && (
        <div role="status" className="production-message">
          {notice}
        </div>
      )}
      {busy && (
        <div role="status" className="production-working">
          <LoaderCircle className="spin" size={15} />
          正在处理，请稍候…
        </div>
      )}
      {project?.initialSetup ? <ProjectFirstSetup key={project.id} project={project} act={act} busy={!!busy} onDirty={setEditDirty}/> : project ? (
        <ProductionProviders
          key={`production-context:${project.id}`}
          actions={providerActions}
          data={providerData!}
          editing={providerEditing}
          navigation={{
            goToStage,
            goToTarget,
            openAssistant: onWorkspaceProject ? undefined : openAssistant,
            openReference: () => leave(() => {setOverviewOpen(false); setReferenceOpen(true);}),
            assistantOpen,
            focus,
            selectedShotId,
            selectShot: setSelectedShotId,
            scriptVersion: scriptVersion?.projectId === project.id ? scriptVersion : null,
            loadScriptVersion: (text) => {
              setVersionsOpen(false);
              setReferenceOpen(false);
              setOverviewOpen(false);
              setStep(0);
              setScriptVersion({ projectId: project.id, text, at: Date.now() });
            },
          }}
        >
          {projectFrame(project) ? (
            <>
              <FrameWorkflow key={`frame-workflow:${project.id}`} meadowFooter={meadowFooter} initialStage={(["script", "assets", "shots", "video", "edit"] as const)[step]}/>
              {active && referenceOpen && <ScriptDialog title="项目风格" footer={null} showCancel={false} busy={!!busy}
                onClose={()=>{
                  const hasStyleDraft=[dirtyScope.referenceNew,dirtyScope.referenceFrame,dirtyScope.reference].some(hasUnsavedScope);
                  if(!hasStyleDraft || window.confirm("放弃未保存的项目风格修改？"))setReferenceOpen(false);
                }}>
                <div className="project-style-editor"><ReferencePanel data={data} onTrySkill={onTrySkill}/></div>
              </ScriptDialog>}
            </>
          ) : <div className="production-workflow">
            <ProductionStageRail
              step={step}
              referenceOpen={referenceOpen}
              overviewOpen={overviewOpen}
              onOpenReference={() =>
                leave(() => {
                  setNotice("");
                  setReferenceOpen(true);
                  setOverviewOpen(false);
                })
              }
            />
            <main className="production-flow-main">
              {overviewOpen && (
                <ProjectDashboard project={project} tasks={state.tasks.filter((task) => task.projectId === project.id)} goToStage={goToStage} openReference={() => leave(() => { setOverviewOpen(false); setReferenceOpen(true); })}/>
              )}
              {referenceOpen ? (
                <>
                  <div className="production-stage-heading">
                    <h2>项目风格</h2>
                    <Button onClick={() => leave(() => setReferenceOpen(false))}>
                      返回制作流程
                    </Button>
                  </div>
                  <ReferencePanel data={data} onTrySkill={onTrySkill} />
                </>
              ) : (
                <div hidden={overviewOpen}>
                  {returnTarget?.kind === "asset" && <button type="button" className="button secondary production-return-target" onClick={() => goToTarget(1, returnTarget)}><ArrowLeft size={14} />返回资产：{project.assets.find((asset) => asset.id === returnTarget.id)?.name || "资产详情"}</button>}
                  {!!blockers.length && <aside className="production-blocker-strip" aria-label="待处理事项">{blockers.slice(0, 2).map((blocker) => <button type="button" key={blocker.label} onClick={() => blocker.reference ? leave(() => setReferenceOpen(true)) : goToStage(blocker.stage)}>{blocker.label}</button>)}{blockers.length > 2 && <button type="button" onClick={() => setOverviewOpen(true)}>查看全部</button>}</aside>}
                  <div key={`${project.id}:${step}`}>
                    {step === 0 && <ScriptPanel />}
                    {step === 1 && <AssetsPanel />}
                    {step === 2 && <ShotPlanPanel />}
                    {step === 3 && <VideoPanel />}
                    {step === 4 && <EditingPanel />}
                  </div>
                  <WorkflowFooter step={step} />
                </div>
              )}
            </main>
          </div>}

          <TaskPanel key={`task-panel:${project.id}`} showSummary={!projectFrame(project)} />
          {versionsOpen && <VersionDrawer onClose={() => setVersionsOpen(false)} />}
          <ProjectAssistant key={`project-assistant:${project.id}`} open={assistantOpen} active={active} project={project} reference={assistantReference} onClose={() => setAssistantOpen(false)} onOpenProject={openAssistantResult} />
        </ProductionProviders>
      ) : !creating ? (
        <CreativeWorkspace onTrash={()=>{setError('');setTrashOpen(true);}} trashOpen={trashOpen} projects={matchingProjects} allProjects={state.projects} tasks={state.workspaceTasks || []} taskCounts={state.workspaceTaskCounts} query={projectQuery}
          onOpen={openWorkspaceProject} onCreate={source=>enterWorkspace(source,()=>setCreating(true))} onClearSearch={() => setProjectQuery('')}
          onTasks={onOpenTasks}
          onTask={task => {void navigate(task.projectId, () => {
            setStep(task.kind === 'image' ? 1 : task.kind === 'export' ? 4 : 3);
            setFocus({kind: task.kind === 'image' ? 'asset' : 'task', id: task.kind === 'image' ? task.targetId : task.id, taskId: task.id});
            setSelectedShotId(task.kind === 'video' ? task.targetId : ''); setOverviewOpen(false); setReferenceOpen(false); setNotice('');
          });}}/>
      ) : <CreateProjectForm key={data.settings.workspacePath} workspacePath={data.settings.workspacePath} skills={data.skills} busy={busy} onCreate={createProject} onChooseScript={chooseScript} onCancel={()=>leave(()=>setCreating(false))} onDirtyChange={setCreateDirty}/>}
      {active&&trashOpen&&<ProjectTrash items={groupedProjects(state.archivedProjects||[])} error={error} busy={!!busy} cleanup={state.pendingProjectCleanup||0} onClose={()=>{setTrashOpen(false);setArchivedRequest(null);}} onRestore={item=>void restoreProject(item)} onPurge={purgeProject} onRetry={()=>{void act('projects.cleanup').then(result=>{if(result)setNotice(result.pending?'仍有文件待清理':'本地文件已清理');});}}/>}
      {active && project && !project.initialSetup && !creating &&
        (project.frame ? <div ref={setMeadowFooter}/> : <ProductionMeadow/>)}
    </section>
    </BackgroundGenerationContext.Provider>
  );
}

function ProjectAssistant({open, active, project, reference, onClose, onOpenProject}: {
  open: boolean;
  active: boolean;
  project: ProductionProject;
  reference?: AssistantChatReference;
  onClose: () => void;
  onOpenProject: (id: string, stage?: number, focus?: ProductionFocus) => void;
}) {
  const sessions = useCachedResource(assistantCache, active && open);
  const dialogRef = useDialogFocus<HTMLDivElement>(open, onClose);
  return <div className="production-assistant-backdrop" hidden={!open} onClick={(event) => {if (event.target === event.currentTarget) onClose();}}><div className="production-assistant-drawer" role="dialog" aria-modal="true" aria-label="项目助手" ref={dialogRef} tabIndex={-1}><header><div><strong>项目助手</strong><span>{project.title}</span></div><button type="button" className="icon-button" aria-label="收起项目助手" onClick={onClose}><X size={18} /></button></header><AssistantConversations active={active && open} projects={[project]} sessions={sessions.value || []} onOpenProject={onOpenProject} fixedProjectId={project.id} contextReference={reference} compact /></div></div>;
}
