import type {ProductionProject} from '../../../shared/production-types';
import {frameProjectCreativeReferences} from '../../../shared/frame-references';
import {projectSkillBinding} from '../skill-context';

export function projectContentInputs(project:ProductionProject,kind:string) {
  const state=project.frame!;
  return {
    script:project.script,title:project.title,brief:project.brief,
    settings:kind==='frame.script.breakdown'?state.breakdownSettings:state.scriptSettings,
    creativeSettings:state.creativeSettings,scriptNotes:state.scriptNotes,
    references:frameProjectCreativeReferences(project).map(reference=>({...reference})),
    framework:project.projectFramework,style:projectSkillBinding(project),
    formatVersionId:project.formatVersionId,canvasSize:project.canvasSize,
  };
}
