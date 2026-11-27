import type {FrameState} from '../../shared/frame-types';
import type {FrameStoryWorkspace} from '../../shared/frame-story';
import type {ProductionProjectActivity,ProductionProjectDetail,ProductionWorkbenchState} from '../../shared/production-types';
import {ResourceCache} from '../app/task-cache';
import {call} from './shared';

const workbenchReads = new Map<string, Promise<ProductionWorkbenchState>>();
const workbenchActivityReads = new Map<string, Promise<ProductionProjectActivity>>();
export function readWorkbench(selectedProjectId: string) {
  const pending = workbenchReads.get(selectedProjectId);
  if (pending) return pending;
  const operation = (async()=>{
    const [shell,detail]=await Promise.all([
      call('workbench.shell',{selectedProjectId:selectedProjectId||undefined}),
      selectedProjectId?call('workbench.project',{projectId:selectedProjectId}):Promise.resolve({selectedProject:null,tasks:[],batches:[]} as ProductionProjectDetail),
    ]);
    return {...shell,selectedProject:detail.selectedProject,tasks:detail.tasks,batches:detail.batches,...(detail.selectionError?{selectionError:detail.selectionError}:{})};
  })().finally(() => {
    if (workbenchReads.get(selectedProjectId) === operation) workbenchReads.delete(selectedProjectId);
  });
  workbenchReads.set(selectedProjectId, operation);
  return operation;
}

export function readWorkbenchActivity(projectId: string) {
  const pending = workbenchActivityReads.get(projectId);
  if (pending) return pending;
  const operation = call('workbench.projectActivity',{projectId}).finally(() => {
    if (workbenchActivityReads.get(projectId) === operation) workbenchActivityReads.delete(projectId);
  });
  workbenchActivityReads.set(projectId, operation);
  return operation;
}

const frames = new Map<string, ResourceCache<FrameState>>();
function pruneFrames(protectedId?: string) {
  for (const [id, cache] of frames) {
    if (frames.size <= 8) break;
    if (id !== protectedId && !cache.isRetained()) frames.delete(id);
  }
}
export function frameResource(projectId: string) {
  let cache = frames.get(projectId);
  if (!cache) {
    cache = new ResourceCache(() => call('frame.state', {projectId}));
  }
  frames.delete(projectId);
  frames.set(projectId, cache);
  pruneFrames(projectId);
  return cache;
}
export function releaseFrameResource(projectId: string, resource: ResourceCache<FrameState>) {
  if (frames.get(projectId) === resource) pruneFrames();
}

const stories = new Map<string, ResourceCache<FrameStoryWorkspace>>();
export function storyResource(projectId:string) {
  let resource=stories.get(projectId);
  if(!resource){resource=new ResourceCache(()=>call('frame.story.read',{projectId}));stories.set(projectId,resource);}
  for(const [id,entry] of stories)if(stories.size>8&&id!==projectId&&!entry.isRetained())stories.delete(id);
  return resource;
}
