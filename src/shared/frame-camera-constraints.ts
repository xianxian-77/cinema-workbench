export * from '../../resources/frame/camera-constraints.mjs';
import {normalizeFrameCameraConstraints,type FrameCameraConstraints} from '../../resources/frame/camera-constraints.mjs';
import {authoredProgramRhythm} from '../../resources/frame/program-note-camera.mjs';
import type {ProductionProject} from './production-types';

function cameraSources(project:Pick<ProductionProject,'frame'>) {
  const frame=project.frame;
  const saved=frame?.scriptSettings??frame?.breakdownSettings;
  const adopted=[
    frame?.breakdownCandidates?.find(row=>row.id===frame.selectedBreakdownId)?.settings,
  ];
  return {saved,adopted,selected:saved??adopted[0]};
}

/** A saved (even empty) settings object is authoritative for the creative breakdown. */
export function projectCameraConstraints(project:Pick<ProductionProject,'frame'>) {
  const limits=normalizeFrameCameraConstraints(cameraSources(project).selected);
  if(limits.minSpecialShotPercent===0)delete limits.minSpecialShotPercent;
  return limits;
}

/** Production notes apply to this program only, after the upstream creative breakdown. */
export function programCameraConstraints(project:Pick<ProductionProject,'frame'>,programNotes:string):FrameCameraConstraints {
  const {saved,adopted,selected}=cameraSources(project);
  const limits=normalizeFrameCameraConstraints(selected);
  const inherits=(key:keyof FrameCameraConstraints)=>(selected as FrameCameraConstraints|undefined)?.[key]===undefined
    && !(project.frame as {clearedProgramCamera?:Partial<Record<keyof FrameCameraConstraints,true>>}|undefined)?.clearedProgramCamera?.[key]
    && !(saved && adopted.some(settings=>(settings as FrameCameraConstraints|undefined)?.[key]!==undefined));
  const notes=authoredProgramRhythm(programNotes);
  if(inherits('maxShotSeconds')&&notes.maxShotSec!==undefined)limits.maxShotSeconds=notes.maxShotSec;
  if(inherits('minSpecialShotPercent')&&notes.specialViewRatio!==undefined)limits.minSpecialShotPercent=Number((notes.specialViewRatio*100).toFixed(8));
  if(limits.minSpecialShotPercent===0)delete limits.minSpecialShotPercent;
  return limits;
}
