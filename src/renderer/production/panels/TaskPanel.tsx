import type {ProductionAction} from '../../../shared/production-commands';
import {useProductionActions, useProductionData, useProductionNavigation} from '../shared';
import { useEffect, useRef, useState } from "react";
import { ListTodo, RefreshCw, Upload, X } from "lucide-react";
import type { ProductionBatch, ProductionTask } from "../../../shared/production-types";
import { Button, Field, Media, pending, stamp, statuses, useDialogFocus } from "../shared";
import { batchProgress, canQueryOriginalMedia, needsTaskResolution, retryableTask, taskIsProcessing, taskNeedsAttention } from "../task-state";
import { paginateItems, TASKS_PER_PAGE } from '../../../shared/task-center-state';
import { TaskPagination } from '../../app/TaskPagination';
import { MediaGenerationDetails } from '../MediaGenerationDetails';
import { imageSpecification,imageSupportsRemoteQuery } from '../../../shared/image-settings';
import {confirmWorkspaceAction} from '../../app/workspace-confirm';

export function BatchSummary({ batch, compact = false }: { batch: ProductionBatch; compact?: boolean }) {
  const {act, busy} = useProductionActions(), {tasks, project} = useProductionData();
  const progress = batchProgress(batch, tasks);
  const targetName = (id: string) => project.assets.find((asset) => asset.id === id)?.name || project.shots.find((shot) => shot.id === id)?.title || id;
  const status = { queued: "排队中", running: "处理中", paused: "已暂停", completed: "已结束", cancelled: "已停止" }[batch.status];
  const counts = [
    `成功 ${progress.completed} / ${progress.accepted}`,
    progress.queued && `等待 ${progress.queued}`,
    progress.processing && `处理中 ${progress.processing}`,
    progress.failed && `失败 ${progress.failed}`,
    progress.unknown && `待核对 ${progress.unknown}`,
    progress.cancelled && `已停止 ${progress.cancelled}`,
  ].filter(Boolean).join(" · ");
  return <section className={`production-batch-summary ${compact ? "compact" : ""}`} aria-label={`${batch.kind === "image" ? "素材" : "视频"}生成批次`}>
    <div className="production-queue-heading"><strong>{batch.kind === "image" ? "素材图片批次" : "镜头视频批次"}</strong><span className={`production-chip ${batch.status === "paused" ? "warning" : ""}`}>{status}</span></div>
    <p className="production-batch-counts" role="status">{counts}</p>
    <div className="button-row">
      {batch.status === "paused" ? <Button disabled={!!busy} onClick={() => void act("batches.resume", { id: batch.id })}>恢复批次</Button> : !["completed", "cancelled"].includes(batch.status) && <Button disabled={!!busy} onClick={() => void act("batches.pause", { id: batch.id })}>暂停批次</Button>}
      {!compact && progress.retryable > 0 && <Button disabled={!!busy} onClick={() => {
        if (window.confirm(`重试本批次 ${progress.retryable} 个已核实结束的失败或停止任务，将沿用各自原始输入并可能产生费用。是否继续？`)) void act("batches.retry", { id: batch.id });
      }}>重试失败项（{progress.retryable}）</Button>}
      {!["completed", "cancelled"].includes(batch.status) && <Button disabled={!!busy} onClick={() => {
        if (window.confirm("停止此批次的本地排队和跟踪。已提交的远端任务可能继续执行并计费；之后需要查询或人工核对。是否停止？")) void act("batches.cancel", { id: batch.id });
      }}>停止批次</Button>}
      {compact && <a href="#production-task-queue">查看队列</a>}
    </div>
    {!!batch.rejected?.length && <details open={!compact}><summary>{batch.rejected.length} 项未能进入队列</summary><ul>{batch.rejected.map((item) => <li key={item.targetId}><strong>{targetName(item.targetId)}</strong>：{item.reason}</li>)}</ul></details>}
    {!compact && <details className="production-task-log"><summary>批次信息</summary><p>{stamp(batch.createdAt)} · 并发 {batch.concurrency} · 已提交 {progress.submitted}</p></details>}
  </section>;
}

export function TaskPanel({showSummary=true}:{showSummary?:boolean}={}) {
  const {tasks, batches, project} = useProductionData(), {focus, assistantOpen} = useProductionNavigation();
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState<"active" | "attention" | "all">(() => tasks.some(taskNeedsAttention) ? 'attention' : tasks.some(taskIsProcessing) ? 'active' : 'all');
  const [page, setPage] = useState(1);
  const [batchPage, setBatchPage] = useState(1);
  const handledFocus = useRef<typeof focus>(undefined);
  const dialogRef = useDialogFocus<HTMLDivElement>(open, () => setOpen(false));
  const running = tasks.filter(taskIsProcessing).length;
  const attention = tasks.filter(taskNeedsAttention).length;
  const visible = tasks.filter((task) => filter === "all" || (filter === "active" ? taskIsProcessing(task) : taskNeedsAttention(task)))
    .sort((first, second) => second.createdAt.localeCompare(first.createdAt) || first.id.localeCompare(second.id));
  const pagination = paginateItems(visible, page);
  const batchPagination = paginateItems([...batches].sort((first, second) => second.createdAt.localeCompare(first.createdAt) || first.id.localeCompare(second.id)), batchPage);
  useEffect(() => {setPage(current => paginateItems(visible, current).page);}, [visible.length]);
  useEffect(() => {setBatchPage(current => paginateItems(batches, current).page);}, [batches.length]);
  useEffect(() => {setOpen(false); setPage(1); setBatchPage(1); handledFocus.current = undefined;}, [project.id]);
  useEffect(() => {if (assistantOpen) setOpen(false);}, [assistantOpen]);
  const focusId = focus?.taskId || (focus?.kind === 'task' ? focus.id : '');
  useEffect(() => {
    const openQueue = (event: Event) => {
      if (assistantOpen) return;
      const taskId = (event as CustomEvent<{taskId?: string}>).detail?.taskId;
      const all = [...tasks].sort((first, second) => second.createdAt.localeCompare(first.createdAt) || first.id.localeCompare(second.id));
      const index = all.findIndex(task => task.id === taskId);
      setFilter('all'); setPage(index < 0 ? 1 : Math.floor(index / TASKS_PER_PAGE) + 1); setOpen(true);
      if (taskId) requestAnimationFrame(() => document.getElementById(`production-queue-task-${taskId}`)?.scrollIntoView({block: 'nearest'}));
    };
    window.addEventListener('production:open-task-queue', openQueue);
    return () => window.removeEventListener('production:open-task-queue', openQueue);
  }, [tasks, assistantOpen]);
  useEffect(() => {
    if (!focusId || assistantOpen || handledFocus.current === focus) return;
    const all = [...tasks].sort((first, second) => second.createdAt.localeCompare(first.createdAt) || first.id.localeCompare(second.id));
    const index = all.findIndex(task => task.id === focusId);
    if (index < 0) return;
    handledFocus.current = focus;
    setFilter('all'); setPage(Math.floor(index / TASKS_PER_PAGE) + 1); setOpen(true);
    requestAnimationFrame(() => document.getElementById(`production-queue-task-${focusId}`)?.scrollIntoView({block: 'nearest'}));
  }, [focus, focusId, assistantOpen]);
  if (!tasks.length && !batches.length) return null;
  return <section className={showSummary?"production-card production-tasks":"production-tasks-overlay-only"} id="production-task-queue" aria-label="制作任务队列">
    {showSummary && <div className="production-card-heading"><div>{!open && <p className="production-queue-overview" role="status">{running} 项处理中{attention > 0 && ` · ${attention} 项需要处理`} · 共 {tasks.length} 项</p>}</div><Button onClick={() => setOpen(true)}><ListTodo size={16} />查看队列与日志</Button></div>}
    {open && <div className="production-queue-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setOpen(false); }}>
      <div className="production-queue-drawer" role="dialog" aria-modal="true" aria-labelledby="production-queue-title" tabIndex={-1} ref={dialogRef}>
        <header className="production-queue-heading"><div><h2 id="production-queue-title">任务队列</h2><p role="status">{running} 项处理中{attention > 0 && ` · ${attention} 项需要处理`} · 共 {tasks.length} 项</p></div><button type="button" className="icon-button" aria-label="关闭任务队列" onClick={() => setOpen(false)}><X size={19} /></button></header>
        {!!batches.length && <details className="production-task-log"><summary>批次记录 · {batches.length} 项</summary>{batchPagination.items.map((batch) => <BatchSummary key={batch.id} batch={batch} />)}<TaskPagination page={batchPagination.page} pageCount={batchPagination.pageCount} onChange={setBatchPage} label="批次分页" /></details>}
        <div className="production-queue-filters" role="group" aria-label="筛选任务">{([["all", "全部"], ["active", "处理中"], ["attention", "需要处理"]] as const).map(([value, label]) => <button key={value} type="button" aria-pressed={filter === value} onClick={() => {setFilter(value); setPage(1);}}>{label}</button>)}</div>
        {visible.length > 0 && <p className="production-note" role="status">{visible.length} 项 · 显示 {pagination.offset + 1}–{pagination.offset + pagination.items.length} 项</p>}
        {!visible.length && <p className="production-note">当前筛选下没有任务。</p>}
        {pagination.items.map((task) => <TaskRow key={task.id} task={task} />)}
        <TaskPagination page={pagination.page} pageCount={pagination.pageCount} onChange={next => {setPage(next); dialogRef.current?.scrollTo({top: 0});}} label="项目任务分页" />
      </div>
    </div>}
  </section>;
}

/** The current segment and task center share the same original-task recovery actions. */
export function TaskRecovery({task,act,busy,initialConfirmOpen=false}:{task:ProductionTask;act:(action:ProductionAction,payload:Record<string,unknown>)=>Promise<unknown>;busy:boolean;initialConfirmOpen?:boolean}) {
  const canQuery = task.kind === "video" || (task.kind === "image" && imageSupportsRemoteQuery(task.executionSettings?.image));
  const [confirmOpen, setConfirmOpen] = useState(initialConfirmOpen);
  const [resolution, setResolution] = useState<"completed" | "failed" | "not-submitted">(canQuery ? "completed" : "failed");
  const [remoteId, setRemoteId] = useState(task.remoteId || "");
  const [checked, setChecked] = useState(false);
  const unresolved=needsTaskResolution(task);
  const canConfirm = ["unknown", "cancelled"].includes(task.status) && unresolved;
  return <div className="task-recovery" aria-label="原任务处理">
      <div className="button-row">

        {canQuery&&canQueryOriginalMedia(task) && <Button disabled={!!busy} onClick={() => void act("tasks.query", { id: task.id })}><RefreshCw size={14} />查询原任务</Button>}
        {pending(task) && (task.queuePaused ? <Button disabled={!!busy} onClick={() => void act("tasks.resume", { id: task.id })}>恢复任务</Button> : <Button disabled={!!busy} onClick={() => void act("tasks.pause", { id: task.id })}>暂停{task.status === "queued" ? "排队" : "查询"}</Button>)}
        {(pending(task) || task.status === "unknown") && <Button disabled={!!busy} onClick={async () => {
          if (await confirmWorkspaceAction(task.status === "queued" ? "取消尚未提交的排队任务？" : "停止本地跟踪后，远端可能继续生成并计费。需要查询或人工核对原任务后才能重试。是否停止？")) void act("tasks.cancel", { id: task.id });
        }}>{task.status === "queued" ? "取消排队" : "停止跟踪"}</Button>}
        {retryableTask(task) && <Button disabled={!!busy} onClick={() => { if (window.confirm("保留原任务的创作要求与图片版本，按本项目当前 Skill 重新生成，可能产生新的生成费用。是否继续？")) void act("tasks.retry", { id: task.id }); }}><RefreshCw size={14} />按当前风格重试</Button>}
        {task.kind === "video" && task.targetType === "segment" && (task.status==='failed'||canConfirm) && <Button disabled={!!busy} onClick={async () => {
          const files=await window.studio.call('dialog.files',{kind:'videos'});
          if(!files[0])return;
          const verifiedId=canConfirm&&task.remoteId&&window.confirm(`确认这个文件来自原远端任务 ${task.remoteId}？取消后仍可导入，原任务保留待核对。`)?task.remoteId:undefined;
          await act('tasks.importVideo',{projectId:task.projectId,segmentId:task.targetId,taskId:task.id,path:files[0],...(verifiedId?{remoteId:verifiedId}:{})});
        }}><Upload size={14} />导入即梦已生成视频</Button>}
        {task.kind === "export" && ["failed", "cancelled"].includes(task.status) && <p className="production-note">请到剪辑阶段核对并重新导出。</p>}
        {canConfirm && <Button disabled={!!busy} onClick={() => { setConfirmOpen(!confirmOpen); setChecked(false); }}>人工核对结果</Button>}
      </div>
      {canConfirm && confirmOpen && <form className="production-task-confirm" onSubmit={async (event) => {
        event.preventDefault();
        const result = await act("tasks.confirm", { id: task.id, resolution, remoteId: resolution === "completed" ? remoteId.trim() : undefined });
        if (result) setConfirmOpen(false);
      }}>
        <p className="production-note-warning">先到生成服务核对原请求。误判为未提交或失败后重试可能重复计费；提供原任务 ID 只恢复查询，取得真实文件后才会标记完成。</p>
        <Field label="核对结果"><select value={resolution} onChange={(event) => { setResolution(event.target.value as typeof resolution); setChecked(false); }}>
          {canQuery && <option value="completed">已有原任务 ID，恢复查询或取回结果</option>}
          <option value="failed">已核对原服务任务确实失败</option>
          {!task.remoteId && <option value="not-submitted">已核对原请求未提交</option>}
        </select></Field>
        {resolution === "completed" && <Field label="原远端任务 ID"><input value={remoteId} onChange={(event) => setRemoteId(event.target.value)} required autoComplete="off" /></Field>}
        <label className="production-task-ack"><input type="checkbox" checked={checked} onChange={(event) => setChecked(event.target.checked)} />我已查看原服务的真实任务记录，并了解重复计费风险。</label>
        <button className="button primary" type="submit" disabled={!!busy || !checked || (resolution === "completed" && (!remoteId.trim() || !canQuery))}>保存核对结果</button>
      </form>}
  </div>;
}

export function TaskRow({ task, initialConfirmOpen = false }: { task: ProductionTask; initialConfirmOpen?: boolean }) {
  const {act, busy} = useProductionActions(), {project} = useProductionData();
  const unresolved = needsTaskResolution(task);
  const title = project.assets.find((asset) => asset.id === task.targetId)?.name || project.shots.find((shot) => shot.id === task.targetId)?.title || "项目成片";
  const kind = task.kind === "image" ? "素材图片" : task.kind === "video" ? "镜头视频" : "成片导出";
  const events = task.events || [];
  const execution = task.executionSettings;
  const specification = task.kind === "image"
    ? execution && imageSpecification(execution.image, execution.image.aspectRatio)
    : task.kind === "video" ? execution && `${execution.video.model} · ${execution.video.resolution} · ${execution.video.ratio}` : undefined;
  return <article className="production-task production-queue-task" id={`production-queue-task-${task.id}`}>
    <div className="production-queue-task-content">
      <div className="production-queue-heading"><strong>{title} · {kind}</strong><span className={`production-chip ${task.status === "failed" ? "failed" : unresolved ? "warning" : ""}`}>{unresolved ? '结果待核对' : task.queuePaused && pending(task) ? "已暂停" : statuses[task.status]}</span></div>
      <small className="muted">{stamp(task.createdAt)}</small>
      {task.kind === "image" && pending(task) && task.progress !== undefined && <progress value={task.progress} max={100} aria-label={`生成进度 ${task.progress}%`}>{task.progress}%</progress>}
      {task.error && <p className="production-task-error" role={task.status === "failed" || unresolved ? "alert" : "status"}>{task.error}</p>}
      {!task.error && unresolved && ["unknown","cancelled"].includes(task.status) && <p className="production-note-warning">请先查询或人工核对原请求，避免重复生成和计费。</p>}
      <TaskRecovery task={task} act={act} busy={!!busy} initialConfirmOpen={initialConfirmOpen}/>
      <details className="production-task-log"><summary>任务详情{events.length > 0 && ` · ${events.length} 条记录`}</summary>
        <dl className="production-task-metadata">
          <dt>任务</dt><dd>{task.id}</dd>
          {task.remoteId && <><dt>远端任务</dt><dd>{task.remoteId}</dd></>}
          {task.retryOfTaskId && <><dt>原任务</dt><dd>{task.retryOfTaskId}</dd></>}
          <dt>生成规格</dt><dd>{specification || (task.kind === "export" ? "本次时间线导出预设" : "旧任务未记录")}</dd>
          <dt>来源帧</dt><dd>{task.sourceFrameIds?.join("、") || "未关联"}</dd>
          <dt>提示词版本</dt><dd>{task.promptRevisionId || "未记录"}</dd>
          <dt>风格快照</dt><dd>{task.skillSnapshotPath || "未记录"}</dd>
          {task.inputRevisionIds.length > 0 && <><dt>输入版本</dt><dd>{task.inputRevisionIds.join("、")}</dd></>}
          {task.changeRequest && <><dt>修改要求</dt><dd>{task.changeRequest}</dd></>}
        </dl>
        <MediaGenerationDetails task={task}/>{task.kind==='export'&&<details className="production-task-input"><summary>生成提示词</summary><pre>{task.prompt}</pre></details>}
        {!!events.length ? <ol>{events.map((event) => <li key={event.id}><time>{stamp(event.createdAt)}</time><span>{event.message}</span></li>)}</ol> : <p className="production-note">旧任务没有历史事件，后续变更会继续记录。</p>}
        {task.filePath && task.kind === "export" && <Media projectId={project.id} path={task.filePath} video />}
      </details>
    </div>
  </article>;
}
