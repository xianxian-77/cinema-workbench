import {useRef, useState} from 'react';
import type {AssistantChatMessage} from '../../../shared/assistant-conversations';
import type {FrameVideoReferenceReplacement} from '../../../shared/frame-video-revision-reference';
import type {ProductionProject, ProductionTask} from '../../../shared/production-types';
import {productionErrorMessage} from '../../app/production-errors';
import {publishVideoRetake} from '../../assistant/video-playback';
import {Button, call, statuses} from '../shared';
import {VideoRevisionPreview} from './VideoRevisionPreview';
import {VideoRevisionReference} from './VideoRevisionReference';
import {VideoRevisionPrompt} from './VideoRevisionPrompt';

type Revision = NonNullable<NonNullable<AssistantChatMessage['result']>['videoRevision']>;

interface Props {
  revision: Revision;
  project?: ProductionProject;
  tasks?: ProductionTask[];
}

/** Each saved chat reply identifies one user-confirmed retake, including after reopening the chat. */
export function VideoRevisionResult({revision, project, tasks = []}: Props) {
  const {projectId, segmentId, taskId, requestId, prompt} = revision;
  const source = tasks.find(task => task.projectId === projectId && task.id === taskId);
  const recorded = tasks.find(task => task.projectId === projectId && task.kind === 'video' && task.targetId === segmentId && task.frame?.revision?.sourceTaskId === taskId && task.frame.revision.requestId === requestId);
  const [sent, setSent] = useState<ProductionTask>();
  const submitted = recorded || (sent?.frame?.revision?.requestId === requestId ? sent : undefined);
  const [preview, setPreview] = useState<{id: string; path: string}>();
  const [replacement, setReplacement] = useState<FrameVideoReferenceReplacement>();
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const inFlight = useRef(false);
  const changed = !source || source.prompt.trim() !== prompt.trim();

  async function regenerate() {
    if (inFlight.current || submitted) return;
    inFlight.current = true;
    setSending(true);
    setError('');
    try {
      const task = await call('frame.video.regenerateRevision', {
        projectId, segmentId, taskId, requestId, prompt,
        ...(replacement ? {referenceReplacement:replacement} : {}),
      });
      setSent(task);
      publishVideoRetake({projectId, segmentId, sourceTaskId:taskId, newTaskId:task.id});
    } catch (reason) {
      setError(productionErrorMessage(reason));
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  }

  const actionLabel = replacement || changed ? '用这版重出' : '沿用原输入再出一版';
  return <section className="video-revision-result" aria-label="视频修改稿">
    <VideoRevisionPrompt prompt={prompt} title={changed ? '查看修改后的提示词' : '查看本段提示词'} />
    {revision.referenceIssue && <p>{revision.referenceIssue}</p>}
    {!submitted && source && project?.id === projectId && <VideoRevisionReference project={project} task={source} value={replacement} onChange={setReplacement} disabled={sending}/>}
    {!submitted && source && !source.executionSettings && <small>原版未记录生成设置，重出将使用当前视频设置。</small>}
    {!submitted && error && <p role="alert">{error}</p>}
    {submitted ? <div className="video-revision-status">
      <span role="status">新视频 · {statuses[submitted.status]}</span>
      {submitted.status==='completed' && submitted.filePath && <Button onClick={()=>setPreview({id:submitted.id, path:submitted.filePath!})}>查看新视频</Button>}
      {submitted.error && <p role="alert">{submitted.error}</p>}
    </div> : <Button primary disabled={sending} onClick={()=>void regenerate()}>{sending ? '正在创建任务…' : actionLabel}</Button>}
    {preview && <VideoRevisionPreview key={preview.id} projectId={projectId} path={preview.path} onClose={()=>setPreview(undefined)}/>}
  </section>;
}
