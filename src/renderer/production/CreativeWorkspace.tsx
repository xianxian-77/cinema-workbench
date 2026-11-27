import { useEffect, useMemo, useRef, useState } from 'react';
import { RailCatcher } from './RailCatcher';
import { ArrowRight, Check, CheckCheck, CircleAlert, Folder, Hourglass, Image, Inbox, Plus } from 'lucide-react';
import type { ProductionProjectSummary, WorkspaceTaskSummary, WorkspaceTaskCounts, WorkspaceTaskPage } from '../../shared/production-types';
import { taskNeedsAttention } from '../../shared/task-state';
import { ProjectCover } from './ProjectCover';
import { filterWorkspaceTasks, taskKindNames, tasksForWorkspace, workspaceStatusNames, type WorkspaceTaskFilter } from './workspace-model';
import { TaskUsageCalendar } from './TaskUsageCalendar';
import {call} from './shared';

type Props = {
  projects: ProductionProjectSummary[]; allProjects: ProductionProjectSummary[]; tasks: WorkspaceTaskSummary[]; query: string;
  taskCounts?: WorkspaceTaskCounts;
  onOpen: (project: ProductionProjectSummary,source?:HTMLElement) => void; onCreate: (source?:HTMLElement) => void; onTask: (task: WorkspaceTaskSummary) => void; onTasks: () => void; onTrash:()=>void; trashOpen:boolean;
  onClearSearch: () => void;
};

/** Code-native illustration: one consistent outlined window language from the approved references. */
function ProjectArtwork({ stage = 0 }: { stage?: number }) {
  return <svg className="desk-artwork" viewBox="0 0 132 112" fill="none" aria-hidden="true">
    <path d="M45 19h67a6 6 0 0 1 6 6v66H45z" fill="var(--desk-sun)" stroke="currentColor" strokeWidth="2"/>
    <path d="M45 30h73M98 25h5m5 0h4" stroke="currentColor" strokeWidth="2"/>
    <g className="desk-art-front"><rect x="17" y="36" width="82" height="65" rx="5" fill="var(--paper)" stroke="currentColor" strokeWidth="2"/>
    <path d="M18 48h80" stroke="currentColor" strokeWidth="2"/>
    <circle cx="25" cy="42" r="2" fill="var(--desk-coral)"/><circle cx="32" cy="42" r="2" fill="var(--desk-sun)"/><circle cx="39" cy="42" r="2" fill="var(--desk-teal)"/>
    {stage >= 3 ? <><rect x="31" y="58" width="54" height="33" rx="2" fill="var(--desk-pink)" stroke="currentColor" strokeWidth="2"/><path d="m52 65 13 10-13 9z" fill="var(--desk-sun)" stroke="currentColor" strokeWidth="2"/></>
      : stage === 1 ? <><rect x="31" y="58" width="54" height="33" rx="2" fill="var(--desk-pink)" stroke="currentColor" strokeWidth="2"/><path d="m32 87 16-16 12 10 9-8 15 14" stroke="currentColor" strokeWidth="2"/><circle cx="70" cy="66" r="4" fill="var(--desk-sun)" stroke="currentColor" strokeWidth="2"/></>
      : <><path d="M38 58h40v32H38z" fill="var(--desk-sun)" stroke="currentColor" strokeWidth="2"/><path d="M44 66h28M44 73h28M44 80h17" stroke="currentColor" strokeWidth="2"/></>}
    </g>
    <path className="desk-art-star" d="m13 16 3-10 4 10 10 4-10 4-4 10-3-10-9-4z" fill="var(--desk-sun)" stroke="currentColor" strokeWidth="2"/>
  </svg>;
}

function WindowDots() { return <span className="desk-window-dots" aria-hidden="true"><i/><i/><i/></span>; }

function ProjectWindow({ project, primary, compact, onOpen }: { project: ProductionProjectSummary; primary?: boolean; compact?: boolean; onOpen: Props['onOpen'] }) {
  if (compact && project.storyboardPaths?.length) return <button type="button" className="desk-project-window compact-window storyboard-window" onClick={e=>onOpen(project,e.detail?e.currentTarget:undefined)} aria-label={`继续创作：${project.title}`}>
    <div className="desk-window-bar"><WindowDots/><span className="desk-window-rule"/></div>
    <ProjectCover project={project} storyboard fallback={<ProjectArtwork stage={project.nextStage}/>}/>
    <div className="desk-thumbnail-caption"><h3>{project.title}</h3><ArrowRight size={16} aria-hidden="true"/></div>
  </button>;
  return <button type="button" className={`desk-project-window ${primary ? 'primary-window' : ''} ${compact ? 'compact-window' : ''}`} onClick={e=>onOpen(project,e.detail?e.currentTarget:undefined)} aria-label={`继续创作：${project.title}`}>
    <div className="desk-window-bar"><WindowDots/><span className="desk-window-rule"/></div>
    <div className="desk-project-window-body">
      <div className="desk-project-copy"><h3>{project.title}</h3>
        <span className="desk-asset-count" title={`${project.readyAssetCount} / ${project.assetCount} 个资产可用`} aria-label={`${project.readyAssetCount} / ${project.assetCount} 个资产可用`}><Check size={16}/><b>{project.readyAssetCount}<span> / {project.assetCount}</span></b><Image size={16}/></span>
      </div>
      <div className="desk-project-art">{!compact && project.coverPaths.length ? <ProjectCover project={project} fallback={<ProjectArtwork stage={project.nextStage}/>}/> : <ProjectArtwork stage={project.nextStage}/>}</div>
      {!compact && <span className="desk-project-arrow" aria-hidden="true"><ArrowRight size={21}/></span>}
      {primary && <span className="desk-project-arcs" aria-hidden="true"/>}
    </div>
  </button>;
}

function TaskStateIcon({ task }: { task: WorkspaceTaskSummary }) {
  return taskNeedsAttention(task) ? <CircleAlert size={17}/> : task.status === 'completed' ? <CheckCheck size={17}/> : task.status === 'cancelled' ? <Inbox size={17}/> : <Hourglass size={17}/>;
}

export function CreativeWorkspace({ projects, allProjects, tasks, taskCounts, query, onOpen, onCreate, onTask, onTasks, onClearSearch, onTrash, trashOpen }: Props) {
  const [filter, setFilter] = useState<WorkspaceTaskFilter>('attention');
  const [showAll, setShowAll] = useState(false);
  const ordered = [...projects].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const liveTasks = useMemo(()=>tasksForWorkspace(tasks, allProjects),[tasks,allProjects]);
  const counts = taskCounts || {
    attention: filterWorkspaceTasks(liveTasks, 'attention').length,
    processing: filterWorkspaceTasks(liveTasks, 'processing').length,
    completed: filterWorkspaceTasks(liveTasks, 'completed').length,
  };
  const [history,setHistory]=useState<{filter:WorkspaceTaskFilter;page:WorkspaceTaskPage}|null>(null);
  const [historyError,setHistoryError]=useState('');
  const [historyLoading,setHistoryLoading]=useState(false);
  const request=useRef(0);
  const historyRef=useRef(history);historyRef.current=history;
  const attempted=useRef({offset:0,count:4});
  const loadHistory=async(offset=0,count=offset?20:4)=>{
    const generation=++request.current;
    attempted.current={offset,count};
    setHistoryLoading(true);setHistoryError('');
    try{
      let page:WorkspaceTaskPage|undefined;
      const items:WorkspaceTaskSummary[]=[];
      do{
        page=await call('workbench.tasks',{filter,offset:offset+items.length,limit:Math.min(100,count-items.length)});
        if(generation!==request.current)return;
        items.push(...page.items);
      }while(page.hasMore&&page.items.length&&items.length<count);
      if(generation!==request.current)return;
      setHistory(previous=>({filter,page:{...page!,items:offset&&previous?.filter===filter?[...previous.page.items,...items]:items}}));
    }catch(error){if(generation===request.current)setHistoryError(error instanceof Error?error.message:String(error));}
    finally{if(generation===request.current)setHistoryLoading(false);}
  };
  useEffect(()=>{
    if(!taskCounts)return;
    const previous=historyRef.current;
    if(previous?.filter!==filter)setHistory(null);
    void loadHistory(0,previous?.filter===filter?Math.max(4,previous.page.items.length):4);
    return ()=>{request.current++;};
  },[filter,tasks,taskCounts]);
  const displayedTasks=taskCounts?(history?.filter===filter?history.page.items:[]):filterWorkspaceTasks(liveTasks,filter);
  const taskProject = (task: WorkspaceTaskSummary) => allProjects.find(project => project.id === task.projectId)?.title || '项目';
  const time = (date: string) => new Date(date).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
  const allVisible = showAll || !!query.trim();
  return <div className="creative-workspace"><RailCatcher onTrash={onTrash} expanded={trashOpen}/>
    <div className="desk-main">
      <section className="desk-module desk-continue-section" aria-labelledby="continue-heading">
        <div className="desk-section-heading"><h1 id="continue-heading">{query.trim() ? '搜索结果' : '继续创作'}</h1><span/>
          <div className="desk-summary-count" title={`${projects.length} 个项目`}><Folder size={21}/><b>{projects.length}</b></div>
        </div>
        {ordered.length ? <div className={`desk-continue ${ordered.length === 1 ? 'single-project' : ''}`}>
          <ProjectWindow project={ordered[0]} primary onOpen={onOpen}/>
          {ordered[1] && <ProjectWindow project={ordered[1]} onOpen={onOpen}/>}
          <button type="button" className="desk-create-project" aria-label="新建项目" title="新建项目" onClick={e=>onCreate(e.detail?e.currentTarget:undefined)}><Plus size={28}/></button>
        </div> : <div className="desk-first-project">
          <ProjectArtwork/>
          <div><h2>{query.trim() ? '没有找到匹配的项目' : '把第一个故事放上创作台'}</h2>
            <button type="button" className="button primary" onClick={e=>query.trim()?onClearSearch():onCreate(e.detail?e.currentTarget:undefined)}>{query.trim() ? '清除搜索' : '新建项目'}<ArrowRight size={17}/></button></div>
        </div>}
      </section>
      {ordered.length > 2 && <section aria-labelledby="recent-heading" className="desk-module desk-recent-section">
        <div className="desk-section-heading"><h2 id="recent-heading">最近项目</h2><span/>{ordered.length > 5 && !query.trim() && <button type="button" className="desk-text-button" aria-expanded={allVisible} onClick={() => setShowAll(!showAll)}>{allVisible ? '收起' : `全部 ${ordered.length}`}<ArrowRight size={15}/></button>}</div>
        <div className="desk-recent">{ordered.slice(2, allVisible ? undefined : 5).map(project => <ProjectWindow key={project.id} project={project} compact onOpen={onOpen}/>)}</div>
      </section>}
      <section className="desk-module desk-task-section" aria-labelledby="tasks-heading">
        <div className="desk-section-heading"><h2 id="tasks-heading">制作任务</h2><span/></div>
        <div className="desk-task-filters" role="group" aria-label="按任务状态筛选">{([['attention', '待处理'], ['processing', '制作中'], ['completed', '已完成']] as const).map(([value, label]) => <button type="button" key={value} onClick={() => setFilter(value)} aria-pressed={filter === value}>{label}<b>{counts[value]}</b></button>)}</div>
        <div className="desk-task-list" aria-busy={historyLoading}>{(taskCounts?displayedTasks:displayedTasks.slice(0, allVisible ? 20 : 4)).map(task => <button type="button" className={`desk-task-row task-${task.status}`} key={task.id} onClick={() => onTask(task)} title={`${taskProject(task)} · ${taskKindNames[task.kind]} · ${workspaceStatusNames[task.status]}`}>
          <span className="desk-task-node"><TaskStateIcon task={task}/></span><span className="desk-task-name">{taskProject(task)}<small>{taskKindNames[task.kind]}</small></span><time dateTime={task.updatedAt}>{time(task.updatedAt)}</time><ArrowRight size={18}/>
        </button>)}</div>
        {historyError&&<p role="alert">暂未取得任务：{historyError}<button type="button" className="desk-text-button" onClick={()=>void loadHistory(attempted.current.offset,attempted.current.count)}>重试</button></p>}
        {historyLoading&&!displayedTasks.length&&<p role="status">正在读取任务…</p>}
        {!displayedTasks.length&&!historyLoading&&!historyError && <div className="desk-task-empty"><Inbox size={25}/><p>{filter === 'attention' ? '暂时没有需要处理的任务' : filter === 'processing' ? '当前没有制作中的任务' : '还没有已完成的任务'}</p></div>}
        {taskCounts&&history?.filter===filter&&history.page.hasMore&&<button type="button" className="desk-text-button desk-all-tasks" disabled={historyLoading} onClick={()=>void loadHistory(history.page.items.length)}>{historyLoading?'正在读取…':`加载更多 · 共 ${history.page.total} 项`}<ArrowRight size={15}/></button>}
        {!taskCounts&&displayedTasks.length > (allVisible ? 20 : 4) && <button type="button" className="desk-text-button desk-all-tasks" onClick={onTasks}>查看全部 {displayedTasks.length} 项<ArrowRight size={15}/></button>}
      </section>
    </div>
    <aside className="desk-activity" aria-label="制作动态">
      <section className="desk-status-window" aria-label="制作任务概况">
        <div className="desk-status-bar"><Hourglass size={18}/><span/></div>
        <div className="desk-status-counts">
          <div className="status-processing" tabIndex={0} aria-label={`${counts.processing} 项制作中`} title="制作中"><Hourglass size={30}/><b>{String(counts.processing).padStart(2, '0')}</b></div>
          <div className="status-attention" tabIndex={0} aria-label={`${counts.attention} 项待处理`} title="待处理"><Inbox size={30}/><b>{String(counts.attention).padStart(2, '0')}</b></div>
        </div>
      </section>
      <TaskUsageCalendar tasks={liveTasks} projects={allProjects} onTask={onTask} remote={!!taskCounts}/>
      <div className="desk-corner-arcs" aria-hidden="true"/>
    </aside>
  </div>;
}
