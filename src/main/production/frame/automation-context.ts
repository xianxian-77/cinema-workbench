import {AsyncLocalStorage} from 'node:async_hooks';

const automationContext=new AsyncLocalStorage<{projectId:string;runId?:string}>();
const controllerOwners=new WeakMap<AbortController,{projectId:string;runId:string}>();

export function hasFrameAutomationContext(projectId:string):boolean {
  return automationContext.getStore()?.projectId===projectId;
}

export function frameAutomationRunId(projectId:string):string|undefined {
  const context=automationContext.getStore();
  return context?.projectId===projectId?context.runId:undefined;
}

export function withFrameAutomationContext<T>(projectId:string,work:()=>T,runId?:string):T {
  return automationContext.run({projectId,runId},work);
}

export function rememberFrameAutomationController(projectId:string,controller:AbortController):void {
  const runId=frameAutomationRunId(projectId);
  if(runId)controllerOwners.set(controller,{projectId,runId});
}

export function frameAutomationOwnsController(projectId:string,runId:string,controller:AbortController|undefined):boolean {
  const owner=controller&&controllerOwners.get(controller);
  return owner?.projectId===projectId&&owner.runId===runId;
}
