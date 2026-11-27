import {ensure} from '../core/files';
import {normalizeFrameContentSettings} from './frame/content-validation';
import {checkedStoryInput} from '../../shared/script-input';
import type {ProductionRuntime} from './contracts';
import {frameCreativeReferenceSnapshots,frameProjectCreativeReferences} from '../../shared/frame-references';
import type {ProductionProject} from '../../shared/production-types';

export function setFrameScript(project:ProductionProject,value:unknown,title?:string):void {
  ensure(project.frame&&!project.archivedAt,'请先打开制作项目');
  const script=checkedStoryInput(value);
  ensure(script,'请填写剧本正文');
  if(project.script!==script)delete project.frame.characterExtractionWarnings;
  project.script=script;
  if(title)project.title=title;
  const basis=project.frame.completedReferenceBasis;
  if(basis)basis.scriptReferences=frameCreativeReferenceSnapshots(project,frameProjectCreativeReferences(project).map(reference=>reference.id));
  project.scriptRevisions=[];
}

/** Desktop-only current-script editing. Does not start production. */
export function updateWorkspaceScript(action:string,input:Record<string,unknown>,runtime:Pick<ProductionRuntime,'getProject'|'saveProject'>){
 const project=runtime.getProject(input.projectId),state=project.frame;
 ensure(state&&!project.archivedAt,'请先打开制作项目');
 if(input.expectedText!==undefined)ensure(project.script===input.expectedText,'剧本已在其他位置更新，请刷新后核对；未覆盖现有正文');
 ensure(action==='frame.script.draft','剧本版本操作已移除');
  const inherited=state.scriptSettings;
  const settings=input.timing&&typeof input.timing==='object'
    ?normalizeFrameContentSettings({...input.timing,count:1},'script',inherited)
    :inherited;
  setFrameScript(project,input.text);
  state.scriptSettings=structuredClone(settings);
 return runtime.saveProject(project);
}
