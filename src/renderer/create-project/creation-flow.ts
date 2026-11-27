import type {ProductionProject} from '../../shared/production-types';
import type {Action} from '../production/shared';
import type {CreateProjectDraft, CreateProjectIntent} from './types';

/** Once creation succeeds, all following work belongs to that saved project. */
export async function createProjectWithContent(
  draft: CreateProjectDraft,
  intent: CreateProjectIntent,
  sourcePath: string | undefined,
  act: Action,
  onCreated: (project: ProductionProject) => Promise<boolean>,
  deferSetup=false,
): Promise<false | {project: ProductionProject; opened: boolean; updated?: ProductionProject; bindingIssue?:boolean}> {
  let project: ProductionProject | undefined = await act('projects.create', {
    title: draft.title, brief: draft.brief, styleGoal: draft.styleGoal,
    skillId: draft.skillId || undefined, aspectRatio: draft.aspectRatio,
    automationPolicy: {mode: 'manual', maxSubmissions: 500, maxRetries: 0},
    ...(deferSetup?{initialSetup:intent,initialScriptName:draft.importedScriptName}:{}),
    workflow: 'frame-v1',
    frameConfig: draft.frameConfig,
  });
  if (!project) return false;
  let bindingIssue=false;
  if(draft.skillBindings?.length){
    const bound=await act('skills.bindMany',{projectId:project.id,skills:draft.skillBindings});
    if(bound)project=bound;else bindingIssue=true;
  }
  const opened = await onCreated(project);
  if(bindingIssue)return {project,opened,bindingIssue};
  if(deferSetup)return {project,opened};
  let updated: ProductionProject | undefined;
  if (sourcePath) {
    updated = await act('frame.script.import', {projectId: project.id, path: sourcePath});
  } else {
    updated = await act('frame.script.draft', {projectId:project.id,text:draft.brief});
  }
  return {project, opened, updated};
}

/** The saved project is resumable at setup until its chosen route is ready. */
export async function finishProjectSetup(project:ProductionProject,width:number,height:number,policy:NonNullable<CreateProjectDraft['automationPolicy']>,act:Action) {
  const saved=await act('projects.update',{id:project.id,patch:{setupFormat:{width,height,policy}}});
  if(!saved)return false;
  const automatic=policy.mode==='draft-auto';
  if(!saved.script.trim()){
    const updated=await act('frame.script.draft',{projectId:saved.id,text:saved.brief});
    if(!updated)return false;
  }
  if(automatic&&!saved.frame?.automation){
    if(!await act('frame.automation.start',{projectId:saved.id,maxSubmissions:policy.maxSubmissions,maxRetries:policy.maxRetries}))return false;
  }
  return !!await act('projects.update',{id:saved.id,patch:{finishSetup:true}});
}
