import {handleProjectAction as dispatchProject, type ProjectActionPort} from '../../src/main/production/handlers/project';
import type {ProductionRuntime} from '../../src/main/production/contracts';
import {handleFrameContentAction} from '../../src/main/production/frame/content';
import {syncProjectEvidence} from '../../src/main/production/evidence';
import {purgeProject} from '../../src/main/production/project-purge';
import {saveScript, importScript, generateScript} from '../../src/main/production/script-pipeline';
import {skillBindingReader} from '../../src/main/production/skill-binding-validation';
import {frameProjectWorkPrefix} from '../../src/shared/frame-production';
import type {TrainingJob} from '../../src/shared/types';

export function handleProjectAction(action: string, input: Record<string,unknown>, runtime: ProductionRuntime) {
  const {store,root,uid,timestamp,options,getProject,saveProject,projectRoot,isClosed,closeStoreWhenIdle} = runtime;
  const port: ProjectActionPort = {
    store,root,uid,timestamp,getProject,saveProject,projectRoot,closeStoreWhenIdle,
    settings:runtime.settings,normalizeProject:runtime.normalizeProject,busyProjects:runtime.busyProjects,emit:options.emit,
    hasScopedWork:id=>[...(runtime.busyScopes||[])].some(scope=>scope.startsWith(frameProjectWorkPrefix(id))),
    getTrainingJob:async id=>await options.core.call('jobs.get',{id}) as TrainingJob,
    syncEvidence:(project,job)=>syncProjectEvidence(runtime,project,job),
    initialization:{root,uid,timestamp,getProject,saveProject,isClosed,closeStoreWhenIdle,active:runtime.active,
      skills:skillBindingReader(options.core),importScript:input=>importScript(runtime,input),generateScript:input=>generateScript(runtime,input)},
    workbench:runtime,taskCenter:runtime,
    purge:project=>purgeProject({store,root,projectRoot,uid,emit:options.emit},project),
    saveScript:input=>saveScript(runtime,input),
    frameScript:(action,input)=>handleFrameContentAction(action,input,runtime),
  };
  return dispatchProject(action,input,port);
}
