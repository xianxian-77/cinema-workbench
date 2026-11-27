/** Host-owned declarative Blender scene. Values are data, never executable scripts. */
export type PrevisVector = [number, number, number];
export interface PrevisTransformKey {
  frame: number; position: PrevisVector; rotation: PrevisVector; scale: PrevisVector;
}
export interface PrevisObject {
  id: string; name: string; role: 'actor'|'prop'|'environment'|'effect';
  primitive: 'cube'|'sphere'|'cylinder'|'cone'|'torus';
  /** Authored contour treatment. Omission uses the renderer's light, scale-aware default. */
  edgeStyle?: 'sharp'|'soft';
  /** Through a rectangular work surface. Center/size are fractions on the other two local XYZ axes. */
  aperture?:{axis:'x'|'y'|'z';center:[number,number];size:[number,number]};
  dimensions: PrevisVector; color: PrevisVector; parentId: string|null;
  /** Explicit physical attachment for an independently world-animated actor part. It does not parent the transform. */
  physicalOwnerId?:string;
  keys: PrevisTransformKey[];
  /** Observable state changes (e.g. a signal fading), in preview space only. */
  colorKeys?:Array<{frame:number;color:PrevisVector}>;
}
export interface PrevisCameraKey {
  frame: number; position: PrevisVector; target: PrevisVector; roll: number;
}
/** Absolute Blender frames of the action, including its decisive contact or turn. */
export interface PrevisActionFrames {start:number; contact:number; end:number}
export interface PrevisMotionBeat {
  mode:'action'|'camera'|'hold'; startFrame:number; endFrame:number; objectIds:string[]; reason:string;
}
export interface PrevisCameraShot {
  id: string; startFrame: number; endFrame: number; lens: number;
  description: string; keys: PrevisCameraKey[];
  qaFrames?:PrevisActionFrames|null;
  /** Explicit action, camera reveal or story-motivated hold over consecutive absolute frames. */
  motionBeats?:PrevisMotionBeat[];
  /** Only frames in which the camera must directly show this specific proxy. */
  actionSightTargets?:Array<{objectId:string;frames:number[]}>;
}
/** Physical expectations are separate from the dimensions/transforms being measured. */
export interface PrevisGeometryCheck {
  kind:'collision'|'support'|'dimension'; subjectId:string; otherId:string; axis:'x'|'y'|'z';
  expectedMeters:number; toleranceMeters:number; start:number; end:number; source:string;
}
export interface PrevisScene {
  version: '1.0'; fps: number; frameCount: number; width: number; height: number;
  /** Metres per scene unit; object transforms themselves use scene units. */
  unitScale: number; objects: PrevisObject[]; shots: PrevisCameraShot[];
  notes: string[];
  geometryChecks?:PrevisGeometryCheck[];
}
export interface PrevisSetOnlyFrame {shot:string;frame:number;filePath:string;hash:string}
/** Observations from rendered frames sent to the prompt compiler alongside its image samples. */
export interface PrevisMotionEvidence {
  holds:Array<{shotId:string;firstFrame:number;lastFrame:number;seconds:number;reason:string}>;
  repeatedCuts:Array<{from:string;to:string;firstFrame:number;lastFrame:number;seconds:number}>;
}
export interface PrevisRenderResult {
  videoPath: string; blendPath: string; videoHash: string; blendHash: string;
  fps: number; duration: number; frameStart: number; frameEnd: number;
  reportPath: string; logPath: string; previewPaths: string[]; warnings: string[];
  setOnlyFrames?:PrevisSetOnlyFrame[];
  motionEvidence?:PrevisMotionEvidence;
}
