import {ensure} from '../core/files';
import {record,text} from './validation';
import type {ProductionBrainAction,ProductionBrainArtifactKind,ProductionBrainDecision,ProductionBrainState} from '../../shared/production-brain';
import {productionBrainArtifacts,type BrainArtifactPort} from './brain-artifacts';

const artifactKinds:ProductionBrainArtifactKind[]=['framework','story','shots','asset','program','video','edit'];
const actionStatuses=new Set<ProductionBrainAction['status']>(['pending','in_progress','blocked','completed']);
export interface ProductionBrainPort extends BrainArtifactPort {
  readState(projectId: string, episodeId?: string): ProductionBrainState | undefined;
  saveState(state: ProductionBrainState): void;
  transaction<T>(operation: () => T): T;
  timestamp(): string;
}

function artifacts(runtime:BrainArtifactPort,projectId:string,episodeId?:string) {
  return productionBrainArtifacts({getProject:runtime.getProject,groupProjectIds:runtime.groupProjectIds,artifactRecords:runtime.artifactRecords},projectId,episodeId);
}

function stringIds(value:unknown,label:string,maximum=500):string[] {
  ensure(Array.isArray(value)&&value.length<=maximum,`${label}格式无效`);
  return [...new Set(value.map(item=>text(item,label,100)))];
}

function cleanDecisions(value:unknown,now:string):ProductionBrainDecision[] {
  ensure(Array.isArray(value)&&value.length<=40,'制作决定格式无效');
  const decisions=value.map(raw=>{
    const item=record(raw);
    return {
      id:text(item.id,'制作决定 ID',100),
      summary:text(item.summary,'制作决定',3000),
      evidenceIds:stringIds(item.evidenceIds??[],'制作决定依据',50),
      createdAt:typeof item.createdAt==='string'&&item.createdAt?item.createdAt:now,
    };
  });
  ensure(new Set(decisions.map(item=>item.id)).size===decisions.length,'制作决定 ID 不能重复');
  return decisions;
}

function cleanActions(value:unknown):ProductionBrainAction[] {
  ensure(Array.isArray(value)&&value.length<=20,'制作下一步格式无效');
  const actions=value.map(raw=>{
    const item=record(raw),artifactKind=String(item.artifactKind);
    ensure(artifactKinds.includes(artifactKind as ProductionBrainArtifactKind),'制作下一步产物类型无效');
    ensure(actionStatuses.has(item.status as ProductionBrainAction['status']),'制作下一步状态无效');
    return {
      id:text(item.id,'制作下一步 ID',100),
      label:text(item.label,'制作下一步',500),
      artifactKind:artifactKind as ProductionBrainArtifactKind,
      ...(typeof item.artifactId==='string'&&item.artifactId.trim()?{artifactId:text(item.artifactId,'制作下一步对象 ID',100)}:{}),
      status:item.status as ProductionBrainAction['status'],
    };
  });
  ensure(new Set(actions.map(item=>item.id)).size===actions.length,'制作下一步 ID 不能重复');
  ensure(actions.filter(item=>item.status==='in_progress').length<=1,'制作下一步最多一项正在进行');
  return actions;
}

export function readProductionBrain(runtime:ProductionBrainPort,projectId:string,episodeId?:string):ProductionBrainState {
  const project=runtime.getProject(projectId);
  ensure(!project.archivedAt,'项目已在回收站');
  if(episodeId){
    ensure(runtime.groupProjectIds(projectId).includes(episodeId),'分集不属于当前项目');
    ensure(!runtime.getProject(episodeId).archivedAt,'分集已在回收站');
  }
  const existing=runtime.readState(projectId,episodeId);
  if(existing){
    const index=artifacts(runtime,projectId,episodeId);
    const missingArtifactIds=[...existing.relevantArtifactIds,...existing.excludedArtifactIds].filter(id=>!index.has(id));
    const missingEvidenceIds=[...new Set(existing.decisions.flatMap(decision=>decision.evidenceIds).filter(id=>!index.has(id)))];
    const invalidActionIds=existing.nextActions.filter(action=>{
      if(!action.artifactId)return action.status==='completed';
      const artifact=index.get(action.artifactId);
      return !artifact||!artifact.kinds.has(action.artifactKind)||(action.status==='completed'&&!artifact.completedKinds.has(action.artifactKind));
    }).map(action=>action.id);
    const {reconciliation:previous,...state}=existing;
    return missingArtifactIds.length||missingEvidenceIds.length||invalidActionIds.length?{...state,reconciliation:{missingArtifactIds,missingEvidenceIds,invalidActionIds}}:state;
  }
  return {
    schemaVersion:1,
    revision:0,
    projectId,
    ...(episodeId?{episodeId}:{}),
    goal:project.brief||project.title,
    activeIntent:'',
    decisions:[],
    relevantArtifactIds:[],
    excludedArtifactIds:[],
    nextActions:[],
    unresolved:[],
    updatedAt:'',
  };
}

export function saveProductionBrain(
  runtime:ProductionBrainPort,
  input:Record<string,unknown>,
):ProductionBrainState {
  const projectId=text(input.projectId,'项目 ID',100);
  const episodeId=typeof input.episodeId==='string'&&input.episodeId.trim()?text(input.episodeId,'分集 ID',100):undefined;
  return runtime.transaction(()=>{
    const current=readProductionBrain(runtime,projectId,episodeId);
    ensure(Number(input.expectedRevision)===current.revision,'制作大脑已被更新，请先重新读取');
    const now=runtime.timestamp();
    const relevantArtifactIds=stringIds(input.relevantArtifactIds??[],'相关产物');
    const excludedArtifactIds=stringIds(input.excludedArtifactIds??[],'排除产物');
    ensure(!relevantArtifactIds.some(id=>excludedArtifactIds.includes(id)),'同一产物不能同时列为相关和排除');
    const unresolved=input.unresolved??[];
    ensure(Array.isArray(unresolved)&&unresolved.length<=30,'未决问题格式无效');
    const next:ProductionBrainState={
      schemaVersion:1,
      revision:current.revision+1,
      projectId,
      ...(episodeId?{episodeId}:{}),
      goal:text(input.goal,'制作目标',100000),
      activeIntent:text(input.activeIntent,'当前意图',100000),
      decisions:cleanDecisions(input.decisions??[],now),
      relevantArtifactIds,
      excludedArtifactIds,
      nextActions:cleanActions(input.nextActions??[]),
      unresolved:unresolved.map(item=>text(item,'未决问题',2000)),
      updatedAt:now,
    };
    const index=artifacts(runtime,projectId,episodeId);
    for(const id of [...relevantArtifactIds,...excludedArtifactIds])ensure(index.has(id),`产物不存在或不属于当前项目范围：${id}`);
    for(const decision of next.decisions)for(const id of decision.evidenceIds)ensure(index.has(id),`制作决定依据不存在或不属于当前项目范围：${id}`);
    for(const action of next.nextActions){
      ensure(action.status!=='completed'||!!action.artifactId,'已完成动作必须引用实际产物');
      if(!action.artifactId)continue;
      const artifact=index.get(action.artifactId);
      ensure(artifact&&artifact.kinds.has(action.artifactKind),`动作产物不存在、类型不符或不属于当前项目范围：${action.artifactId}`);
      ensure(action.status!=='completed'||artifact.completedKinds.has(action.artifactKind),'动作引用的产物尚未完成，不能标为已完成');
    }
    runtime.saveState(next);
    return next;
  });
}
