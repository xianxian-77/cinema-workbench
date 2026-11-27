export interface FrameCameraConstraints {
  maxShotSeconds?:number;
  minSpecialShotPercent?:number;
}
export interface FrameSpecialCameraEvidence {
  kind:'reflection'|'aperture'|'attached'|'nonhuman_pov';
  anchor:string;
  target:string;
  relation:string;
  anchor_kind?:'nonhuman'|'object';
}
export interface FrameCameraShot {
  id?:string;
  duration_sec?:number;
  camera?:unknown;
  special_camera?:unknown;
}
export function normalizeFrameCameraConstraints(settings?:object|null):FrameCameraConstraints;
export function frameCameraConstraintInstructions(settings?:FrameCameraConstraints):string;
export function requiredFrameSpecialShotCount(shotCount:number,percent:number):number;
export function frameCameraRepairFeedback(shots:readonly FrameCameraShot[],settings:FrameCameraConstraints,requiredShots?:number):string;
export function reviewFrameCameraConstraints(shots:readonly FrameCameraShot[],settings?:FrameCameraConstraints):{
  shotCount:number;
  specialShotCount:number;
  requiredSpecialShotCount:number;
  issues:string[];
};
