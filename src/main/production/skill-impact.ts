import {readFile} from 'node:fs/promises';
import path from 'node:path';
import type {ProductionTask} from '../../shared/production-types';
import type {ProductionOptions,ProductionRuntime} from './contracts';
import type {Store} from '../core/store';
import {projectSkillApplicationInstructions,projectSkillBinding} from './skill-context';
import {promptHash} from './prompt-compilation';
import {groupProjectIds} from './episodes';
import {ensure} from '../core/files';
import {frameStageSignatures,getFrameProgram} from './frame/state';

export interface SkillImpactRow {id:string;name:string;status:'current'|'review'|'unknown'|'missing';detail:string;}
export interface SkillImpact {binding:string;skillVersion?:string;assets:SkillImpactRow[];stages:Array<{name:string;detail:string}>;}
type SkillImpactPort=Pick<ProductionRuntime,'getProject'|'assetOf'|'resolveAsset'|'projectRoot'> & {store:Pick<Store,'get'|'list'|'query'>};
type SkillCompatibilityPort=SkillImpactPort & Pick<ProductionRuntime,'timestamp'> & {
 store:Pick<Store,'put'>;options:Pick<ProductionOptions,'resourcesDir'> & {core:Pick<ProductionOptions['core'],'runFrame'|'runConversation'>};
};
async function assetContext(runtime:Pick<ProductionRuntime,'getProject'|'assetOf'|'resolveAsset'|'projectRoot'>,projectId:string,assetId:string){
 const project=runtime.getProject(projectId),asset=runtime.assetOf(project,assetId),revision=asset.revisions.find(row=>row.id===asset.adoptedRevisionId);
 ensure(revision,'尚未采用图片');const file=(await runtime.resolveAsset(project.id,revision.imagePath)).filename;
 const rules=await projectSkillApplicationInstructions(runtime,project,asset.kind);
 const key=promptHash(JSON.stringify([projectSkillBinding(project),promptHash(rules),project.script,asset.name,asset.description,asset.prompt,asset.frameLayout,revision.id,promptHash(await readFile(file))]));
 return {project,asset,revision,file,rules,key};
}
export async function skillImpact(runtime:SkillImpactPort,projectId:string):Promise<SkillImpact>{
 const project=runtime.getProject(projectId),group=new Set(groupProjectIds(runtime.store,project.id));
 const tasks=runtime.store.list<ProductionTask>('task').filter(task=>group.has(task.projectId)&&task.kind==='image'&&task.status==='completed');
 const assets:SkillImpactRow[]=[];
 for(const asset of project.assets){
  if(!asset.adoptedRevisionId)continue;
  try{
   const context=await assetContext(runtime,project.id,asset.id),check=runtime.store.get<{compatible:boolean;detail:string}>('asset-skill-compatibility',context.key);
   const rulesHash=promptHash(context.rules);
   let task:ProductionTask|undefined;
   for(const row of tasks.filter(row=>row.targetId===asset.id&&row.filePath).reverse())try{if((await runtime.resolveAsset(row.projectId,row.filePath!)).filename===context.file){task=row;break;}}catch{}
   const current=task?.skillApplication?.rulesHash===rulesHash&&task.skillApplication?.skillHash===project.skillHash&&task.sourcePrompt===asset.prompt;
   assets.push({id:asset.id,name:asset.name,status:check?(check.compatible?'current':'review'):current?'current':task?'review':'unknown',detail:check?`当前版本视觉检查：${check.compatible?'可复用':'需修订'}；${check.detail}`:current?'生成来源与当前规则一致；尚不代表视觉效果通过。':task?'使用了历史规则或提示词；保留原图，检查兼容性后决定是否复用。':'历史生成来源未记录；保留原图，需核对实际画面，不能推断使用了当前 Skill。'});
  }catch{assets.push({id:asset.id,name:asset.name,status:'missing',detail:'已采用文件不可读，需恢复文件。'});}
 }
 const program=getFrameProgram(project),signatures=frameStageSignatures(project);
 return {binding:projectSkillBinding(project),skillVersion:project.skillVersion,assets,stages:[
  {name:'剧本与镜头',detail:'旧正文与镜头保留。重新核对新规则与表演要求，不自动改写剧情。'},
  {name:'视频提示词',detail:program?(program.inputSignature===signatures.assets?'当前方案的上游输入一致；已应用规则与效果验证分别记录。':'旧方案的上游依据已变化，需按当前资产与规则编写新版本。'):'尚无视频方案。'},
  {name:'视频与剪辑',detail:'保留历史媒体。只有输入签名仍一致的视频可作为当前产物，更新素材后重新核对剪辑。'}]};
}
export async function checkAssetCompatibility(runtime:SkillCompatibilityPort,input:Record<string,unknown>){
 const context=await assetContext(runtime,String(input.projectId),String(input.assetId));ensure(context.rules,'请先绑定项目 Skill');
 const core=runtime.options.core,run=core.runFrame||core.runConversation;ensure(run,'当前模型不能读取图片');
  const guide=await readFile(path.join(runtime.options.resourcesDir||path.resolve('resources'),'production','references','skill-impact.md'),'utf8');
  const raw=(await run.call(core,runtime.projectRoot(context.project.id),`${guide}\n\n完整 Skill：\n${context.rules}\n项目原稿：${context.project.script}\n资产：${JSON.stringify({name:context.asset.name,description:context.asset.description,purpose:context.asset.purpose,layout:context.asset.frameLayout})}`,{type:'object',properties:{compatible:{type:'boolean'},detail:{type:'string'}},required:['compatible','detail'],additionalProperties:false},{images:[context.file],executionContext:{projectId:context.project.id,stage:"Skill 资产兼容性",identity:context.asset.id}})).text;
 const result=JSON.parse(raw);ensure(typeof result.compatible==='boolean'&&typeof result.detail==='string'&&result.detail.trim(),'兼容检查没有返回有效依据');
 const fresh=await assetContext(runtime,context.project.id,context.asset.id);ensure(fresh.key===context.key,'检查期间规则或资产已变化，结果不能用于当前版本');
 runtime.store.put('asset-skill-compatibility',context.key,{projectId:context.project.id,assetId:context.asset.id,...result,checkedAt:runtime.timestamp()});return skillImpact(runtime,context.project.id);
}
