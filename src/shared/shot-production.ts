import {frameSourceUnits} from './frame-source';
import type {ProductionProject,ProductionShot} from './production-types';

/** Recover pre-migration fields only from an unambiguous source, never array position. */
export function shotProductionSource(project:ProductionProject,shot:ProductionShot) {
  const candidate=project.frame?.breakdownCandidates?.find(row=>row.id===project.frame?.selectedBreakdownId);
  const output=candidate?.output,units=candidate?.sourceUnits||frameSourceUnits(candidate?.sourceText||'');
  const matches=output?.shots.filter(row=>shot.sourceBreakdownShotId ? row.id===shot.sourceBreakdownShotId :
    row.visual===(shot.action||shot.prompt) && row.source_ids.map(id=>units.find(unit=>unit.id===id)?.text||'').join('\n').trim()===shot.scriptSegment.trim()) || [];
  return matches.length===1?matches[0]:undefined;
}

export function shotProductionFields(project:ProductionProject,shot:ProductionShot) {
  const source=shotProductionSource(project,shot);
  return {shotSize:shot.shotSize??source?.shot_size,cameraAngle:shot.cameraAngle??source?.camera_angle,
    sound:shot.sound??source?.sound,narrativeStage:shot.narrativeStage??source?.stage};
}
