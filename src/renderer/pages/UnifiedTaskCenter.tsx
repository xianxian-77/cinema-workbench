import {EditButton} from '../app/EditButton';
import {confirmWorkspaceAction} from '../app/workspace-confirm';
import {call, invokeProductionCommand} from '../app/production-client';
import {parseProductionPayload} from '../../shared/production-command-validation';
import type {ProductionAction} from '../../shared/production-commands';
import {resultLocation} from '../assistant/result-location';
import {MediaGenerationDetails} from '../production/MediaGenerationDetails';
import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { ArrowUpRight, CircleAlert, Check, Clock3, Copy, Film, Inbox, Layers, ListTodo, MessageSquare, RefreshCw } from "lucide-react";
import type { Bootstrap } from "../../shared/types";
import type { ProductionTask, WechatReply } from "../../shared/production-types";
import { assistantActionLabel } from "../../shared/assistant-progress";
import { AssistantConversations } from "../assistant/AssistantConversations";
import { Badge, Spinner, time, type RunAction } from "../app/shared";
import { assistantCache, taskProjectsCache, useCachedResource, type AssistantOverview } from "../app/task-cache";
import { safeTaskText, type CenterTask, type TaskFilter } from "../app/task-center-state";
import { canQueryOriginalMedia, needsTaskResolution, retryableTask } from "../production/task-state";
import { trainingRecovery } from "../app/source-diagnostics";
import type { ProductionFocus } from "../production/shared";
import type { TaskCenterProject } from '../../shared/task-center-state';
import { TaskPagination } from '../app/TaskPagination';
import { productionErrorMessage } from "../app/production-errors";
import { TaskPageCache, taskPageKey, type TaskPageQuery } from '../app/task-page-cache';

type CenterProps = {
  data: Bootstrap;
  busy: string;
  run: RunAction;
  initialAttention?: boolean;
  onOpenJob: (id: string) => void;
  onOpenProject: (id: string, stage?: number, focus?: ProductionFocus) => void;
};

type UnifiedTaskCenterProps = CenterProps & { active: boolean; sessionTasks?:React.ReactNode; fixedView?:'tasks'|'conversations' };

export function UnifiedTaskCenter(props: UnifiedTaskCenterProps) {
  if(props.fixedView==='tasks')return <section className="task-dispatch" data-fixed-view="tasks">
    <TaskCenterList {...props} />
  </section>;
  return <TaskCenterWithConversations {...props}/>;
}

function TaskCenterWithConversations(props: UnifiedTaskCenterProps) {
  const assistant = useCachedResource(assistantCache, props.active);
  const projects = useCachedResource(taskProjectsCache, props.active);
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [view, setView] = useState<'tasks' | 'conversations'>('tasks');
  const tabsId = useId();
  const error = assistant.error || projects.error;
  useEffect(() => {
    if (!props.active) return;
    return window.studio.onEvent(event => {if (event.type === 'production') taskProjectsCache.invalidate();});
  }, [props.active]);
  if(props.fixedView==='conversations')return <section className="task-dispatch" data-fixed-view="conversations">
    {error && <div className="error-block" role="alert">{safeTaskText(error)}</div>}
    <AssistantConversations focused active={props.active} projects={projects.value?.filter(project=>!project.archivedAt)||[]} sessions={assistant.value||[]} onOpenProject={props.onOpenProject}/>
  </section>;
  return <section className="task-dispatch">
    <header className="task-center-heading"><i aria-hidden="true"><ListTodo size={21}/></i><h1>任务中心</h1><button className="dispatch-refresh" type="button" aria-label="刷新任务" title="刷新任务" onClick={() => {
      setRefreshVersion(value => value + 1);
      void assistantCache.refresh().catch(() => undefined);
      void taskProjectsCache.refresh().catch(() => undefined);
    }}><RefreshCw size={16} /></button></header>
    <div className="dispatch-switch" role="tablist" aria-label="工作区视图" onKeyDown={event => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const next = event.key === 'Home' ? 'tasks' : event.key === 'End' ? 'conversations' : view === 'tasks' ? 'conversations' : 'tasks';
      setView(next);
      event.currentTarget.querySelector<HTMLButtonElement>(`[data-view="${next}"]`)?.focus();
    }}>
      <button type="button" role="tab" className="tab" id={`${tabsId}-tasks-tab`} aria-selected={view === 'tasks'} aria-controls={`${tabsId}-tasks`} tabIndex={view === 'tasks' ? 0 : -1} data-view="tasks" onClick={() => setView('tasks')}>制作任务<Film size={15} aria-hidden="true"/></button>
      <button type="button" role="tab" className="tab" id={`${tabsId}-conversations-tab`} aria-selected={view === 'conversations'} aria-controls={`${tabsId}-conversations`} tabIndex={view === 'conversations' ? 0 : -1} data-view="conversations" onClick={() => setView('conversations')}>对话助手<MessageSquare size={15} aria-hidden="true"/></button>
    </div>
    {error && <div className="error-block" role="alert"><CircleAlert size={17} />暂未取得最新任务：{safeTaskText(error)}</div>}
    <div role="tabpanel" id={`${tabsId}-tasks`} aria-labelledby={`${tabsId}-tasks-tab`} hidden={view !== 'tasks'}><TaskCenterList {...props} active={props.active && view === 'tasks'} refreshVersion={refreshVersion} /></div>
    <div role="tabpanel" id={`${tabsId}-conversations`} aria-labelledby={`${tabsId}-conversations-tab`} hidden={view !== 'conversations'}><AssistantConversations active={props.active && view === 'conversations'} projects={projects.value?.filter(project => !project.archivedAt) || []} sessions={assistant.value || []} onOpenProject={props.onOpenProject} /></div>
  </section>;
}

export function TaskCenterList({ busy, run, onOpenJob, onOpenProject, initialAttention, active = true, refreshVersion = 0, onProjects, resource, sessionTasks }: CenterProps & { active?: boolean; refreshVersion?: number; onProjects?: (projects: TaskCenterProject[]) => void; resource?: TaskPageCache; sessionTasks?: React.ReactNode }) {
  const [filter, setFilter] = useState<TaskFilter>(initialAttention ? "attention" : "active");
  const projectId = ""; // Task center shows every project; scope is handled by task status.
  const [page, setPage] = useState(1);
  const [showCleared, setShowCleared] = useState(false);
  const [historyBusy, setHistoryBusy] = useState(false);
  const [historyFeedback, setHistoryFeedback] = useState("");
  const [pages] = useState(() => resource || new TaskPageCache(query => call('tasks.list', query)));
  useSyncExternalStore(pages.subscribe, pages.getSnapshot, pages.getSnapshot);
  const [updateVersion, setUpdateVersion] = useState(0);
  const refreshedAt = useRef(refreshVersion);
  const invalidationTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const resultsElement = useRef<HTMLDivElement>(null);
  const resultsHeight = useRef(240);
  const query: TaskPageQuery = {filter, scopeProjectId: projectId, page, cleared: showCleared};
  const scope = taskPageKey(query);
  const entry = pages.get(query);
  const currentPage = entry?.value;
  const pageError = entry?.error ? productionErrorMessage(entry.error) : '';
  const pageLoading = !pageError && (!currentPage || entry?.loading || !pages.fresh(query));
  const scopeSummary = pages.summary(projectId);
  const pagination = currentPage || {items: [], page, pageCount: 1, offset: 0};
  const projects = currentPage?.projects || pages.projects();
  const clearableKeys = scopeSummary?.clearableKeys || [];
  const clearedKeys = scopeSummary?.clearedKeys || [];
  const counts = scopeSummary?.counts;
  const total = currentPage?.total ?? (showCleared ? scopeSummary?.clearedKeys.length : counts?.[filter]);
  const filters = [["active", "进行中"], ["attention", "需要处理"], ["done", "已结束"], ["all", "全部"]] as const;
  const filtersArt={active:Clock3,attention:CircleAlert,done:Check,all:Layers};
  const changeFilter = (value: TaskFilter) => { setFilter(value); setShowCleared(false); setPage(1); setHistoryFeedback(""); };
  useEffect(() => {
    if (!active) return;
    let disposed = false;
    const update = async () => {
      if (document.visibilityState === 'hidden') return;
      if (refreshedAt.current !== refreshVersion) {refreshedAt.current = refreshVersion; pages.invalidate();}
      try {
        const result = await pages.ensure(query);
        if (disposed || !result) return;
        onProjects?.(result.projects);
        if (result.page !== page) setPage(result.page);
      } catch {}
    };
    void update();
    const focus = () => void update();
    window.addEventListener('focus', focus);
    document.addEventListener('visibilitychange', focus);
    return () => {disposed = true; window.removeEventListener('focus', focus); document.removeEventListener('visibilitychange', focus);};
  }, [active, scope, refreshVersion, updateVersion, pages]);
  useEffect(() => {
    const unsubscribe = window.studio.onEvent(event => {if (['production', 'job', 'skills', 'library'].includes(event.type)) {
      clearTimeout(invalidationTimer.current);
      invalidationTimer.current = setTimeout(() => {pages.invalidate(); setUpdateVersion(value => value + 1);}, 180);
    }});
    return () => {clearTimeout(invalidationTimer.current); unsubscribe();};
  }, [pages]);
  useLayoutEffect(() => {
    const element = resultsElement.current;
    if (!element || pageLoading) return;
    const measure = () => {resultsHeight.current = Math.max(240, element.getBoundingClientRect().height);};
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [currentPage, pageLoading]);
  const act = (action: ProductionAction, payload: Record<string, unknown>, direct = false) => {
    const operation = async () => {
      const result = await invokeProductionCommand(action, parseProductionPayload(action, payload));
      clearTimeout(invalidationTimer.current);
      pages.invalidate();
      setUpdateVersion(value => value + 1);
      assistantCache.invalidate();
      return result;
    };
    return direct ? operation() : run("任务操作", operation);
  };
  const updateHistory = async (restore: boolean, keys: string[]) => {
    if (!keys.length || historyBusy || busy) return;
    if (!restore && !await confirmWorkspaceAction(`清理${projectId ? "当前项目范围内" : ""}的 ${keys.length} 项已完成记录？项目、生成文件和研究成果会保留，可在“已清理”中恢复。`)) return;
    setHistoryBusy(true);
    setHistoryFeedback("");
    try {
      const result = await call(restore ? 'taskHistory.restore' : 'taskHistory.archive', {keys});
      clearTimeout(invalidationTimer.current); pages.invalidate(true); setUpdateVersion(value => value + 1);
      setHistoryFeedback(result.changed.length ? `已${restore ? "恢复" : "清理"} ${result.changed.length} 项记录，制作产物已保留。` : "任务状态已变化，没有可操作的记录。请刷新查看。");
    } catch (error) { setHistoryFeedback(`操作未完成：${safeTaskText(productionErrorMessage(error))}`); }
    finally { setHistoryBusy(false); }
  };
  return <section className="task-center" aria-label="全部制作任务">
    <div className="task-center-toolbar">
      <div className="dispatch-selector-head" aria-hidden="true"><svg viewBox="0 0 72 32" fill="none" stroke="#382c31" strokeWidth="1.6" strokeLinejoin="round"><path d="m8 25 45 1 10-6-43-2z" fill="#a79d90" stroke="none"/><rect x="7" y="8" width="47" height="15" rx="3" fill="#fff1d7"/><path d="m54 8 7-4v15l-7 4z" fill="#b6a9ba"/><path d="m7 8 8-4h46l-7 4z" fill="#dfceec"/><circle cx="16" cy="15.5" r="3" fill="#f0b3c9"/><circle cx="27" cy="15.5" r="3" fill="#ffdb72"/><circle cx="38" cy="15.5" r="3" fill="#68c6b4"/></svg><span>任务状态</span></div>
      <div className="task-center-filters" role="group" aria-label="任务状态">{filters.map(([value,label])=>{const Icon=filtersArt[value];return <button type="button" key={value} data-filter={value} aria-pressed={!showCleared && filter===value} onClick={()=>changeFilter(value)}><Icon size={16} aria-hidden="true"/>{label}<span>{counts?.[value]??'—'}</span></button>;})}{(clearedKeys.length > 0 || showCleared) && <button type="button" aria-pressed={showCleared} onClick={() => {setShowCleared(true); setPage(1); setHistoryFeedback("");}}>已清理<span>{scopeSummary ? clearedKeys.length : '—'}</span></button>}</div>
      {sessionTasks}
    </div>
    <div className="dispatch-tray"><div className="task-center-summary"><div className="dispatch-tray-title"><i aria-hidden="true"/><strong>{showCleared?'已清理':filters.find(([v])=>v===filter)?.[1]}</strong></div><p className="task-center-count" role="status" aria-live="polite">{total === undefined ? '正在读取任务…' : total ? `${total} 项${showCleared ? "已清理记录" : "任务"}${currentPage && pagination.pageCount > 1 ? ` · 显示 ${pagination.offset + 1}–${pagination.offset + pagination.items.length} 项` : ""}` : pageLoading ? '正在读取任务…' : ""}{pageLoading && total !== undefined && total > 0 && <span className="task-center-loading"><RefreshCw size={12} aria-hidden="true" />更新中</span>}</p>{showCleared ? <button type="button" className="button" disabled={historyBusy || pageLoading || !!busy || !currentPage || !clearedKeys.length || !!pageError} onClick={() => void updateHistory(true, clearedKeys)}>恢复当前范围记录</button> : (filter==='done'||filter==='all')&&clearableKeys.length>0&&<button type="button" className="button" disabled={historyBusy || pageLoading || !!busy || !clearableKeys.length || (!currentPage || !!pageError)} onClick={() => void updateHistory(false, clearableKeys)}>{historyBusy ? "正在清理…" : `清理已完成${clearableKeys.length ? ` (${clearableKeys.length})` : ""}`}</button>}</div>
    {pageError && <p className="task-center-error" role="alert">{safeTaskText(pageError)}</p>}
    {historyFeedback && <p className="task-center-history-feedback" role="status">{historyFeedback}</p>}
    <div ref={resultsElement} className={`task-center-results${currentPage && pageLoading ? ' is-updating' : ''}`} aria-busy={pageLoading} style={pageLoading ? {minHeight: resultsHeight.current} : undefined}>
      {!currentPage && pageLoading ? <div className="task-center-placeholder" aria-hidden="true">{[0, 1, 2].map(index => <div key={index}><span /><span /><span /></div>)}</div> : <>
        {!total && !pageLoading && !pageError && <div className="dispatch-empty"><Inbox size={31} aria-hidden="true"/><p>{showCleared?'暂无已清理记录':filter==='attention'?'暂无需要处理的任务':filter==='active'?'没有进行中的任务':filter==='done'?'暂无已结束的任务':'暂无任务'}</p>{(filter!=='all'||showCleared)&&<button type="button" className="text-button" onClick={()=>{changeFilter('all');}}>查看全部任务</button>}</div>}
        <div className="task-center-list" key={scope}>{pagination.items.map(task => <div key={task.key}><CenterTaskRow task={task} projectOptions={projects.filter(project => task.projectIds.includes(project.id))} busy={!!busy || historyBusy || pageLoading} act={act} onOpenJob={onOpenJob} onOpenProject={onOpenProject} cleared={showCleared} />{showCleared && <button type="button" className="button task-center-restore" disabled={historyBusy || !!busy || pageLoading} onClick={() => void updateHistory(true, [task.key])}>恢复记录</button>}</div>)}</div>
        <TaskPagination page={pagination.page} pageCount={pagination.pageCount} onChange={setPage} disabled={pageLoading} />
      </>}
    </div>
    </div>
  </section>;
}

export function CenterTaskRow({ task, projectOptions, busy, act, onOpenJob, onOpenProject, cleared = false }: {
  task: CenterTask;
  projectOptions: TaskCenterProject[];
  busy: boolean;
  act: (action: ProductionAction, payload: Record<string, unknown>, direct?: boolean) => Promise<unknown>;
  onOpenJob: CenterProps["onOpenJob"];
  onOpenProject: CenterProps["onOpenProject"];
  cleared?: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [instruction, setInstruction] = useState('');
  const [quickQuery, setQuickQuery] = useState<'progress' | 'result' | null>(null);
  const [queryError, setQueryError] = useState('');
  const [quickResponse, setQuickResponse] = useState<{text: string; kind: 'progress' | 'result'; at: string; scopeProjectId?: string; projectId?: string; result: NonNullable<AssistantOverview['result']>} | null>(null);
  const querying = useRef(false);
  const [copyFeedback, setCopyFeedback] = useState<{text: string; scope: 'reply' | 'query'; status: 'copying' | 'copied' | 'failed'} | null>(null);
  const copying = useRef(false);
  const instructionId = useId();
  const editButton = useRef<HTMLButtonElement>(null);
  const taskDetails = useRef<HTMLDetailsElement>(null);
  const moreActions = useRef<HTMLDetailsElement>(null);
  const [openProjectId, setOpenProjectId] = useState(task.projectIds[0] || "");
  const [operationFeedback, setOperationFeedback] = useState<{state:'pending'|'done'|'error';message:string}>();
  const operating = useRef(false);
  const rowBusy = busy || operationFeedback?.state === 'pending' || quickQuery !== null;
  const runOperation = async (pending:string, completed:string|((result:unknown)=>string), operation:()=>Promise<unknown>) => {
    if (busy || operating.current || querying.current) return;
    operating.current = true;
    setOperationFeedback({state:'pending',message:pending});
    try {
      const result = await operation();
      setOperationFeedback(result === undefined
        ? {state:'error',message:'未取得操作结果，请在任务状态中核对。'}
        : {state:'done',message:typeof completed === 'function' ? completed(result) : completed});
    } catch (error) {
      setOperationFeedback({state:'error',message:safeTaskText(productionErrorMessage(error))});
    } finally {operating.current = false;}
  };
  const requestTask = (pending:string,completed:string|((result:unknown)=>string),action:ProductionAction,payload:Record<string,unknown>) =>
    runOperation(pending,completed,()=>act(action,payload,true));
  const logs = task.kind === "media" ? task.source.events?.map(event => ({ at: event.createdAt, text: event.message })) || [] : task.kind === "training" ? task.source.logs : [];
  const recovery = task.kind === "training" ? trainingRecovery(task.source) : undefined;
  const error = task.kind === "assistant" ? task.source.blockedReason : task.kind === "training" && (recovery?.next || task.source.sources.some(source => source.status === "failed")) ? undefined : task.source.error;
  const media = task.kind === "media" ? task.source : undefined;
  const session = task.kind === 'assistant' ? task.source : undefined;
  const previs=task.kind==='previs'?task.source:undefined;
  const canResumePrevis=previs&&['failed','cancelled','interrupted'].includes(previs.status);
  const canStopPrevis=previs&&['planning','rendering'].includes(previs.status);
  const lastReply = session?.lastReply ? safeTaskText(session.lastReply) : '';
  const activeAssistant = !!session && ['ready', 'running', 'waiting'].includes(session.status) && !session.approval;
  const reportedError = error ? safeTaskText(error).trim() : '';
  const errorText = reportedError && lastReply.trim().startsWith(reportedError) ? lastReply.trim() : reportedError;
  const staleActivity = !activeAssistant && session && assistantActionLabel(session.currentAction);
  const savedNext = safeTaskText(task.next).trim();
  const next = savedNext === reportedError && errorText ? errorText : staleActivity && savedNext === staleActivity
    ? ['complete', 'completed'].includes(session?.status || '') ? '查看项目产物' : '查看任务详情，调整要求或继续原目标'
    : savedNext;
  const summary = task.group === 'attention' ? errorText || next : '';
  const detailNext = next !== summary ? next : '';
  const detailError = errorText !== summary && errorText !== detailNext ? errorText : '';
  const showLastReply = lastReply && ![summary, detailNext, detailError, staleActivity].includes(lastReply.trim());
  const result = session?.result;
  const operations = session?.execution?.operations || [];
  const snapshot = quickResponse?.scopeProjectId === session?.projectId ? quickResponse : null;
  const currentCopyFeedback = copyFeedback?.scope === 'reply' && copyFeedback.text === lastReply ? copyFeedback.status : null;
  const queryCopyFeedback = copyFeedback?.scope === 'query' && copyFeedback.text === snapshot?.text ? copyFeedback.status : null;
  const quickRead = async (kind: 'progress' | 'result') => {
    if (!session || rowBusy || querying.current) return;
    querying.current = true;
    setQuickQuery(kind);
    setQueryError('');
    try {
      const response = await act('assistant.message', {sessionId: session.id, projectId: session.projectId, text: kind === 'progress' ? '快速查看进度' : '快速查看结果'}, true);
      if (response && typeof response === 'object' && 'text' in response && typeof response.text === 'string') {
        const reply = response as WechatReply;
        setQuickResponse({text: safeTaskText(reply.text), kind, at: new Date().toISOString(), scopeProjectId: session.projectId, projectId: reply.projectId || session.projectId, result: {assetId: reply.assetId, revisionId: reply.revisionId, filesCount: reply.files?.length || 0, fileLabels: reply.fileLabels}});
      }
    } catch (error) {setQueryError(error instanceof Error ? error.message : String(error));}
    finally {querying.current = false; setQuickQuery(null);}
  };
  const copyReply = async (text: string, scope: 'reply' | 'query') => {
    if (!text || copying.current) return;
    copying.current = true;
    setCopyFeedback({text, scope, status: 'copying'});
    try {
      await navigator.clipboard.writeText(text);
      setCopyFeedback({text, scope, status: 'copied'});
    } catch {setCopyFeedback({text, scope, status: 'failed'});}
    finally {copying.current = false;}
  };
  const canPauseMedia = media && ["queued", "running", "pending"].includes(media.status);
  const pauseMedia = (target:ProductionTask) => target.queuePaused
    ? requestTask('正在继续任务…',result=>(result as ProductionTask).queuePaused?'任务仍处于暂停状态。':'已继续任务。','tasks.resume',{id:target.id})
    : requestTask('正在暂停任务…',result=>(result as ProductionTask).queuePaused?'已暂停任务。':'任务状态已变化。','tasks.pause',{id:target.id});
  const canResumeAssistant = session && ["paused", "interrupted", "blocked", "idle"].includes(session.status) && !!session.goal && !session.approval;
  const canResumeTraining = task.kind === "training" && ["stopped", "failed"].includes(task.source.status);
  const hasMoreActions = !cleared && (canResumePrevis || canStopPrevis || session || task.kind === "training" && (canResumeTraining || ["running", "queued"].includes(task.source.status) || task.projectIds.length > 0) || media && (canPauseMedia || media.status === "unknown" || canQueryOriginalMedia(media) || retryableTask(media)) || projectOptions.length > 1);
  const openProject = () => {
    const id = openProjectId || task.projectIds[0];
    const stage = task.kind === "assistant" ? task.source.handoff?.stage : undefined;
    const focus = previs ? {kind:"frame-prompt",id:previs.segmentId,taskId:previs.id} as ProductionFocus : task.kind === "frame" ? {kind:"frame-prompt",id:"",programId:task.source.programId} as ProductionFocus : media && media.kind !== "export"
      ? { kind: media.kind === "image" ? "asset" : "shot", id: media.targetId, taskId: media.id } as ProductionFocus
      : undefined;
    if (id) onOpenProject(id, task.kind === "frame" || previs ? 3 : media ? media.kind === "image" ? 1 : media.kind === "video" ? 3 : 4 : stage, focus);
  };
  const running=task.group==='active' && (media?.status==='running'||session?.status==='running'||task.kind==='training'&&task.source.status==='running'||task.kind==='frame'&&task.source.status==='running'||previs?.status==='rendering');
  const glyph=task.kind==='assistant'?'M6 2h8v2h4v3h2v10H0V7h2V4h4zm-2 6v6h12V8zm2 2h2v2H6zm6 0h2v2h-2z'
    :task.kind==='training'?'M5 1h10v2h-2v5l6 9v2H1v-2l6-9V3H5zm4 2v6l-3 5h8l-3-5V3z'
    :task.kind==='library'?'M1 3h7l2 3h9v12H1zm2 5v8h14V8z'
    :media?.kind==='image'?'M1 2h18v16H1zm2 2v12h14V4zm9 2h3v3h-3zM4 14l4-5 3 4 2-2 3 3z'
    :media?.kind==='video'||media?.kind==='export'?'M1 4h12v3l6-3v12l-6-3v3H1zm2 2v8h8V6z'
    :'M3 1h10l4 4v14H3zm2 2v14h10V7h-4V3zm2 6h6v2H7zm0 4h6v2H7z';
  return <article className={`task-center-row ${task.group}`} data-running={running||undefined}>
    <div className="dispatch-signal" aria-hidden="true"><svg viewBox="0 0 20 20" fill="currentColor" shapeRendering="crispEdges"><path fillRule="evenodd" d={glyph}/></svg>{running&&<i/>}</div>
    <div className="task-center-row-title"><div><span className="task-center-kind">{task.kind === "assistant" ? "自动制作" : task.kind === "training" ? "风格研究" : previs ? "制作方案 · 白模" : task.kind === "frame" ? "制作方案" : media?.kind === "export" ? "成片导出" : "生成任务"} · {safeTaskText(task.projectName)}</span><h2>{safeTaskText(task.title)}</h2></div><Badge tone={recovery?.waiting ? "amber" : task.group === "attention" ? task.status.includes("失败") ? "red" : "amber" : task.group === "active" ? "green" : "neutral"}>{task.status}</Badge></div>
    {summary && <p className={errorText ? "task-center-error" : "task-center-next"}>{summary}</p>}
    {previs&&task.group==='active'&&<p className="task-center-next" role="status">{safeTaskText(previs.phase)}</p>}
    {media?.progress !== undefined && task.group === "active" && <progress value={media.progress} max={100} aria-label={`生成进度 ${media.progress}%`} />}
    <div className="task-center-row-footer"><time dateTime={task.updatedAt}>{time(task.updatedAt)}</time><div className="button-row">

      {task.kind==='library'&&task.group==='attention'&&!cleared&&<button type="button" className="button" disabled={rowBusy} onClick={()=>{
        const taskId=task.key.slice('library:'.length);
        if(task.source.origin==='import')void requestTask('正在重试上传…','已提交上传请求。','storage.assetImportRetry',{id:task.source.id,taskId});
        else void requestTask('正在重试上传…','已提交上传请求。','storage.assetUpload',{projectId:task.source.episodeId,assetId:task.source.assetId,revisionId:task.source.revisionId,taskId});
      }}>重试上传</button>}
      {canResumeAssistant && !cleared ? <button type="button" className="button" disabled={rowBusy} onClick={() => void requestTask("正在继续制作…","已请求继续制作。","assistant.resume",{sessionId:session.id,projectId:session.projectId})}>继续自动制作</button> : canResumeTraining && task.kind === "training" && !cleared ? <button type="button" className="button" disabled={rowBusy} onClick={() => void runOperation("正在继续研究…","已请求继续研究。",() => window.studio.call("jobs.resume", { id: task.source.id, ...(task.source.retry && task.source.retry.attempts >= 5 ? { restartRetry: true } : {}) }))}>{task.source.retry && task.source.retry.attempts >= 5 ? "检查服务后继续" : "继续研究"}</button> : task.kind === "training" ? <button type="button" className="button" onClick={() => onOpenJob(task.source.id)}>查看研究<ArrowUpRight size={14} /></button> : task.projectIds.length > 0 ? <button type="button" className="button" onClick={openProject}>{media && needsTaskResolution(media) ? "到项目核对" : session?.approval ? "审核项目" : previs ? "查看白模" : "查看项目"}<ArrowUpRight size={14} /></button> : null}
      {hasMoreActions && <details ref={moreActions} className="task-center-more"><summary>更多操作</summary><div className="button-row" onClick={event => {if ((event.target as HTMLElement).closest('button') && moreActions.current) moreActions.current.open = false;}}>
      {previs&&canResumePrevis&&<button type="button" className="button" disabled={rowBusy} onClick={()=>void requestTask("正在继续白模任务…","已请求继续白模任务。","frame.previs.resume",{projectId:previs.projectId,id:previs.id})}>继续白模任务</button>}
      {previs&&canStopPrevis&&<button type="button" className="button" disabled={rowBusy} onClick={()=>void requestTask("正在停止白模制作…","已提交停止请求。","frame.previs.cancel",{projectId:previs.projectId,id:previs.id})}>停止白模制作</button>}
      {session && <><button type="button" className="button" disabled={rowBusy} onClick={() => void quickRead('progress')}>{quickQuery === 'progress' ? '正在查看进度…' : '查看进度'}</button><button type="button" className="button" disabled={rowBusy} onClick={() => void quickRead('result')}>{quickQuery === 'result' ? '正在查看结果…' : '查看结果'}</button></>}
      {task.kind === 'assistant' && <EditButton label="调整要求" ref={editButton} className="button" disabled={rowBusy} aria-expanded={editing} aria-controls={instructionId} onClick={() => setEditing(value => !value)}/>}
      {task.kind === "assistant" && ["ready", "running", "waiting"].includes(task.source.status) && <button className="button" disabled={rowBusy} onClick={() => void requestTask("正在暂停自动制作…","已提交暂停请求。","assistant.stop",{sessionId:task.source.id,projectId:task.source.projectId})}>暂停自动制作</button>}
      {task.kind === "training" && ["running", "queued"].includes(task.source.status) && <button className="button" disabled={rowBusy} onClick={() => void runOperation("正在暂停研究…","已提交暂停请求。",() => window.studio.call("jobs.stop",{id:task.source.id}))}>暂停研究</button>}
      {media && canPauseMedia && <button className="button" disabled={rowBusy} onClick={() => void pauseMedia(media)}>{media.queuePaused ? "继续任务" : media.status === "queued" ? "暂停排队" : "暂停查询"}</button>}
      {media && canQueryOriginalMedia(media) && <button className="button" disabled={rowBusy} onClick={() => void requestTask("正在查询原任务…","查询已结束。","tasks.query",{id:media.id})}>查询原任务</button>}
      {media && (canPauseMedia || media.status === "unknown") && <button className="button" disabled={rowBusy} onClick={async () => {
        if (await confirmWorkspaceAction(media.status === "queued" ? "取消尚未提交的排队任务？" : "停止本地跟踪，已提交的远端任务可能继续执行并计费。是否停止？")) void requestTask("正在更新任务…","任务状态已更新。","tasks.cancel",{id:media.id});
      }}>{media.status === "queued" ? "取消排队" : "停止跟踪"}</button>}
      {media && retryableTask(media) && <button className="button" disabled={rowBusy} onClick={() => void requestTask("正在创建重试任务…","已创建重试任务。","tasks.retry",{id:media.id})}>按当前风格重试</button>}
      {projectOptions.length > 1 && <label className="task-center-project-choice"><span>打开关联项目</span><select aria-label="选择关联项目" value={openProjectId} onChange={event => setOpenProjectId(event.target.value)}>{projectOptions.map(project => <option key={project.id} value={project.id}>{project.title}{project.archivedAt ? "（回收站）" : ""}</option>)}</select></label>}
      {task.kind === "training" && (canResumeTraining ? <button type="button" className="button" onClick={() => onOpenJob(task.source.id)}>查看研究<ArrowUpRight size={14} /></button> : null)}
      {(task.kind === "training" || canResumeAssistant) && task.projectIds.length > 0 && <button type="button" className="button" onClick={openProject}>查看项目<ArrowUpRight size={14} /></button>}
      </div></details>}
    </div></div>
    {operationFeedback&&<p className="task-center-operation" data-state={operationFeedback.state} role={operationFeedback.state==='error'?'alert':'status'}>
      {operationFeedback.state==='pending'?<Spinner label={operationFeedback.message}/>:operationFeedback.message}
    </p>}
    {quickQuery && <p className="task-center-read-status" role="status" aria-live="polite">正在读取{session?.projectId ? '本项目' : '当前会话'}{quickQuery === 'progress' ? '进度' : '结果'}，制作任务继续进行。</p>}
    {queryError && <p className="task-center-error" role="alert">暂未取得本次查询：{safeTaskText(queryError)}</p>}
    {snapshot && <section className="task-center-quick-response" aria-label="本次查询"><div className="task-center-reply-heading"><h3>本次查询 · {snapshot.kind === 'progress' ? '进度' : '结果'}</h3><button type="button" className="button" disabled={copyFeedback?.status === 'copying'} onClick={() => void copyReply(snapshot.text, 'query')}><Copy size={14} />{queryCopyFeedback === 'copying' ? '正在复制…' : '复制本次查询'}</button></div><time dateTime={snapshot.at}>查询快照 · {time(snapshot.at)}</time><p className="task-center-reply-text" tabIndex={0} aria-label="本次查询正文">{snapshot.text}</p><span className="task-center-copy-status" role="status" aria-live="polite">{queryCopyFeedback === 'copied' ? '已复制本次查询' : queryCopyFeedback === 'failed' ? '复制失败，请重试或选择正文复制。' : ''}</span><AssistantResultSummary result={snapshot.result} projectId={snapshot.projectId} projects={projectOptions} onOpenProject={onOpenProject} query /></section>}
    {editing && task.kind === 'assistant' && <form id={instructionId} className="task-center-instruction" onSubmit={event => {
      event.preventDefault();
      if (!instruction.trim() || rowBusy) return;
      void act('assistant.message', {sessionId: task.source.id, projectId: task.source.projectId, text: instruction.trim()}).then(result => {
        if (result && typeof result === 'object' && 'text' in result) {setInstruction(''); setEditing(false); editButton.current?.focus();}
      });
    }} onKeyDown={event => {if (event.key === 'Escape') {event.preventDefault(); setEditing(false); editButton.current?.focus();}}}>
      <label htmlFor={`${instructionId}-text`}>告诉制作助手接下来怎么调整</label>
      <textarea id={`${instructionId}-text`} autoFocus rows={3} maxLength={100000} value={instruction} onChange={event => setInstruction(event.target.value)} placeholder="例如：先做角色表情，保留已有身份和服装" />
      <div className="button-row"><button type="submit" className="button primary" disabled={rowBusy || !instruction.trim()}>提交修改</button><button type="button" className="button" onClick={() => {setEditing(false); editButton.current?.focus();}}>收起</button></div>
    </form>}
    <details ref={taskDetails} className="task-center-details"><summary>任务详情</summary><div className="task-center-detail-content">
    {task.context && <p className="task-center-context">{safeTaskText(task.context)}</p>}
    {detailNext && <p className="task-center-next">{detailNext}</p>}
    {session && <p className="task-center-scope">{session.projectId ? `处理范围：当前项目「${safeTaskText(task.projectName)}」及其关联资料和产物` : '处理范围：当前会话，尚未关联项目'}</p>}
    {recovery?.next && recovery.error && <details className="task-center-logs"><summary>本次连接错误</summary><pre>{safeTaskText(recovery.error)}</pre></details>}
    {detailError && <p className="task-center-error">{detailError}</p>}
    {media&&media.kind!=='export'&&<MediaGenerationDetails task={media}/>}
    {(logs.length > 0 || task.kind === "assistant" && (showLastReply || task.source.execution?.steps.length || result)) && <details className="task-center-logs"><summary>{task.kind === "assistant" ? "最近进展" : `查看记录 · ${logs.length} 条`}</summary>{task.kind === "assistant" ? <>
      {task.source.execution?.steps.length ? <><p>{task.source.execution.needsReplan ? activeAssistant ? '新要求已保存，正在调整计划' : '新要求已保存，待调整计划' : activeAssistant ? '执行计划' : '已保存的执行计划'}</p><ol tabIndex={0} aria-label="执行计划">{task.source.execution.steps.map((step, index) => <li key={index}><span>{step.status === 'completed' ? '已执行' : step.status === 'in_progress' ? activeAssistant ? '进行中' : task.group === 'done' ? '未完成' : '待继续' : '待执行'}</span><span>{safeTaskText(step.title)}</span></li>)}</ol></> : null}
      {showLastReply && <div className="task-center-reply"><div className="task-center-reply-heading"><h3>最近回复</h3><button type="button" className="button" disabled={copyFeedback?.status === 'copying'} onClick={() => void copyReply(lastReply, 'reply')}><Copy size={14} />{currentCopyFeedback === 'copying' ? '正在复制…' : '复制回复'}</button></div><p className="task-center-reply-text" tabIndex={0} aria-label="最近回复正文">{lastReply}</p><span className="task-center-copy-status" role="status" aria-live="polite">{currentCopyFeedback === 'copied' ? '已复制回复' : currentCopyFeedback === 'failed' ? '复制失败，请重试或选择正文复制。' : ''}</span></div>}
      {result && <AssistantResultSummary result={result} projectId={session?.projectId} projects={projectOptions} onOpenProject={onOpenProject} />}
    </> : <ol tabIndex={0} aria-label="任务记录">{logs.map((log, index) => <li key={index}><time dateTime={log.at}>{time(log.at)}</time><span>{safeTaskText(log.text)}</span></li>)}</ol>}</details>}
    {operations.length > 0 && <details className="task-center-logs task-center-operations"><summary>实际操作记录 · {operations.length} 项</summary><ol tabIndex={0} aria-label="实际操作记录">{operations.map((operation, index) => <li key={index}><time dateTime={operation.at}>{time(operation.at)}</time><span>{assistantActionLabel(operation.action)?.replace(/^正在/, '') || '执行制作步骤'}</span></li>)}</ol></details>}
    </div></details>
  </article>;
}

function AssistantResultSummary({result, projectId, projects, onOpenProject, query = false}: {
  result: NonNullable<AssistantOverview['result']>;
  projectId?: string;
  projects: TaskCenterProject[];
  onOpenProject: CenterProps['onOpenProject'];
  query?: boolean;
}) {
  const assetId = result.assetId;
  const asset = projects.find(project => project.id === projectId)?.assets.find(item => item.id === assetId);
  const revision = asset?.revisions.find(item => item.id === result.revisionId);
  return <div className="task-center-result"><p>{result.filesCount > 0 ? `附带 ${result.filesCount} 个结果文件` : query ? '本次查询没有附带文件' : '本次回复没有附带文件'}{revision ? ` · ${safeTaskText(asset!.name)} · 版本 v${revision.number}` : result.revisionId ? ' · 已关联资产版本' : ''}</p>{result.fileLabels?.length ? <ul aria-label="结果文件">{result.fileLabels.map((label, index) => <li key={index}>{safeTaskText(label)}</li>)}</ul> : null}{(assetId || result.target) && projectId && <button type="button" className="button" onClick={() => {const target=resultLocation(result);onOpenProject(projectId,target.stage,target.focus);}}>{result.target?'查看此版本':'查看关联资产'}<ArrowUpRight size={14} /></button>}</div>;
}
