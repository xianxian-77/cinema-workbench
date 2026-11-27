import {useState} from 'react';
import {Button,useProductionActions,useProductionData} from '../shared';
import {TaskRecovery} from '../panels/TaskPanel';
import {AssetRequirementReview} from './AssetRequirementReview';
import type {StoryUpdateView} from './useStoryUpdate';
import type {FrameStoryUpdateMedia} from '../../../shared/frame-story-update';
import type {FrameStoryChange,FrameStoryVersion} from '../../../shared/frame-story';

const statuses={pending:'等待开始',running:'正在更新',waiting:'待处理',paused:'已暂停',interrupted:'已中断，可继续',failed:'需要处理',completed:'候选已生成'};
const phases={requirements:'提取需求',candidates:'查找项目资产',matching:'核对资产与图片',planning:'规划完整方案',completed:'候选已生成'};
const relations={unchanged:'未改变',modified:'已修改',moved:'已移动',added:'新增',removed:'删除',split:'拆分',merged:'合并',unresolved:'对应待核对'};
const fieldLabels:Record<string,string>={scriptText:'剧本正文',title:'名称',heading:'场次名称',scriptSegment:'原文片段',description:'描述',duration:'时长',duration_sec:'时长',styleGoal:'风格目标',aspectRatio:'画面比例',creativeSettings:'创作设置',scriptSettings:'剧本设置',notes:'备注',action:'动作',dialogue:'对白',speaker:'说话者',text:'正文',sound:'声音',continuity:'连续性',start_state:'开始状态',end_state:'结束状态',visual:'画面',sourceShotIds:'来源镜头',source_ids:'原文来源',character_ids:'角色',prop_ids:'道具',location_id:'场景',scene_id:'场次',shot_size:'景别',camera_angle:'机位',camera_movement:'运镜'};
function readableField(field:string){return fieldLabels[field]||field.replaceAll('_',' ').replace(/([a-z])([A-Z])/g,'$1 $2');}
function sourceName(story:FrameStoryVersion|undefined,id:string):string|undefined{
  return story?.shots.find(item=>item.id===id)?.title||story?.breakdown?.scenes.find(item=>item.id===id)?.heading||[...story?.breakdown?.characters||[],...story?.breakdown?.locations||[],...story?.breakdown?.props||[]].find(item=>item.id===id)?.name||story?.sourceUnits.find(item=>item.id===id)?.text;
}
function changeTitle(change:FrameStoryChange,previous:FrameStoryVersion|undefined,current:FrameStoryVersion|undefined){
  if(change.scope==='story'||change.scope==='creative')return change.scope==='story'?'剧本正文':'创作设置';
  const label=change.scope==='scene'?'场次':'镜头',before=change.previousIds.map(id=>sourceName(previous,id)||`未命名${label}`).join('、'),after=change.nextIds.map(id=>sourceName(current,id)||`未命名${label}`).join('、');
  return `${label} · ${before&&after&&before!==after?`${before} → ${after}`:after||before||`待核对${label}`}`;
}
function readableValue(json:string|undefined,story:FrameStoryVersion|undefined,path:string[]=[]):string{
  if(json===undefined)return '无';
  let value:unknown;try{value=JSON.parse(json);}catch{return json;}
  const format=(item:unknown,key:string):string=>{
    if(item===null||item===undefined)return '无';
    if(Array.isArray(item))return item.map(row=>format(row,key)).join('\n')||'无';
    if(typeof item==='object')return Object.entries(item).filter(([name])=>name!=='id').map(([name,row])=>`${readableField(name)}：${format(row,name)}`).join('\n')||'无';
    if(typeof item==='boolean')return item?'是':'否';
    if(typeof item==='string'&&/(?:Ids|Id|_ids|_id)$/.test(key))return sourceName(story,item)||'来源待核对';
    return String(item);
  };
  return format(value,path.at(-1)||'');
}

export function StoryUpdatePanel({view,readOnly=false,showPromptPreview=true}:{view:StoryUpdateView;readOnly?:boolean;showPromptPreview?:boolean}) {
  const [differences,setDifferences]=useState(false),[preview,setPreview]=useState(false);
  const task=view.task,current=view.stories?.stories.find(story=>story.id===view.stories?.selectedStoryId);
  const comparison=view.stories?.comparisons.find(row=>row.storyId===current?.id);
  const previous=view.stories?.stories.find(story=>story.id===comparison?.previousStoryId);
  if(!view.shouldUpdate&&!task&&!view.error)return null;
  const running=task?.status==='running'||task?.status==='pending';
  const waiting=task&&task.status!=='completed'&&!running;
  const historical=!!task&&task.source.id!==current?.id;
  return <section className="story-update-panel" aria-label="剧本变化与方案更新">
    <div className="story-update-heading"><div><strong>{task?`${statuses[task.status]} · ${phases[task.phase]}`:'剧本已变化'}</strong><p role={view.stories?.currentStatus!=='complete'?'alert':undefined}>{historical?'此任务对应较早的剧本，结果将保留为对应方案候选。':view.stories?.currentStatus==='awaiting-breakdown'?'当前正文还没有对应分场，原方案仍可按原剧本制作。':'按对应剧本重新核对资产并规划方案，原方案与素材保留。'}</p></div><div className="button-row"><Button onClick={()=>setDifferences(!differences)}>{differences?'收起变化':'查看变化'}</Button><Button onClick={()=>view.setOpened(!view.opened)}>{view.opened?'收起处理':'查看处理'}</Button></div></div>
    {view.error&&<p role="alert" className="production-message error">{view.error}<Button onClick={()=>void view.refresh()}>重试读取</Button></p>}
    {differences&&<div className="story-update-differences" aria-label="对应剧本变化">
      {comparison?.changes.length?comparison.changes.map((change,index)=><details key={index}><summary>{changeTitle(change,previous,current)} · {relations[change.relation]}</summary>{change.fields.filter(field=>field.path.at(-1)!=='id').map((field,number)=><div className="story-update-field" key={number}><strong>{field.path.map(readableField).join(' / ')||'内容'}</strong><div><div><span>修改前</span><pre>{readableValue(field.beforeJson,previous,field.path)}</pre></div><div><span>修改后</span><pre>{readableValue(field.afterJson,current,field.path)}</pre></div></div></div>)}</details>):<p>{current?'当前方案与当前剧本正文不同；没有可比较的上一版，需核对完整正文。':'新剧本尚未完成对应分场，完成分场后显示逐项变化。'}</p>}
    </div>}
    {view.opened&&<div className="story-update-content">
      {view.page&&view.page.total>0&&<div className="story-update-history"><label>已保存的更新<select aria-label="已保存的更新" value={task?.id||''} onChange={event=>{setPreview(false);view.selectTask(event.target.value);}}>{view.page.items.map(item=><option key={item.id} value={item.id}>{statuses[item.status]} · {new Date(item.updatedAt).toLocaleString()}</option>)}</select></label>{view.page.total>view.page.limit&&<div className="button-row"><Button disabled={!view.offset} onClick={()=>view.setOffset(Math.max(0,view.offset-(view.page?.limit||20)))}>上一页</Button><span>{view.offset+1}–{view.offset+view.page.items.length} / {view.page.total}</span><Button disabled={view.offset+view.page.items.length>=view.page.total} onClick={()=>view.setOffset(view.offset+(view.page?.limit||20))}>下一页</Button></div>}</div>}
      {!readOnly&&(!task||task.status==='completed')&&view.shouldUpdate&&<details open className="story-update-settings"><summary>更新设置</summary><p>{showPromptPreview?'为本次更新填写次数上限。补图另按准确提示词逐项提交；次数不代表金额。':'设置本次文字调用和补图次数。可在资产柜准备所需图片。'}</p><div className="story-update-budget"><label>文字调用上限<input aria-label="文字调用上限" type="number" min="1" step="1" value={view.modelBudget} onChange={event=>view.setModelBudget(event.target.value)}/></label><label>补图提交上限<input aria-label="补图提交上限" type="number" min="0" step="1" value={view.mediaBudget} onChange={event=>view.setMediaBudget(event.target.value)}/></label></div><p>{task?.status==='completed'?'已有候选。如需重新规划，可在“更多更新操作”中发起。':'填写后使用本页“按新剧本更新方案”按钮开始。'}</p></details>}
      {task&&<>
        <div className="story-update-progress" role="status"><span>文字调用 {task.budget.modelCalls} / {task.budget.maxModelCalls}</span><span>补图提交 {task.budget.mediaSubmissions} / {task.budget.maxMediaSubmissions}</span><span>需求 {task.requirements.length} 项 · 已匹配 {task.requirements.filter(requirement=>requirement.status==='resolved').length} 项</span></div>
        {task.error&&<p className="production-note-warning">{task.error}</p>}
        {!readOnly&&<div className="button-row">{running?<Button disabled={view.pending} onClick={()=>void view.pause()}>暂停更新</Button>:waiting?<Button primary disabled={view.pending} onClick={()=>void view.continueTask()}>继续更新</Button>:showPromptPreview&&<Button onClick={()=>setPreview(!preview)}>{preview?'收起候选':'预览候选方案'}</Button>}{waiting&&<details><summary>更多</summary><Button disabled={view.pending} onClick={()=>void view.continueTask(true)}>明确保留缺项，生成不完整草稿</Button></details>}</div>}
        {task.manualRequirements.length>0&&<details><summary>沿用的人工要求（{task.manualRequirements.length}）</summary>{task.manualRequirements.map(requirement=><p key={requirement.id}>{requirement.locked?'保留 · ':''}{requirement.text}</p>)}</details>}
        {!readOnly&&waiting&&<div className="story-update-review" aria-label="待处理事项"><AssetRequirementReview projectId={view.project.id} storyId={task.source.id} hideWhenEmpty onChanged={()=>void view.refresh()}/>{task.requirements.map(requirement=>{
          const match=task.matches.findLast(item=>item.requirementId===requirement.id),assetId=match?.subjectId;
          const media=task.media.find(item=>item.requirementId===requirement.id);
          return assetId&&(!match?.revisionId||media&&media.status!=='ready')?<MissingMedia key={requirement.id} view={view} requirementId={requirement.id} name={requirement.name} assetId={assetId} media={media} allowPrompt={showPromptPreview}/>:null;
        })}</div>}
        {task.preservationConflicts.length>0&&<p className="production-note-warning">人工要求存在冲突。候选采用后，在对应片段审核处核对具体要求；更新不会替你确认。</p>}
        {task.status==='completed'&&<><p>{showPromptPreview?'已保存为候选，尚未采用。请在制作方案中预览并选择要采用的版本，再逐段审核。':'更新结果已存入方案历史。可在摄影机工位查看采用后的提示词。'}</p>{!readOnly&&<details><summary>更多更新操作</summary><Button disabled={view.pending} onClick={view.start}>按当前设置重新发起更新</Button></details>}</>}
        {showPromptPreview&&preview&&task.plan&&<div className="story-update-candidate" aria-label="候选方案预览"><p>{task.plan.overview}</p>{task.plan.segments.map(segment=><details key={segment.id}><summary>{segment.title} · {segment.duration} 秒</summary><pre>{segment.prompt}</pre></details>)}</div>}
      </>}
    </div>}
  </section>;
}

function MissingMedia({view,requirementId,name,assetId,media,allowPrompt}:{view:StoryUpdateView;requirementId:string;name:string;assetId:string;media?:FrameStoryUpdateMedia;allowPrompt:boolean}) {
  const {project,tasks}=useProductionData(),actions=useProductionActions();
  const asset=project.assets.find(item=>item.id===assetId),[prompt,setPrompt]=useState(asset?.prompt||''),[original,setOriginal]=useState(media?.taskId||'');
  const task=view.task!,originalTask=tasks.find(item=>item.id===original),blocked=!!media?.requestId&&media.status!=='failed';
  return <details className="story-update-missing" open={media?.status==='unknown'}><summary>{name} · {media?.reason||'缺少所需图片'}</summary>
    {media?.status==='unknown'&&<p>原请求结果尚未核对，预留次数保留。请到任务中心核对原任务，再在这里明确关联，避免重复提交。</p>}
    <div className="button-row"><Button onClick={()=>window.dispatchEvent(new CustomEvent('production:open-task-queue'))}>查看任务中心原任务</Button></div>
    <label>关联原图片任务<select aria-label={`${name}原图片任务`} value={original} onChange={event=>setOriginal(event.target.value)}><option value="">选择原任务</option>{tasks.filter(item=>item.kind==='image'&&item.projectId===project.id&&item.targetId===assetId).map(item=><option key={item.id} value={item.id}>{new Date(item.createdAt).toLocaleString()} · {item.status} · {item.id}</option>)}</select></label>
    <details><summary>列表中找不到原任务</summary><label>原任务编号<input aria-label={`${name}原任务编号`} value={original} onChange={event=>setOriginal(event.target.value)} placeholder="可从任务中心复制原任务编号"/></label></details>
    <Button disabled={view.pending||!original.trim()} onClick={()=>void view.mutate('frame.storyUpdate.attachMedia',{taskId:task.id,expectedRevision:task.revision,requirementId,taskIdForMedia:original.trim()})}>核对并关联原任务</Button>
    {originalTask&&<TaskRecovery task={originalTask} act={async(action,payload)=>actions.act(action,payload as never)} busy={!!actions.busy}/>}
    {!blocked&&(allowPrompt?<><label>本次补图提示词<textarea aria-label={`${name}补图提示词`} value={prompt} onChange={event=>setPrompt(event.target.value)}/></label><p>提示词必须与资产中已保存的当前提示词一致；需修改时先到资产保存。</p><Button disabled={view.pending||!prompt.trim()||task.budget.mediaSubmissions>=task.budget.maxMediaSubmissions} onClick={()=>void view.mutate('frame.storyUpdate.generateMissing',{taskId:task.id,expectedRevision:task.revision,requirementId,reviewedPrompt:prompt})}>按此提示词提交一次补图</Button></>:<p>请在资产柜补图，然后返回继续更新。</p>)}
  </details>;
}
