import {ensure} from '../core/files';
import {isProductionAction,type ProductionAction} from '../../shared/production-commands';
import type {ProductionProject} from '../../shared/production-types';
import {parseProductionPayload} from '../../shared/production-command-validation';

export interface ValidatedProductionRequest {action:ProductionAction;payload:Record<string,unknown>;}
export interface ProductionEntryContext {isClosed():boolean;getProject(id:unknown):ProductionProject;}

const idFields:Partial<Record<ProductionAction,readonly string[]>>={
  'tasks.pause':['id'],'tasks.resume':['id'],'tasks.cancel':['id'],'tasks.retry':['id'],'tasks.query':['id'],'tasks.events':['id'],'tasks.confirm':['id'],
  'frame.video.generate':['projectId','segmentId'],'frame.video.adopt':['projectId','segmentId','taskId'],
  'frame.video.captureReference':['projectId','segmentId','taskId'],
  'frame.asset.generate':['projectId','assetId'],
  'frame.automation.start':['projectId'],'frame.automation.pause':['projectId'],'frame.automation.resume':['projectId'],
  'skills.bind':['projectId','skillId'],'skills.bindMany':['projectId'],
};

/** Validate transport once, then adapt historical aliases before domain execution. */
export function enterProductionCommand(request:unknown,context:ProductionEntryContext):ValidatedProductionRequest {
  ensure(!context.isClosed(),'工作台已关闭');
  ensure(request&&typeof request==='object'&&!Array.isArray(request),'制作请求格式无效');
  const input=request as {action?:unknown;payload?:unknown};
  ensure(typeof input.action==='string'&&isProductionAction(input.action),`不支持的制作操作：${String(input.action)}`);
  const action=input.action;
  ensure(input.payload===undefined||input.payload&&typeof input.payload==='object'&&!Array.isArray(input.payload),'制作参数必须为对象');
  const payload=parseProductionPayload(action,input.payload||{}) as Record<string,unknown>;
  for(const field of idFields[action]||[])ensure(typeof payload[field]==='string'&&(payload[field] as string).trim().length>0&&(payload[field] as string).length<=1000,`${field} 无效`);
  const projectId=payload.projectId;
  if(typeof projectId==='string'&&(action.startsWith('automation.')||action==='scripts.generate')&&context.getProject(projectId).frame){
    ensure(!action.startsWith('automation.'),'FRAME 流程按段手动提交，暂不启用自动草稿');
    ensure(action!=='scripts.generate','请使用新版剧本与镜头工作区，以保留完整原稿和版本关系');
  }
  return {action,payload};
}
