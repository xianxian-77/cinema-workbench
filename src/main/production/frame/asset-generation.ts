import {createTaskRepository} from '../repositories';
import {UNHANDLED,type ProductionRuntime} from '../contracts';
import type {ProductionQueue} from '../queue';
import type {ProductionSettings} from '../../../shared/production-types';
import {ensure} from '../../core/files';
import {groupProjectIds} from '../episodes';
import {inheritProjectCreativeReferences} from './reference-inputs';
import {imageServiceConfigured} from '../../../shared/image-settings';

export type FrameAssetGenerationPort = Pick<ProductionRuntime,'getProject'|'assetOf'|'saveProject'|'withSubmissionLock'> & {
  store: Parameters<typeof createTaskRepository>[0];
  queue: Pick<ProductionQueue,'getBatch'>;
  settings: Pick<ProductionSettings,'image'>;
  planAsset(input:Record<string,unknown>):Promise<unknown>;
  generateAsset(input:Record<string,unknown>):Promise<unknown>;
};

/** Workboard generation requires a plan matching the current inputs. */
export async function handleFrameAssetGeneration(action:string,input:Record<string,unknown>,runtime:FrameAssetGenerationPort):Promise<unknown|typeof UNHANDLED> {
  if(action!=='frame.asset.generate')return UNHANDLED;
  const initial=runtime.getProject(input.projectId),target=runtime.assetOf(initial,input.assetId);
  return runtime.withSubmissionLock(`frame-asset-plan:${initial.id}:${target.id}`,async()=>{
    const project=runtime.getProject(initial.id),asset=runtime.assetOf(project,target.id);
    ensure(!project.archivedAt,'请先恢复项目');
    if(asset.purpose==='atmosphere')ensure(asset.sourceEpisodeId===project.id,'请在氛围图所属分集生成');
    if(input.batchId)ensure(runtime.queue.getBatch(input.batchId).status!=='cancelled','批量任务已取消');
    const group=new Set(groupProjectIds(runtime.store,project.id));
    const pending=createTaskRepository(runtime.store).blocking([...group],'image',asset.id)[0];
    if(pending)return pending;
    ensure(imageServiceConfigured(runtime.settings.image), '请先配置图片生成服务');
    if(inheritProjectCreativeReferences(project,asset))runtime.saveProject(project);
    const savedPrompt=project.promptRevisions?.findLast(revision=>revision.targetKind==='asset'&&revision.targetId===asset.id&&revision.adopted);
    const manuallySaved=!asset.promptPlan&&savedPrompt?.prompt===asset.prompt;
    if(input.reroll!==true&&!manuallySaved&&asset.purpose!=='atmosphere'&&(asset.kind==='character'||asset.frameLayout!=='single'||!asset.prompt.trim()||asset.promptPlan)) await runtime.planAsset(input);
    return runtime.generateAsset(input);
  });
}
