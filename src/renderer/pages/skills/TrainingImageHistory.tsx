import {ResourceCache, useCachedResource} from '../../app/task-cache';
import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import type {TrainingImageTask} from '../../../shared/training-image-types';
import {Empty, SectionHeading, type RunAction} from '../../app/shared';

const labels: Record<TrainingImageTask['status'], string> = {preparing: '正在准备', paused: '已暂停，尚未提交', submitting: '正在提交', pending: '生成中', unknown: '提交结果待核对', failed: '已失败', completed: '已完成', cancelled: '已取消'};
import {call} from '../../app/production-client';

export function TrainingImageHistory({skillId, projectId, active, selectedTaskId, refreshKey, run, busy, openPath, onScopeBlocked}: {
  skillId: string; projectId?: string; active: boolean; selectedTaskId: string; refreshKey: number;
  onScopeBlocked?: (value: boolean) => void;
  run: RunAction; busy: string; openPath: (path: string) => void;
}) {
  const [selected, setSelected] = useState('');
  const cache = useMemo(() => new ResourceCache(() => call('training.images.list', {skillId})), [skillId]);
  const snapshot = useCachedResource(cache, active);
  const tasks = (snapshot.value || []).filter(task => task.source.skillId === skillId);
  const [localError, setError] = useState(''), [preview, setPreview] = useState(''), [cancelling, setCancelling] = useState(false);
  const [note, setNote] = useState(''), [remoteId, setRemoteId] = useState(''), [page, setPage] = useState(0);
  const error = localError || snapshot.error;
  const live = useRef(true), selectedRef = useRef(selected); selectedRef.current = selected;
  useEffect(() => {live.current = true; return () => {live.current = false;};}, []);
  const refresh = useCallback(() => cache.refresh().catch(() => undefined), [cache]);
  useEffect(() => {
    if (!active) return;
    const update = () => {if (document.visibilityState !== 'hidden') void refresh();};
    update(); const timer = setInterval(update, 5000);
    const unsubscribe = window.studio.onEvent(event => {if (event.type === 'production') cache.invalidate();});
    document.addEventListener('visibilitychange', update);
    return () => {clearInterval(timer); unsubscribe(); document.removeEventListener('visibilitychange', update);};
  }, [active, refresh, refreshKey, cache]);
  useEffect(() => {if (selectedTaskId) setSelected(selectedTaskId);}, [selectedTaskId]);
  const task = tasks.find(item => item.id === selected), totalPages = Math.max(1, Math.ceil(tasks.length / 12));
  useEffect(() => {setPage(value => Math.min(value, totalPages - 1));}, [totalPages]);
  useEffect(() => {
    setNote(''); setRemoteId(''); setPreview('');
    if (!task?.filePath || task.status !== 'completed') return;
    let current = true;
    void call('training.images.asset', {taskId: task.id}).then(url => {if (current) setPreview(url);}).catch(reason => {if (current) setError(String(reason));});
    return () => {current = false;};
  }, [task?.id, task?.filePath, task?.status]);
  const act = async (action: 'query' | 'pause' | 'resume' | 'retry' | 'reconcile', payload: {remoteId?: string; resolution?: 'not-submitted' | 'failed' | 'completed'; note?: string; filePath?: string} = {}) => {
    if (!task) return;
    const originalId = task.id;
    const result = await run('处理验证图片任务', () => action === 'reconcile' ? call('training.images.reconcile', {taskId: task.id, resolution: payload.resolution!, note: payload.note!, filePath: payload.filePath}) : call(`training.images.${action}`, {taskId: task.id, ...payload}));
    if (result && live.current) {await refresh(); if (selectedRef.current === originalId) setSelected(result.id);}
  };
  const cancelLocal = async () => {
    if (!task || cancelling) return;
    setCancelling(true);
    try {await call('training.images.cancel', {taskId: task.id}); if (live.current) await refresh();}
    catch (reason) {if (live.current) setError(reason instanceof Error ? reason.message : String(reason));}
    finally {if (live.current) setCancelling(false);}
  };
  const unresolved = tasks.find(item => item.source.projectId === projectId && ['submitting', 'pending', 'unknown'].includes(item.status));
  useEffect(() => {onScopeBlocked?.(!!unresolved); return () => onScopeBlocked?.(false);}, [!!unresolved, onScopeBlocked]);
  const submitted = task && (!!task.budgetReservation || !!task.remoteId || ['submitting', 'pending', 'unknown', 'completed'].includes(task.status));
  return <section aria-label="已保存的验证图片任务">
    <SectionHeading title="已保存的验证图片任务"/>
    <p className="fine-print">任务与实际提示词会保留。生成完成不代表已人工验证或已采用。</p>
    {error && <p role="alert">{error}</p>}
    {unresolved && <p role="status">当前关联范围有{labels[unresolved.status]}的任务。<button type="button" className="text-button" onClick={() => setSelected(unresolved.id)}>查看原任务</button></p>}
    <div className="button-row"><button type="button" className="button small" onClick={() => void refresh()}>刷新任务</button>{totalPages > 1 && <><button type="button" className="button small" disabled={!page} onClick={() => setPage(value => value - 1)}>上一页</button><span>{page + 1}/{totalPages}</span><button type="button" className="button small" disabled={page + 1 >= totalPages} onClick={() => setPage(value => value + 1)}>下一页</button></>}</div>
    <div className="trial-task-list">{tasks.slice(page * 12, page * 12 + 12).map(item => <button type="button" key={item.id} className={`button small ${selected === item.id ? 'primary' : ''}`} aria-pressed={selected === item.id} onClick={() => setSelected(item.id)}>{labels[item.status]} · {item.source.skillName || 'Skill 名称未记录'} {item.source.skillVersion ? `v${item.source.skillVersion}` : ''} · {item.source.episodeTitle || item.source.projectTitle || '独立验证'} · {item.createdAt}</button>)}</div>
    {!tasks.length && <Empty title="尚无已保存的验证图片任务" detail="明确点击验证后创建任务，可在这里查询结果。"/>}
    {task && <article aria-label="所选验证图片任务">
      <h3>{labels[task.status]}{task.queuePaused && task.status !== 'paused' ? ' · 已暂停查询' : ''}</h3>
      <p data-trial-source>{task.source.skillName || 'Skill 名称未记录'}{task.source.skillVersion ? ` · v${task.source.skillVersion}` : ''} · {task.source.projectTitle || (task.source.projectId ? '项目名称未记录' : '不关联项目')} {task.source.episodeTitle}</p>
      <p className="fine-print">任务 {task.id} · {task.referencePaths.length} 张实际参考图{task.budgetReservation ? ` · 已计入第 ${task.budgetReservation.submission} 次提交` : ' · 尚无外部提交记录'}</p>
      {task.source.skillHash && <details><summary>本次完整规则校验值</summary><code>{task.source.skillHash}</code></details>}
      {task.error && <p role="status">{task.error}</p>}
      {task.remoteId && <p>远端任务：{task.remoteId}</p>}
      {preview && <img src={preview} alt="所选验证任务生成图" style={{maxWidth: '100%'}}/>}
      <details><summary>{task.resolution === 'not-submitted' ? '保留的提示词（已确认未提交）' : submitted ? task.status === 'unknown' || task.status === 'submitting' ? '本次请求提示词（提交结果待确认）' : '实际提交提示词' : '已整理的提示词（尚未提交）'}</summary><pre>{task.actualPrompt}</pre></details>
      <div className="button-row">
        {(task.status === 'pending' || task.status === 'unknown') && <button type="button" className="button" disabled={!!busy} onClick={() => void act('query', remoteId.trim() ? {remoteId: remoteId.trim()} : {})}>查询原任务</button>}
        {((task.status === 'preparing' || task.status === 'pending') && !task.queuePaused) && <button type="button" className="button" disabled={!!busy} onClick={() => void act('pause')}>暂停</button>}
        {['preparing', 'paused'].includes(task.status) && !task.budgetReservation && !task.remoteId && <button type="button" className="button" disabled={cancelling} onClick={() => void cancelLocal()}>取消未提交任务</button>}
        {(task.status === 'paused' || task.queuePaused) && <button type="button" className="button" disabled={!!busy} onClick={() => void act('resume')}>继续原任务</button>}
        {['failed', 'cancelled'].includes(task.status) && <button type="button" className="button" disabled={!!busy} onClick={() => void act('retry')}>按本次记录重试</button>}
        <button type="button" className="button" onClick={() => openPath(task.outputDir)}>打开任务文件夹</button>
      </div>
      {task.status === 'unknown' && <fieldset><legend>核对原请求</legend>
        <p className="fine-print">先查看服务端记录。核对前不重新提交；查询只检查原请求。</p>
        {!task.remoteId && <label>服务端任务号（如有）<input aria-label="服务端任务号" value={remoteId} onChange={event => setRemoteId(event.target.value)}/></label>}
        <label>核对依据<textarea aria-label="核对依据" value={note} onChange={event => setNote(event.target.value)} placeholder="填写在服务端核对到的原请求状态"/></label>
        <div className="button-row"><button type="button" className="button" disabled={!!busy || !note.trim()} onClick={() => void act('reconcile', {resolution: 'not-submitted', note: note.trim()})}>已核对：原请求未提交</button><button type="button" className="button" disabled={!!busy || !note.trim()} onClick={() => void act('reconcile', {resolution: 'failed', note: note.trim()})}>已核对：原请求失败</button><button type="button" className="button" disabled={!!busy || !note.trim()} onClick={async () => {
          const originalId = task.id, checkedNote = note.trim();
          const files = await window.studio.call('dialog.files', {kind: 'images'});
          if (files[0] && live.current && selectedRef.current === originalId) void act('reconcile', {resolution: 'completed', note: checkedNote, filePath: files[0]});
        }}>导入已核实的原结果</button></div>
      </fieldset>}
    </article>}
  </section>;
}
