import type {AssetRevision,ProductionTask} from '../../shared/production-types';

/** Match the displayed image, never substitute the latest task or the project's current Skill. */
export function imageRevisionTask(tasks:ProductionTask[],assetId:string,revision:AssetRevision|undefined):ProductionTask|undefined {
  return revision ? tasks.find(task=>task.kind==='image'&&task.targetId===assetId&&task.filePath===revision.imagePath) : undefined;
}

export function mediaSkillStatus(task:ProductionTask|undefined,imagePath?:string):string {
  if(!task&&imagePath&&/(?:^|[/\\])(?:uploads|imports)[/\\]/i.test(imagePath))return '手工上传或项目导入图片 · 未经过生成模型，因此没有 Skill 应用记录';
  if(!task)return '未找到对应生成任务 · 可能是历史版本或项目导入，Skill 应用信息未记录';
  const applied=task.skillApplication;
  if(applied?.status==='user-specified')return '使用当前已保存提示词 · 未再次改写';
  if(applied?.status==='unbound')return '未绑定 Skill · 使用原始创作要求';
  if(applied?.status==='applied'){
    if(applied.skills?.length)return `${applied.skills.map(skill=>`${skill.name} · v${skill.version}`).join('；')} · 已应用`;
    const name=applied.skillName||'项目 Skill（名称未记录）';
    return `${name}${applied.skillVersion?` · v${applied.skillVersion}`:''} · 已应用`;
  }
  if(['queued','running'].includes(task.status)&&!task.remoteId&&['','not-submitted','confirmed-not-submitted'].includes(task.submissionState||'')){
    if(task.queuePaused)return 'Skill 应用已暂停';
    return task.events?.some(event=>event.type==='skill')?'正在应用项目 Skill':'等待读取项目 Skill 状态';
  }
  return task.events?.some(event=>event.type==='skill')?'Skill 应用未完成':'历史任务未记录 Skill 应用结果';
}

export function MediaGenerationDetails({task,fallbackPrompt,label='生成提示词'}:{task?:ProductionTask;fallbackPrompt?:string;imagePath?:string;label?:string}) {
  if(task?.kind==='export')return null;
  const hasAppliedPrompt=!!task?.skillApplication;
  const submitted=!!task&&(task.submissionState==='submitted'||!!task.remoteId||task.status==='completed'&&!!task.filePath);
  const prompt=task?.prompt??fallbackPrompt;
  const referenceFiles=task?.inputImagePaths||[];
  const attempted=task&&['submitting','unknown'].includes(task.submissionState||'');
  const heading=submitted?'实际提交提示词':attempted?'本次请求提示词（提交结果待确认）':task?.submissionState==='confirmed-not-submitted'?'保留的请求提示词（已确认未提交）':task?.budgetReservation?'本次请求提示词':hasAppliedPrompt?'已整理的提示词（尚未提交）':task?'原始创作要求（尚未记录最终提交）':'历史图片提示词';
  return <section className="production-generation-details" aria-label={label}>
    {!!prompt&&<details className="production-task-input"><summary>{heading}</summary><pre>{prompt}</pre></details>}
    {task&&<details className="production-task-input"><summary>实际提交参考图 · {referenceFiles.length} 张</summary>
      {referenceFiles.length?<ol>{referenceFiles.map((filename,index)=><li key={`${filename}:${index}`}><code>{filename.split(/[\\/]/).pop()||filename}</code></li>)}</ol>:<p>本次未提交参考图。</p>}
    </details>}
  </section>;
}
