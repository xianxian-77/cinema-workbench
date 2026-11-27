import type {ProductionProject} from './production-types';
import type {FrameProjectState,FrameVideoProgram,FrameVideoSegment} from './frame-types';
import type {FrameProductionRoute} from './frame-previs';
import {frameSelectedProgram} from './frame-program';

export function setSelectedRouteProgram(frame:FrameProjectState,route:FrameProductionRoute,program?:FrameVideoProgram):void {
  const previous=frame.programs.find(item=>item.id===frame.selectedProgramId);
  const selections=frame.lastProgramByRoute??={};
  if(previous)selections[previous.route||'direct']=previous.id;
  frame.productionRoute=route;
  if(program){
    selections[route]=program.id;
    frame.selectedProgramId=program.id;
  }else{
    delete selections[route];
    delete frame.selectedProgramId;
  }
}

export function frameProgramRoute(project:ProductionProject):FrameProductionRoute {
  const program=frameSelectedProgram(project);
  const route=project.frame?.productionRoute || program?.route;
  return route==='previs'?'previs':'direct';
}

export function frameSegmentRoute(project:ProductionProject,segment?:FrameVideoSegment):FrameProductionRoute {
  if(segment?.route==='previs')return 'previs';
  if(segment?.route==='direct')return 'direct';
  return frameProgramRoute(project);
}

export function frameReferenceMode(project:ProductionProject,segment?:FrameVideoSegment):'images'|'previs' {
  const route=frameSegmentRoute(project,segment);
  return route==='direct'?'images':route;
}

/** Remove the retired board route from project state when older records are loaded. */
export function removeLegacyStoryboardState(project:ProductionProject,inheritedRetiredIds:ReadonlySet<string>=new Set()):boolean {
  let changed=false;
  const retired=new Set([...inheritedRetiredIds,...project.assets.filter(asset=>(asset as {purpose?:string}).purpose==='storyboard').map(asset=>asset.id)]);
  if(project.assets.some(asset=>retired.has(asset.id))){
    project.assets=project.assets.filter(asset=>!retired.has(asset.id));
    changed=true;
  }
  if(project.frame?.assetReferences){
    for(const id of retired)if(id in project.frame.assetReferences){delete project.frame.assetReferences[id];changed=true;}
  }
  for(const program of project.frame?.programs||[]){
    if((program.route as string|undefined)==='storyboard'){
      program.route='direct';
      if(project.frame)project.frame.productionRoute='direct';
      changed=true;
    }
    for(const segment of program.segments){
      if((segment.route as string|undefined)==='storyboard'){segment.route='direct';changed=true;}
    }
  }
  if((project.frame?.productionRoute as string|undefined)==='storyboard'){project.frame!.productionRoute='direct';changed=true;}
  if(project.frame&&'storyboardEnabled' in project.frame){delete (project.frame as Record<string,unknown>).storyboardEnabled;changed=true;}
  const planning=project.frame?.routePlanning as Record<string,unknown>|undefined;
  if(planning&&'storyboard' in planning){delete planning.storyboard;changed=true;}
  return changed;
}
