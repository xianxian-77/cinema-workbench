import {RemovalButton} from '../../app/RemovalButton';
import {useImageDrop} from '../../app/useImageDrop';
import {useEffect, useRef, useState} from 'react';
import {CircleAlert, FileText, FolderOpen, Play, RefreshCw, Upload} from 'lucide-react';
import type {Bootstrap, FileEntry, SkillRecord} from '../../../shared/types';
import type {ProductionProject, ProductionProjectSummary} from '../../../shared/production-types';
import {frameAssetInEpisode, frameAssetReferenceCurrent} from '../../../shared/frame-asset-state';
import {skillTrialProjectContext} from '../../../shared/skill-trial-context';
import {Empty, Field, SectionHeading, Spinner, bytes, configured, type RunAction} from '../../app/shared';
import {TrialResultText} from './ValidationReport';
import {TrainingImageHistory} from './TrainingImageHistory';

export interface SkillTrialView {
  text: string; prompt: string; images: string[]; imageUrls?: string[]; referenceCount?: number; files: FileEntry[]; root: string;
  requestKey: string; inputKey: string; taskId?: string;
  evidenceCheck?: {errors: string[]; review?: {inspectedFrameIds: string[]; limitations: string}};
  source: {skillId: string; skillName: string; skillVersion: string; skillHash?: string; projectId?: string; projectTitle?: string; episodeTitle?: string};
}

type Props = {
  data: Bootstrap; skill?: SkillRecord; busy: string; run: RunAction; active?: boolean;
  prompt: string; setPrompt: (value: string) => void; brief: string; setBrief: (value: string) => void;
  projectContext: string; setProjectContext: (value: string) => void;
  projects: ProductionProjectSummary[]; selectedProject?: ProductionProject; projectLoading?: boolean; projectError?: string; retryProject?: () => void;
  preferredProjectId?: string; projectChoice: string; setProjectChoice: (value: string) => void;
  referenceAssetIds: string[]; setReferenceAssetIds: (value: string[]) => void;
  references: string[]; setReferences: (value: string[]) => void;
  trials: SkillTrialView[]; onTrial: (value: SkillTrialView) => void; openPath: (path: string) => void;
};

export function SkillTryTab({data, skill, busy, run, active = true, prompt, setPrompt, brief, setBrief,
  projectContext, setProjectContext, projects, selectedProject, projectLoading, projectError, retryProject, preferredProjectId,
  projectChoice, setProjectChoice, referenceAssetIds, setReferenceAssetIds, references, setReferences, trials, onTrial, openPath}: Props) {
  const isFilm = skill?.template === 'film', configuredModel = configured(data);
  const defaultProjectId = isFilm ? preferredProjectId || (projects.length === 1 ? projects[0].id : '') : '';
  const selectedProjectId = isFilm ? projectChoice === 'none' ? '' : projectChoice || defaultProjectId : '';
  const project = selectedProject?.id === selectedProjectId ? selectedProject : undefined;
  const projectReady = !selectedProjectId || !!project && !projectLoading && !projectError;
  const fullProjectContext = [projectContext && `本次补充说明：\n${projectContext}`, project && skillTrialProjectContext(project)].filter(Boolean).join('\n\n');
  const availableAssets = project?.assets.filter(asset => frameAssetInEpisode(project, asset) && !!asset.adoptedRevisionId && frameAssetReferenceCurrent(project, asset)) || [];
  const selectedAssetIds = referenceAssetIds.filter(id => availableAssets.some(asset => asset.id === id));
  const referenceCount = references.length + selectedAssetIds.length;
  const inputKey = JSON.stringify([skill?.id, skill?.version, skill?.updatedAt, project?.skillHash, selectedProjectId, fullProjectContext, brief, references, selectedAssetIds]);
  const [inputRevision, setInputRevision] = useState(0);
  const requestIdentity = JSON.stringify([inputKey, prompt, inputRevision]);
  const latest = useRef({inputKey, requestIdentity}); latest.current = {inputKey, requestIdentity};
  const mounted = useRef(true);
  useEffect(() => {mounted.current = true; return () => {mounted.current = false;};}, []);
  const lastAttemptKey = useRef(''), lastGeneratedKey = useRef(''), lastAutoPrompt = useRef(''), manualPromptKey = useRef('');
  const editRevision = useRef(0);
  const [selectedResultKey, setSelectedResultKey] = useState('');
  const [selectedTaskId, setSelectedTaskId] = useState('');
  const [scopeBlocked, setScopeBlocked] = useState(false);
  const history = trials.filter(result => result.source.skillId === skill?.id);
  const trial = history.find(result => result.requestKey === selectedResultKey);
  const autoPromptStale = !!prompt && lastGeneratedKey.current !== inputKey && manualPromptKey.current !== inputKey;
  const generatePrompt = async () => {
    if (!skill || !projectReady) return;
    const key = inputKey, revision = editRevision.current;
    lastAttemptKey.current = key;
    const next = await run('生成验证提示词', () => window.studio.call('skills.tryPrompt', {id: skill.id, projectId: selectedProjectId || undefined, brief, projectContext: fullProjectContext, references, referenceAssetIds: selectedAssetIds, visualMode: 'default'}));
    if (next && mounted.current && latest.current.inputKey === key && editRevision.current === revision) {
      lastAutoPrompt.current = next.prompt; lastGeneratedKey.current = key; manualPromptKey.current = ''; setPrompt(next.prompt);
    }
  };
  useEffect(() => {
    if (!active || !projectReady || !skill || !configuredModel || busy || (prompt && prompt !== lastAutoPrompt.current) || lastAttemptKey.current === inputKey) return;
    const timer = setTimeout(() => void generatePrompt(), 700); return () => clearTimeout(timer);
  }, [active, projectReady, inputKey, prompt, busy, configuredModel]);
  const submit = async (event: React.FormEvent) => {
    event.preventDefault(); if (!skill || !projectReady || scopeBlocked) return;
    const requestKey = crypto.randomUUID(), identity = requestIdentity;
    const source = {skillId: skill.id, skillName: skill.title, skillVersion: skill.version, projectId: selectedProjectId || undefined, projectTitle: project?.title, episodeTitle: project?.episodeTitle};
    const result = await run('验证生图', () => window.studio.call('skills.try', {id: skill.id, projectId: selectedProjectId || undefined, requestKey, prompt, brief, references, referenceAssetIds: selectedAssetIds, projectContext: fullProjectContext, visualMode: 'default'}));
    if (!result) return;
    // Always retain the original request in history; only its unchanged live editor may select it.
    onTrial({...result, requestKey, inputKey: identity, source: {...source, skillId: result.skillId || source.skillId, skillVersion: result.skillVersion || source.skillVersion, skillHash: result.skillHash}});
    if (mounted.current && latest.current.requestIdentity === identity) {
      setSelectedResultKey(requestKey); if (result.taskId) setSelectedTaskId(result.taskId);
    }
  };
  const [dropError,setDropError]=useState('');
  const drop=useImageDrop({disabled:!!busy,onError:setDropError,onFiles:files=>{const next=[...new Set([...references,...files.map(item=>item.path)])];if(next.length+selectedAssetIds.length>10)throw Error('最多使用 10 张参考图');setReferences(next);setDropError('');}});
  return <div className="trial-grid">
    <section className="card">
      <SectionHeading title={isFilm ? '验证 Skill 生图' : '给它一个真实请求'} detail={isFilm ? '内置 Codex 读取完整 Skill 整理提示词，再使用图片服务验证。手动修改的提示词同样应用完整规则。' : '由内置 Codex 生成真实验证任务，在独立工作区运行。'}/>
      {skill && <p className="fine-print">本次验证：{skill.title} · v{skill.version}{project?.skillVersion && project.skillVersion !== skill.version ? `；项目仍绑定 v${project.skillVersion}` : ''}</p>}
      {!configuredModel && <div className="inline-note"><CircleAlert size={16}/><span>请先在设置中保存模型配置。</span></div>}
      <form {...drop} onSubmit={submit}>
        <Field label="分镜描述" hint="描述本次要验证的主体、环境、观看位置与它们的关系。"><textarea aria-label="分镜描述" rows={4} value={brief} onChange={event => setBrief(event.target.value)}/></Field>
        {isFilm && projects.length > 0 && <Field label="关联项目" hint="只读取所选项目剧本、镜头和资产采用状态，不修改项目绑定。"><select aria-label="关联项目" value={selectedProjectId || 'none'} onChange={event => setProjectChoice(event.target.value)}><option value="none">不关联项目</option>{projects.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}</select></Field>}
        {selectedProjectId && !projectReady && <p role="status">{projectError || '正在读取所选分集…'}{projectError && retryProject && <button type="button" className="text-button" onClick={retryProject}>重试读取分集</button>}</p>}
        {isFilm && <Field label="本次补充说明"><textarea aria-label="本次补充说明" rows={4} maxLength={10000} value={projectContext} onChange={event => setProjectContext(event.target.value)}/></Field>}
        <Field label="Skill 生成提示词" hint={autoPromptStale ? '描述、参考图或 Skill 已变化，请重新编写或手动确认修改。' : '可直接编辑，生成前仍会读取完整 Skill。'}><div className="trial-prompt-editor"><textarea aria-label="Skill 生成提示词" required rows={8} value={prompt} onChange={event => {editRevision.current += 1; setInputRevision(value => value + 1); manualPromptKey.current = inputKey; setPrompt(event.target.value);}} placeholder="由内置 Codex 生成验证提示词…"/><button type="button" className="icon-button" aria-label="根据当前描述重新生成提示词" disabled={!!busy || !configuredModel || !projectReady} onClick={() => void generatePrompt()}><RefreshCw size={15}/></button></div></Field>
        {dropError&&<p role="alert">{dropError}</p>}<div className="trial-reference-tools"><strong>本次参考图 · {referenceCount}/10</strong><button type="button" className="button small" disabled={referenceCount >= 10} onClick={async () => {const key = inputKey; const paths = await window.studio.call('dialog.files', {kind: 'images'}); if (mounted.current && latest.current.inputKey === key && paths.length) setReferences([...new Set([...references, ...paths])].slice(0, 10 - selectedAssetIds.length));}}><Upload size={14}/>上传参考图</button></div>
        {availableAssets.length > 0 && <details className="trial-project-references"><summary>本集可用的已采用资产 · {selectedAssetIds.length} 张已选</summary>
          <p className="fine-print">角色图保持身份，场景与氛围图提供空间和光影参考；只选本次需要的图片，合计最多 10 张。</p>
          <button type="button" className="button small" onClick={() => setReferenceAssetIds(availableAssets.slice(0, Math.max(0, 10 - references.length)).map(asset => asset.id))}>使用本集已采用参考图</button>
          {availableAssets.map(asset => <label key={asset.id} style={{display: 'block'}}><input type="checkbox" aria-label={`采用资产参考 ${asset.name}`} checked={selectedAssetIds.includes(asset.id)} disabled={!selectedAssetIds.includes(asset.id) && referenceCount >= 10} onChange={event => setReferenceAssetIds(event.target.checked ? [...selectedAssetIds, asset.id] : selectedAssetIds.filter(id => id !== asset.id))}/>{asset.name} · {asset.purpose || asset.kind} · 已采用版本 {asset.revisions.find(revision => revision.id === asset.adoptedRevisionId)?.number || 1}</label>)}
        </details>}
        {references.length > 0 && <div className="trial-reference-list">{references.map(reference => <div key={reference}><span>{reference.split(/[\\/]/).pop() || reference}</span><RemovalButton label={`移除参考图 ${reference.split(/[\\/]/).pop()}`} onClick={() => setReferences(references.filter(item => item !== reference))}/></div>)}</div>}
        <button className="button primary" disabled={!!busy || !configuredModel || !projectReady || autoPromptStale || scopeBlocked}>{busy === '验证生图' ? <Spinner label="正在执行，请稍候"/> : <><Play size={15}/>验证生图</>}</button>
      </form>
      <p className="fine-print">验证结果独立保存；不会自动更换项目 Skill 或采用为项目资产。</p>
    </section>
    <section className="card trial-output">
      {isFilm && skill ? <TrainingImageHistory key={`${skill.id}:${selectedProjectId}`} skillId={skill.id} projectId={selectedProjectId || undefined} active={active} selectedTaskId={selectedTaskId} refreshKey={trials.length} onScopeBlocked={setScopeBlocked} run={run} busy={busy} openPath={openPath}/> : <SectionHeading title="试用结果"/>}
      {history.length > 0 && <details><summary>本次会话的请求记录 · {history.length}</summary><select aria-label="试用请求历史" value={selectedResultKey} onChange={event => {setSelectedResultKey(event.target.value); const result = history.find(item => item.requestKey === event.target.value); if (result?.taskId) setSelectedTaskId(result.taskId);}}><option value="">选择请求</option>{history.map(result => <option key={result.requestKey} value={result.requestKey}>{result.source.skillName} · v{result.source.skillVersion} · {result.source.episodeTitle || result.source.projectTitle || '不关联项目'} · {result.requestKey.slice(0, 8)}</option>)}</select></details>}
      {trial && <section aria-label="所选试用请求结果">
        <p>{trial.source.skillName} · v{trial.source.skillVersion} · {trial.source.projectTitle || '不关联项目'} {trial.source.episodeTitle}</p>
        {trial.inputKey !== requestIdentity && <p className="fine-print">这是先前输入的结果，当前编辑内容已变化。</p>}
        {trial.evidenceCheck && <section className="report-problems" aria-label="原图核验结果"><article>
          <h3>{trial.evidenceCheck.errors.length ? '原图核验未通过' : '原图可用 · 待人工复核'}</h3>
          {trial.evidenceCheck.errors.map((message, index) => <p key={index}>{message}</p>)}
          {!trial.evidenceCheck.errors.length && <p>记录已检查 {trial.evidenceCheck.review?.inspectedFrameIds.join('、') || '无'}；实际产物与方法结论仍需核对。</p>}
          {trial.evidenceCheck.review?.limitations && <p>{trial.evidenceCheck.review.limitations}</p>}
        </article></section>}
        <TrialResultText text={trial.text}/>
        {!trial.taskId && trial.imageUrls?.map((url, index) => <img key={url} src={url} alt={`试用结果 ${index + 1}`}/>)}
        {!trial.taskId && <details><summary>本次试用提示词</summary><pre>{trial.prompt}</pre></details>}
        {trial.files.length > 0 && <details><summary>本次文件</summary>{trial.files.map(file => <div key={file.path}><FileText size={14}/>{file.path} <small>{bytes(file.bytes)}</small></div>)}</details>}
        <button type="button" className="button small" onClick={() => openPath(trial.root)}><FolderOpen size={14}/>打开本次工作区</button>
      </section>}
      {!isFilm && !trial && <Empty icon={Play} title="等待第一次试用" detail="没有实际执行前，不会标记为通过。"/>}
    </section>
  </div>;
}
