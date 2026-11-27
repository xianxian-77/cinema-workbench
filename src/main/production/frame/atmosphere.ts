import {FRAME_PRODUCT_CAPACITY,frameProjectWorkPrefix} from '../../../shared/frame-production';
import {projectSkillEvidence,evidenceAttachmentContext} from '../skill-evidence';
import {promptFileHash,promptFingerprint,promptGuidanceHash,promptTarget} from '../prompt-compilation';
import {stripPromptNegative,withOriginalityBoundary} from '../asset-method';
import {projectWorldModelGuidance} from '../world-model-context';
import {withProjectScaleLock,withoutProjectScaleLock} from '../../../shared/project-framework';
import type {ProductionAsset, ProductionProject} from '../../../shared/production-types';
import {frameAssetAdoptedRevision,frameAssetInEpisode,frameRepresentativeAsset} from '../../../shared/frame-asset-state';
import {frameCreativeReferenceSnapshots,frameProjectCreativeReferences} from '../../../shared/frame-references';
import {frameAtmosphereReferenceAssetIds} from '../../../shared/frame-atmosphere-references';
import {ensure} from '../../core/files';
import type {ProductionRuntime, ProductionOptions} from '../contracts';
import type {Store} from '../../core/store';
import {frameHash} from './state';
import {frameStoryValid} from './story-source';
import {frameSkillApplicationInstructions} from './skill-context';
import {projectSkillBinding} from '../skill-context';
import {prepareAtmospherePlanningImages} from './atmosphere-images';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import type {FrameBusyWork} from './ports';

export type FrameAtmospherePort = Pick<ProductionRuntime,'getProject'|'saveProject'|'projectRoot'|'resolveAsset'|'assetOf'|'uid'|'timestamp'|'isClosed'|'closeStoreWhenIdle'> & {
  store: Pick<Store,'put'>;
  options: Pick<ProductionOptions,'resourcesDir'|'emit'> & {core: Pick<ProductionOptions['core'],'runProduction'|'runFrame'|'runConversation'>};
  busyProjects: Pick<FrameBusyWork,'add'|'delete'|'has'>;
  busyScopes?: Pick<FrameBusyWork,'add'|'delete'|'has'>;
};

interface AtmosphereCharacterLock {assetId:string; reference:string; identityAnchor:string; movement:string; forbiddenAdditions:string}
interface AtmospherePanel {number:number; sceneIds?:string[]; description:string}
interface AtmospherePlan {name: string; description: string; prompt: string; characterAssetIds?: string[]; referenceIds: string[]; characterLocks?:AtmosphereCharacterLock[]; panels?:AtmospherePanel[]}
interface AtmosphereContactSheet {
  rows?:number;
  columns?:number;
  panels?:number;
  layout_explicit:boolean;
  panel_assignments:Array<{
    panel:number;
    scene_id:string;
    scene_ids:string[];
    heading:string;
    action:string;
    scene_actions:Array<{scene_id:string;heading:string;action:string}>;
    shots:Array<{id:string;visual:string;continuity:string;start_state?:string;end_state?:string;character_ids?:string[];prop_ids?:string[]}>;
  }>;
}
const schema = (referenceIds: string[], count:number) => ({type: 'object', properties: {images: {type: 'array', minItems:1, maxItems:count, items: {type: 'object', properties: {
  name: {type: 'string'}, description: {type: 'string'},
  character_asset_ids: {type:'array',items:{type:'string',enum:referenceIds},description:'整张联系表中实际使用的角色采用图资产 ID；没有角色时返回空数组。'},
  panels: {type:'array',items:{type:'object',properties:{number:{type:'integer'},scene_ids:{type:'array',items:{type:'string'}},description:{type:'string'}},required:['number','scene_ids','description']},description:'只写逐格画面描述，不重复剧本原文、角色总设定和全局世界观。'},
  character_locks: {type:'array',items:{type:'object',properties:{
    asset_id:{type:'string',enum:referenceIds},
    reference:{type:'string',description:'对应 @图片N。'},
    identity_anchor:{type:'string',description:'从实际参考图读出的轮廓、眼口、触角、硬壳、翅鞘、足、尾、材质与结构数量；不得按物种常识补造。'},
    movement:{type:'string',description:'仅凭参考图已有身体结构可完成的表演与移动方式。'},
    forbidden_additions:{type:'string',description:'参考图没有且不得补出的手掌、手指、手臂、额外足、服装、武器或其他人类化结构。'},
  },required:['asset_id','reference','identity_anchor','movement','forbidden_additions']},description:'逐张分析本联系表实际使用的角色资产；无手角色必须明确写无手掌、无手指、无手臂。'},
  reference_asset_ids: {type: 'array', ...(referenceIds.length?{items:{type:'string',enum:referenceIds}}:{maxItems:0}), ...(referenceIds.length?{}:{description:'本次没有可选择的参考资产，必须返回空数组。'})},
}, required: ['character_asset_ids','panels','character_locks','reference_asset_ids']}}}, required: ['images']});

function atmosphereContactSheet(notes:string):AtmosphereContactSheet {
  const columnsFirst=notes.match(/(\d+)\s*列(?:\s*[×xX*]\s*)?(\d+)\s*行/u);
  const rowsFirst=notes.match(/(\d+)\s*行(?:\s*[×xX*]\s*)?(\d+)\s*列/u);
  const columns=columnsFirst?Number(columnsFirst[1]):rowsFirst?Number(rowsFirst[2]):3;
  const rows=columnsFirst?Number(columnsFirst[2]):rowsFirst?Number(rowsFirst[1]):3;
  ensure(rows===undefined||columns===undefined||(Number.isInteger(rows)&&Number.isInteger(columns)&&rows>0&&columns>0&&rows*columns<=16),'氛围图联系表行列无效，请使用 1 至 16 格');
  return {rows,columns,panels:rows*columns,layout_explicit:Boolean(columnsFirst||rowsFirst),panel_assignments:[]};
}

function contactSheetInstruction(sheet:AtmosphereContactSheet){
  const layout=sheet.layout_explicit&&sheet.rows&&sheet.columns
    ? `用户明确指定的网格为${sheet.columns}列×${sheet.rows}行，共${sheet.panels}格，必须严格遵守。`
    : '未指定版式时使用默认 3列×3行、共 9 格；用户备注可以覆盖。';
  return [
    '本次是联系表模式，不是普通单画面氛围图。',
    '只返回一个氛围图方案。每个有效宫格都写成16:9宽银幕构图；不计算整体网格比例，不写画面百分比。',
    layout,
    '用完整剧本、已采用分场和镜头资料设计各格，不得只摘录每场第一段。',
    'panel_assignments 是权威分格表。每格必须使用对应分场的完整 action，不得跳过、重复或自行改派场次。',
    'panel_assignments.scene_actions 是剧本原分场描述，优先决定场景、环境、角色任务、表演和结果。不得用镜头摘要替换它，也不得新增原描述没有的事件、物件、角色或动作。',
    'panel_assignments.shots 是该格可用的镜头级事实。必须吸收其中的 visual、continuity、start_state、end_state，不得只写一句概括。',
    '写提示词前先逐张分析实际角色图片，并在 character_locks 中列出轮廓、器官数量与连接、可见肢体、材质、运动方式和禁止新增结构。',
    '角色动作只能使用参考图已经显示的身体部位和形变。没有手的角色必须明确写成无手掌、无手指、无手臂，不得用腿、触角或翅鞘冒充人手。',
    'scene_references 是最终生图要直接使用的场景参考图片。逐格描述只需写动作与构图，不要复制场景参考的完整文字说明。',
    '每格都是一个独立构图与叙事时刻，按从左到右、从上到下连续阅读；避免重复景别和角色大头照。',
    '输出 panels 数组，每个有效宫格一个对象。description 只写该格新增的空间位置、机位、动作变化、接触受力与结果，二至四个完整句子。',
    '不要重复剧本原文、角色总设定、共享世界、主光方向、材质或比例。调用方会把这些原文资料各拼接一次。',
    '格间只用细窄分隔线，编号只写数字；禁止标题、对白、角色卡、色卡、拼贴说明和跨格污染。',
  ].join('\n');
}

function removeDuplicatePromptSentences(prompt:string){
  const seen=new Set<string>();
  return prompt.split(/\n{2,}/u).map(paragraph=>paragraph
    .split(/(?<=[。！？!?])/u)
    .map(sentence=>sentence.trim())
    .filter(sentence=>{
      if(!sentence)return false;
      const key=sentence.replace(/\s+/gu,'');
      if(seen.has(key))return false;
      seen.add(key);
      return true;
    })
    .join('')
  ).join('\n\n').trim();
}

function contactSheetPanelAssignments(project:ProductionProject,sheet:AtmosphereContactSheet){
  const breakdown=adoptedBreakdown(project);
  const scenes=breakdown?.scenes||[];
  const panelCount=sheet.panels;
  if(!scenes.length||!panelCount)return [];
  const shotsFor=(sceneId:string)=>breakdown?.shots.filter(shot=>shot.scene_id===sceneId).map(shot=>({id:shot.id,visual:shot.visual,continuity:shot.continuity,...(shot.start_state?{start_state:shot.start_state}:{}),...(shot.end_state?{end_state:shot.end_state}:{}),...(shot.character_ids?{character_ids:shot.character_ids}:{}),...(shot.prop_ids?{prop_ids:shot.prop_ids}:{})}))||[];
  const actionsFor=(sceneIds:string[])=>sceneIds.flatMap(id=>{
    const scene=scenes.find(item=>item.id===id);
    return scene?[{scene_id:scene.id,heading:scene.heading,action:scene.action}]:[];
  });
  if(scenes.length===panelCount){
    return scenes.map((scene,index)=>({panel:index+1,scene_id:scene.id,scene_ids:[scene.id],heading:scene.heading,action:scene.action,scene_actions:actionsFor([scene.id]),shots:shotsFor(scene.id)}));
  }
  if(scenes.length===panelCount-1){
    const assignments=scenes.slice(0,-1).map((scene,index)=>({panel:index+1,scene_id:scene.id,scene_ids:[scene.id],heading:scene.heading,action:scene.action,scene_actions:actionsFor([scene.id]),shots:shotsFor(scene.id)}));
    const final=scenes.at(-1)!;
    const sentences=final.action.split(/(?<=[。！？!?])/u).map(text=>text.trim()).filter(Boolean);
    const opening=sentences.length>1?sentences.slice(0,-1).join(''):final.action;
    const ending=sentences.length>1?sentences.at(-1)!:final.action;
    const finalShots=shotsFor(final.id);
    const openingShots=finalShots.length>1?finalShots.slice(0,-1):finalShots;
    const endingShots=finalShots.length>1?finalShots.slice(-1):finalShots;
    assignments.push({panel:panelCount-1,scene_id:final.id,scene_ids:[final.id],heading:final.heading,action:opening,scene_actions:actionsFor([final.id]),shots:openingShots});
    assignments.push({panel:panelCount,scene_id:final.id,scene_ids:[final.id],heading:final.heading,action:ending,scene_actions:actionsFor([final.id]),shots:endingShots});
    return assignments;
  }
  if(scenes.length>panelCount){
    return Array.from({length:panelCount},(_,index)=>{
      const start=Math.floor(index*scenes.length/panelCount);
      const end=Math.floor((index+1)*scenes.length/panelCount);
      const group=scenes.slice(start,end);
      return {
        panel:index+1,
        scene_id:group[0].id,
        scene_ids:group.map(scene=>scene.id),
        heading:group.map(scene=>scene.heading).join(' → '),
        action:group.map(scene=>scene.action).join(''),
        scene_actions:actionsFor(group.map(scene=>scene.id)),
        shots:group.flatMap(scene=>shotsFor(scene.id)),
      };
    });
  }
  if(breakdown?.shots.length){
    const assignments=Array.from({length:panelCount},(_,index)=>{
      const start=Math.floor(index*breakdown.shots.length/panelCount);
      const end=Math.floor((index+1)*breakdown.shots.length/panelCount);
      const group=breakdown.shots.slice(start,end);
      const sceneIds=[...new Set(group.map(shot=>shot.scene_id))];
      return {
        panel:index+1,
        scene_id:sceneIds[0]||'',
        scene_ids:sceneIds,
        heading:sceneIds.map(id=>scenes.find(scene=>scene.id===id)?.heading).filter((value):value is string=>Boolean(value)).join(' → '),
        action:group.map(shot=>shot.visual).join(''),
        scene_actions:actionsFor(sceneIds),
        shots:group.map(shot=>({id:shot.id,visual:shot.visual,continuity:shot.continuity,...(shot.start_state?{start_state:shot.start_state}:{}),...(shot.end_state?{end_state:shot.end_state}:{}),...(shot.character_ids?{character_ids:shot.character_ids}:{}),...(shot.prop_ids?{prop_ids:shot.prop_ids}:{})})),
      };
    }).filter(item=>item.shots.length);
    if(assignments.length)return assignments;
  }
  return [];
}

function readPlans(raw: string): AtmospherePlan[] {
  const text = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  ensure(text, '模型没有返回氛围图设计，请重试');
  let parsed: unknown;
  try {parsed = JSON.parse(text);} catch {
    const start = text.indexOf('{'), end = text.lastIndexOf('}');
    if (start >= 0 && end > start) try {parsed = JSON.parse(text.slice(start, end + 1));} catch {}
  }
  if (parsed === undefined && !/^[\[{]/.test(text)) return [{name: '氛围图 1', description: '', prompt: text,referenceIds:[]}];
  const root = parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : {};
  const values = Array.isArray(parsed) ? parsed : root.images || root.plans || root.candidates || [root];
  const plans = (Array.isArray(values) ? values : [values]).flatMap((value, index): AtmospherePlan[] => {
    const item = value && typeof value === 'object' ? value as Record<string, unknown> : {};
    const panelDescriptions=Array.isArray(item.panels)?item.panels.flatMap((panel,panelIndex)=>{
      const entry=panel&&typeof panel==='object'?panel as Record<string,unknown>:{};
      const description=typeof entry.description==='string'?entry.description.trim():'';
      if(!description)return [];
      return [{number:Number.isInteger(entry.number)?Number(entry.number):panelIndex+1,description, ...(Array.isArray(entry.scene_ids)?{sceneIds:entry.scene_ids.filter((id):id is string=>typeof id==='string')}:{})}];
    }).sort((a,b)=>a.number-b.number):[];
    const prompt = panelDescriptions.length?panelDescriptions.map(panel=>`${panel.number}. ${panel.description}`).join('\n\n'):typeof value === 'string' ? value : item.prompt || item.image_prompt;
    if (typeof prompt !== 'string' || !prompt.trim()) return [];
    return [{name: String(item.name || item.title || `氛围图 ${index + 1}`), description: String(item.description || ''),
      prompt: stripPromptNegative(prompt.trim()),
      ...(Array.isArray(item.character_asset_ids)?{characterAssetIds:item.character_asset_ids.filter((id):id is string=>typeof id==='string')}:{}),
      ...(Array.isArray(item.character_locks)?{characterLocks:item.character_locks.flatMap(value=>{
        const lock=value&&typeof value==='object'?value as Record<string,unknown>:{};
        if(typeof lock.asset_id!=='string'||typeof lock.reference!=='string'||typeof lock.identity_anchor!=='string')return [];
        return [{assetId:lock.asset_id,reference:lock.reference,identityAnchor:lock.identity_anchor,movement:typeof lock.movement==='string'?lock.movement:'',forbiddenAdditions:typeof lock.forbidden_additions==='string'?lock.forbidden_additions:''}];
      })}:{}),
      ...(panelDescriptions.length?{panels:panelDescriptions}:{}),
      referenceIds: Array.isArray(item.reference_asset_ids) ? item.reference_asset_ids.filter((id): id is string => typeof id === 'string') : []}];
  });
  ensure(plans.length, '模型没有返回可用的氛围图提示词，请重试');
  return plans;
}

function includeContactSheetReferenceAssets(plan:AtmospherePlan,references:ProductionAsset[]): string[] {
  const allowed=new Set(references.map(asset=>asset.id));
  // A contact sheet covers the full story sequence, so every selected
  // character asset can be relevant even when no single shot links to all of them.
  return [...new Set([
    ...plan.referenceIds,
    ...(plan.characterAssetIds??[]),
    ...references.filter(asset=>asset.kind==='character'&&allowed.has(asset.id)).map(asset=>asset.id),
  ])];
}

function adoptedBreakdown(project:ProductionProject){
  const frame=project.frame;
  const selected=frame?.breakdownCandidates?.find(candidate=>candidate.id===frame.selectedBreakdownId);
  if(selected&&selected.sourceText===project.script.trim())return selected.output;
  const story=project.frame?.storyVersions?.find(item=>item.id===project.frame?.selectedStoryId);
  if(frameStoryValid(story,project.id)&&story.scriptText===project.script&&story.breakdownCandidateId===project.frame?.selectedBreakdownId)return story.breakdown;
  return undefined;
}

const atmosphereShots=(project:ProductionProject)=>project.shots.map(shot=>({id:shot.id,title:shot.title,scene:shot.scene,action:shot.action||shot.prompt,source_breakdown_shot_id:shot.sourceBreakdownShotId}));

function atmosphereSourceIds(project:ProductionProject,targetId?:string){
  return new Set([
    ...(targetId&&project.frame?.assetWorkflow!=='simple'?project.frame?.assetReferences?.[targetId]?.assetIds||[]:[]),
    ...frameAtmosphereReferenceAssetIds(project),
  ]);
}

const sourceSignature=(project:ProductionProject,sourceIds:Set<string>,targetIds:string[],baseRevisionId:unknown)=>JSON.stringify({
  script:project.script,
  title:project.episodeTitle||project.title,
  aspectRatio:project.aspectRatio,
  visualStyle:project.styleGoal,
  shots:atmosphereShots(project),
  referenceShotOrder:project.shots.map(shot=>shot.assetIds.filter(id=>sourceIds.has(id))),
  breakdown:adoptedBreakdown(project),
  style:projectSkillBinding(project),
  sceneReferences:frameProjectCreativeReferences(project).filter(reference=>reference.type==='scene').map(reference=>[reference.id,reference.name,reference.note,reference.imagePath,reference.contentHash,reference.designMode]),
  atmosphereSources:project.assets
    .filter(asset=>sourceIds.has(asset.id))
    .map(asset=>{
      const adopted=asset.revisions.find(revision=>revision.id===asset.adoptedRevisionId);
      return [asset.id,asset.name,asset.description,asset.prompt,asset.adoptedRevisionId,adopted?.imagePath];
    }),
  targets:targetIds.map(id=>{
    const asset=project.assets.find(item=>item.id===id);
    return [id,asset?.name,asset?.prompt,project.frame?.assetReferences?.[id]?.notes,baseRevisionId?asset?.revisions.find(revision=>revision.id===baseRevisionId)?.imagePath:undefined];
  }),
});

/** Design only. The UI explicitly submits each returned asset through the existing image queue. */
export async function prepareFrameAtmosphere(runtime: FrameAtmospherePort, input: Record<string, unknown>, targetId?: string): Promise<{project: ProductionProject; assetIds: string[]}> {
  const project = runtime.getProject(input.projectId);
  ensure(project.frame?.version === 1, '请先启用新版制作流程');
  ensure(!project.archivedAt && !runtime.isClosed(), '请先恢复项目');
  const count = targetId ? 1 : input.count ?? 1;
  ensure(count === 1 || count === 2, '氛围图数量请选择 1 张或 2 张');
  const targets = targetId ? [runtime.assetOf(project, targetId)] : [];
  ensure(targets.every(asset => asset.purpose === 'atmosphere' && asset.sourceEpisodeId === project.id), '只能设计当前集的氛围图');
  const selectedSourceIds=atmosphereSourceIds(project,targetId);
  const sourceAssets=project.assets.filter(asset=>asset.kind==='character'&&selectedSourceIds.has(asset.id)&&frameRepresentativeAsset(asset));
  const frozenTargetIds=targets.map(asset=>asset.id);
  const notes = String(input.notes ?? (targetId ? project.frame.assetReferences?.[targetId]?.notes : '') ?? '');
  ensure(notes.length <= FRAME_PRODUCT_CAPACITY.instructionChars, `氛围图补充要求最多 ${FRAME_PRODUCT_CAPACITY.instructionChars} 字；全文保留，请分批提交`);
  const contactSheet=atmosphereContactSheet(notes);
  contactSheet.panel_assignments=contactSheetPanelAssignments(project,contactSheet);
  const scope=runtime.busyScopes?frameProjectWorkPrefix(project.id)+'atmosphere':project.id;
  const work=runtime.busyScopes??runtime.busyProjects;
  ensure(!work.has(scope), '当前集已有氛围图正在设计，请等待完成');
  const initial = sourceSignature(project,selectedSourceIds,frozenTargetIds,input.revisionId);
  work.add(scope); runtime.options.emit();
  const currentProject = () => {
    const current = runtime.getProject(project.id);
    ensure(!current.archivedAt && !runtime.isClosed(), '项目已关闭或进入回收站，氛围图方案已保留');
    ensure(sourceSignature(current,atmosphereSourceIds(current,targetId),frozenTargetIds,input.revisionId) === initial, '设计期间剧本、项目风格或参考图片已变化，氛围图方案已保留，请按当前内容重试');
    return current;
  };
  try {
    const guidanceHash=await promptGuidanceHash(runtime.options.resourcesDir,'image');
    const shotIds = new Set(project.shots.flatMap(shot => shot.assetIds));
    const sources = sourceAssets.filter(asset=>frameAssetInEpisode(project,asset));
    const ordered = sources.slice().sort((a, b) => Number(shotIds.has(b.id)) - Number(shotIds.has(a.id)) || Number(!!a.parentAssetId) - Number(!!b.parentAssetId));
    const selectedRevisionId=(asset:ProductionAsset)=>frameAssetAdoptedRevision(asset)?.id;
    // A single redesign keeps the reference assets that were selected for this
    // atmosphere version. Replanning must not silently expose the whole asset
    // library and let the model claim an image that the editor never selected.
    const references = ordered.filter(asset => !!frameAssetAdoptedRevision(asset)?.imagePath).slice(0,FRAME_PRODUCT_CAPACITY.referenceSelectionItems);
    const sceneReferences=frameProjectCreativeReferences(project).filter(reference=>reference.type==='scene');
    const ownRevision=targetId&&input.revisionId?targets[0].revisions.find(item=>item.id===input.revisionId):undefined;
    ensure(!input.revisionId||ownRevision,'找不到所选的原始图片版本');
    const cacheDirectory=path.join(runtime.projectRoot(project.id),'.studio','atmosphere-planning');
    const preparedImages:Awaited<ReturnType<typeof prepareAtmospherePlanningImages>>=[];
    async function prepareImage(imagePath:string){
      const {filename}=await runtime.resolveAsset(project.id,imagePath);
      const [prepared]=await prepareAtmospherePlanningImages([filename],cacheDirectory);
      preparedImages.push(prepared);
      return filename;
    }
    async function requiredImage(revision:NonNullable<ReturnType<typeof frameAssetAdoptedRevision>>,label:string){
      try{return await prepareImage(revision.imagePath);}
      catch(cause){throw new Error(`${label} V${revision.number} 无法读取或处理，请恢复原图或另选图片版本`,{cause});}
    }
    const assetImages:string[]=[];
    for(const asset of references){
      const revision = asset.revisions.find(item => item.id === selectedRevisionId(asset));
      ensure(revision, '氛围图参考资产缺少当前有效图片，请重新采用该资产版本');
      assetImages.push(await requiredImage(revision,`角色「${asset.name}」的参考图`));
    }
    const ownImages=ownRevision?[await requiredImage(ownRevision,`氛围图「${targets[0].name}」的基图`)]:[];
    const sceneReferenceImages:Array<string|undefined>=[];
    const scenePlanningIndexes:Array<number|null>=[];
    const skippedSceneReferenceNames:string[]=[];
    for(const reference of sceneReferences){
      try{
        sceneReferenceImages.push(await prepareImage(reference.imagePath));
        scenePlanningIndexes.push(preparedImages.length);
      }catch{
        // Keep the scene note even when the optional file cannot be decoded.
        sceneReferenceImages.push(undefined);
        scenePlanningIndexes.push(null);
        skippedSceneReferenceNames.push(reference.name);
      }
    }
    const sourceImages=[...assetImages,...ownImages,...sceneReferenceImages.filter((image):image is string=>Boolean(image))];
    const planningImages=preparedImages.map(image=>image.path);
    const sourceHashes=new Map(sourceImages.map((filename,index)=>[filename,preparedImages[index].sourceHash]));
    const imageSlots=[
      ...references.map((asset,index)=>({id:asset.id,kind:'asset' as const,thumbnail:planningImages[index],fullPath:assetImages[index]})),
      ...(ownRevision?[{id:targets[0].id,kind:'previous' as const,thumbnail:planningImages[assetImages.length],fullPath:ownImages[0]}]:[]),
      ...sceneReferences.flatMap((reference,index)=>sceneReferenceImages[index]?[{id:reference.id,kind:'scene' as const,thumbnail:planningImages[scenePlanningIndexes[index]!-1],fullPath:sceneReferenceImages[index]!}]:[]),
    ];
    const describedSources=[...new Map([...sources,...references].map(asset=>[asset.id,asset])).values()];
    const request = {title: project.episodeTitle || project.title, source_script: project.script, count, aspect_ratio: project.aspectRatio || '16:9', visual_style: project.styleGoal,
      delivery_mode:'contact_sheet',
      contact_sheet:contactSheet,
      breakdown_context:adoptedBreakdown(project),
      available_shots:atmosphereShots(project),
      skill: await frameSkillApplicationInstructions(runtime, project, 'scene'), notes,
      scene_references:sceneReferences.map((reference,index)=>({
        id:reference.id,
        name:reference.name,
        description:reference.note,
        image:scenePlanningIndexes[index],
        direct_image_reference:scenePlanningIndexes[index]!==null,
      })),
      assets: describedSources.map(asset => {
        const imageIndex = references.findIndex(reference => reference.id === asset.id);
        return {id: asset.id, kind: asset.kind, name: asset.name, description: asset.description, prompt: asset.prompt,
          reference_available: imageIndex >= 0, ...(imageIndex >= 0 ? {reference_image: imageIndex + 1} : {})};
      }),
      selectable_reference_ids: references.map(asset => asset.id),
      no_reference_images: imageSlots.length===0,
      references:imageSlots.map((slot,index)=>({
        id:slot.id,
        image:index+1,
        name:slot.kind==='asset'
          ?references.find(asset=>asset.id===slot.id)?.name||slot.id
          :slot.kind==='scene'
            ?sceneReferences.find(reference=>reference.id===slot.id)?.name||slot.id
            :targets[0]?.name||'历史图片版本',
        description:slot.kind==='asset'
          ?references.find(asset=>asset.id===slot.id)?.description||''
          :slot.kind==='scene'
            ?sceneReferences.find(reference=>reference.id===slot.id)?.note||''
            :'用户明确选择的历史图片版本，仅辅助本次修改。',
        kind:slot.kind==='previous'?'previous_version':slot.kind,
      })),
        ...(targetId ? {current_design: withoutProjectScaleLock(targets[0].prompt)} : {})};
    const guide=await fs.readFile(path.join(runtime.options.resourcesDir||path.resolve('resources'),'frame','content','asset-stage','references','atmosphere.md'),'utf8');
    const deliveryInstruction=contactSheetInstruction(contactSheet);
    const prompt = `${await projectWorldModelGuidance(runtime)}\n\n${guide}\n\n${deliveryInstruction}\n\n本次请求数量：${count} 张。\n创作资料：\n${JSON.stringify(request)}`;
    const core = runtime.options.core;
    const run = core.runFrame || (planningImages.length ? core.runConversation : core.runProduction);
    ensure(run, '当前模型连接不能读取参考图片，请配置支持图片的模型');
    currentProject();
    const evidence=await projectSkillEvidence(runtime,project,project.script+'\n氛围 光影 空间 色彩 '+notes);
    const raw = (await run.call(core, runtime.projectRoot(project.id), evidenceAttachmentContext(evidence.context,planningImages.length)+prompt, schema(references.map(asset => asset.id),count), {images:[...planningImages,...evidence.images],stage:"氛围图",executionContext:{projectId:project.id,stage:"氛围图"}})).text;
    const receiptId=runtime.uid();
    const receipt={projectId: project.id, kind: 'atmosphere-plan', assetIds: targets.map(asset => asset.id), sourcePrompts:targets.map(asset=>({assetId:asset.id,prompt:asset.prompt})), raw, createdAt: runtime.timestamp()};
    runtime.store.put('frame-content-candidate', receiptId, receipt);
    const plans = readPlans(raw);
    const appliedPlans=plans.filter((_plan,index)=>index<count);
    runtime.store.put('frame-content-candidate', receiptId, {...receipt,plans,appliedPlanIndices:[],deferredPlanIndices:plans.flatMap((_plan,index)=>index>=count?[index]:[]),...(plans.length>count?{diagnostic:`模型返回 ${plans.length} 个方案，本次仅应用请求的 ${count} 个，其余完整保留。`}:{})});
    for(const plan of appliedPlans){
      plan.referenceIds=includeContactSheetReferenceAssets(plan,references);
      if(!references.length)plan.referenceIds=[];
      if(!imageSlots.length)plan.prompt=plan.prompt.replace(/@图片\s*\d+/gu,'参考资产');
      ensure(plan.referenceIds.every(id=>references.some(reference=>reference.id===id)),`氛围图方案引用了未选中的资产图片（或本次没有可用采用图）：${plan.referenceIds.filter(id=>!references.some(reference=>reference.id===id)).join('、')}，完整候选已保留，请重新选择或设计`);
      ensure(new Set(plan.referenceIds).size<=FRAME_PRODUCT_CAPACITY.referenceSelectionItems,`单张氛围图最多选择 ${FRAME_PRODUCT_CAPACITY.referenceSelectionItems} 个参考资产，完整方案已保留，请调整参考后重试`);
    }
    for(const [filename,hash] of sourceHashes){
      const verified=await promptFileHash(filename).catch(()=>undefined);
      ensure(verified===hash,'设计期间参考图片内容已变化，候选已保留，请按当前图片重新设计');
    }
    currentProject();
    const updates:Array<{asset:ProductionAsset;references:NonNullable<NonNullable<ProductionProject['frame']>['assetReferences']>[string]}> = [];
    for (const [index, plan] of appliedPlans.entries()) {
      const previous = targets[index];
      const asset: ProductionAsset = previous ? {...previous} : {id: runtime.uid(), kind: 'scene', purpose: 'atmosphere', sourceEpisodeId: project.id, name: '', description: '', prompt: '', revisions: []};
      asset.name = plan.name; asset.description = plan.description;
      asset.frameLayout = 'single';
      const selected = plan.referenceIds.filter(id => references.some(item => item.id === id));
      const assetRevisionIds=Object.fromEntries(selected.map(id=>{
        const reference=references.find(item=>item.id===id);
        ensure(reference, '氛围图参考资产已失效，请重新选择资产图片');
        const revisionId=selectedRevisionId(reference);
        ensure(revisionId, '氛围图参考资产缺少当前有效图片，请重新采用该资产版本');
        return [id,revisionId];
      }));
      const sceneReferenceIds=sceneReferences.filter((_reference,index)=>!!sceneReferenceImages[index]).map(reference=>reference.id);
      const assetReferences = {assetIds: [...new Set(selected)],assetRevisionIds,...(sceneReferenceIds.length?{creativeReferenceIds:sceneReferenceIds}:{}),notes};
      const selectedAssetImages=selected.map(id=>assetImages[references.findIndex(reference=>reference.id===id)]);
      const selectedSceneImages=sceneReferenceImages.filter((image):image is string=>Boolean(image));
      const actualImages=[...new Set([...(targetId?ownImages:[]),...selectedSceneImages,...selectedAssetImages])];
      ensure(actualImages.length<=FRAME_PRODUCT_CAPACITY.referenceSelectionItems,`单张氛围图参考图片最多 ${FRAME_PRODUCT_CAPACITY.referenceSelectionItems} 张，完整方案已保留，请调整参考后重试`);
      const gridPrompt=withoutProjectScaleLock(plan.prompt).replace(/@图片\s*(\d+)/gu,(_match,number)=>{
        const sourceImage=imageSlots[Number(number)-1]?.fullPath;
        const imageIndex=sourceImage?actualImages.indexOf(sourceImage):-1;
        ensure(imageIndex>=0,`氛围图提示词引用了未选用的图片 ${number}，候选已保留，请重新设计`);
        return `@图片${imageIndex+1}`;
      });
      const roleLines=selected.map(id=>{
        const reference=references.find(item=>item.id===id)!;
        const sourceImage=imageSlots.find(slot=>slot.id===id)?.fullPath;
        const imageIndex=sourceImage?actualImages.indexOf(sourceImage)+1:-1;
        const lock=plan.characterLocks?.find(item=>item.assetId===id);
        const identity=lock?.identityAnchor||reference.description||reference.name;
        const forbidden=lock?.forbiddenAdditions||'不得按物种常识补画参考图没有的手掌、手指、手臂、额外肢体、服装、武器或其他人类化结构';
        const movement=lock?.movement.trim();
        return imageIndex>0?`@图片${imageIndex}「${reference.name}」：${identity}${movement?`；表演与移动：${movement}`:''}；结构限制：${forbidden}`:'';
      }).filter(Boolean);
      const sceneLines=sceneReferences.flatMap((reference,index)=>{
        const image=sceneReferenceImages[index];
        const imageIndex=image?actualImages.indexOf(image)+1:-1;
        return imageIndex>0?[`场景「${reference.name}」的视觉参考见@图片${imageIndex}。`]:[];
      }).filter(Boolean);
      const formatRule=`16:9宽银幕联系表，${contactSheet.columns}列×${contactSheet.rows}行，共${contactSheet.panels}格，按从左到右、从上到下编号。每格都是16:9宽银幕构图，格间只用细窄分隔线，只显示数字编号，不绘制标题、对白、角色卡、色卡或说明文字。`;
      asset.prompt=[
        formatRule,
        `剧本原文（唯一剧情依据，只作创作依据，不绘制这段文字）：\n${project.script.trim()}`,
        ...(roleLines.length?[`角色描述（只用于造型，不绘制这段文字）：\n${roleLines.join('\n')}`]:[]),
        ...(sceneLines.length?[`场景参考图（直接作为视觉参考，不绘制说明文字）：\n${sceneLines.join('\n')}`]:[]),
        `分镜画面：\n${removeDuplicatePromptSentences(gridPrompt)}`,
      ].filter(Boolean).join('\n\n');
      const hashes=actualImages.map(filename=>sourceHashes.get(filename)!);
      const revisionIds=[...(ownRevision?[ownRevision.id]:[]),...selected.map(id=>assetRevisionIds[id])];
      const referenceLabels=[
        ...(ownRevision?[{kind:'base' as const,name:targets[0].name,version:ownRevision.number,imageIndex:actualImages.indexOf(ownImages[0])+1}]:[]),
        ...sceneReferences.flatMap((reference,index)=>sceneReferenceImages[index]?[{kind:'scene' as const,name:reference.name,imageIndex:actualImages.indexOf(sceneReferenceImages[index]!)+1}]:[]),
        ...selected.map(id=>{
          const index=references.findIndex(item=>item.id===id),reference=references[index];
          return {kind:'role' as const,name:reference.name,version:reference.revisions.find(revision=>revision.id===assetRevisionIds[id])?.number,imageIndex:actualImages.indexOf(assetImages[index])+1};
        }),
      ];
      asset.promptPlan={fingerprint:frameHash([hashes,revisionIds,sceneReferenceIds]),prompt:asset.prompt,imageBasis:{revisionId:ownRevision?.id,explicitRevision:!!ownRevision,hashes,inputs:{inputImagePaths:actualImages,revisionIds,assetIds:selected,creativeIds:sceneReferenceIds,creativePoolIds:sceneReferenceIds,creativeReferences:frameCreativeReferenceSnapshots(project,sceneReferenceIds),notes,referenceLabels,
        ...(skippedSceneReferenceNames.length?{skippedSceneReferenceNames}:{})}}};
      const fullImages=[...new Set([...(targetId?ownImages:[]),...sceneReferenceImages.filter((image):image is string=>Boolean(image)),...assetImages])];
      if(project.skillSnapshotPath&&JSON.stringify(actualImages)===JSON.stringify(fullImages)&&await promptGuidanceHash(runtime.options.resourcesDir,'image')===guidanceHash){
        asset.promptCompilation={fingerprint:await promptFingerprint(project,request.skill,withProjectScaleLock(withOriginalityBoundary(`${asset.prompt}\n${notes}\n`,asset.kind),project.projectFramework),actualImages,'image',promptTarget(asset)),prompt:asset.prompt,guidanceHash};
      }else{
        delete asset.promptCompilation;
      }
      updates.push({asset,references:assetReferences});
    }
    const current=currentProject();
    current.frame!.assetReferences||={};
    for(const {asset,references} of updates){
      const existing=current.assets.find(item=>item.id===asset.id);
      if(existing){
        const {name,description,frameLayout,prompt,promptPlan,promptCompilation}=asset;
        Object.assign(existing,{name,description,frameLayout,prompt,promptPlan,promptCompilation});
      }else current.assets.push(asset);
      current.frame!.assetReferences[asset.id]=references;
    }
    const ids=updates.map(({asset})=>asset.id);
    const saved=runtime.saveProject(current);
    runtime.store.put('frame-content-candidate',receiptId,{...receipt,plans,appliedPlanIndices:appliedPlans.map((_plan,index)=>index),deferredPlanIndices:plans.flatMap((_plan,index)=>index>=count?[index]:[]),resultAssetIds:ids,...(plans.length>count?{diagnostic:`模型返回 ${plans.length} 个方案，本次仅应用请求的 ${count} 个，其余完整保留。`}:{})});
    return {project: saved, assetIds: ids};
  } finally {work.delete(scope); runtime.closeStoreWhenIdle(); runtime.options.emit();}
}
