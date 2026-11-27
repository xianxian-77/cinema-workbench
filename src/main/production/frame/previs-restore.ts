import {promises as fs} from 'node:fs';
import path from 'node:path';
import type {FrameVideoSegment} from '../../../shared/frame-types';
import {frameHash} from './hash';
import {promptHash} from '../prompt-compilation';

type RecordData=Record<string,any>;
export interface PrevisRestoreFiles {
  baselinePath?:string;
  baselineHash?:string;
  report?:{videoHash?:string;blendHash?:string};
}

/** Older white-model builds could retain a second copy of the binding under this key. */
export function savedPrevisRouteBinding(segment:FrameVideoSegment):FrameVideoSegment['previs'] {
  const saved=segment as FrameVideoSegment & {routeSnapshots?:{previs?:{previs?:FrameVideoSegment['previs']}}};
  return saved.routeSnapshots?.previs?.previs;
}

/** Only open entries already included in the verified copy manifest. */
export async function readPrevisRestoreFiles(task:RecordData,oldTaskId:string,manifest:Map<string,string>,
  taskRoot:string,locate:(entry:string)=>string):Promise<PrevisRestoreFiles> {
  async function readJson(entry:unknown) {
    if(typeof entry!=='string' || !manifest.has(entry))return;
    try{
      const disk=locate(entry);
      if((await fs.stat(disk)).size>20*1024*1024)return;
      const bytes=await fs.readFile(disk);
      if(promptHash(bytes)!==manifest.get(entry))return;
      return JSON.parse(bytes.toString('utf8'));
    }catch{return;}
  }
  const evidence:PrevisRestoreFiles={};
  if(task.rendered && !task.rendered.blendHash)evidence.report=await readJson(task.rendered.reportPath);
  if(task.revisionBaseline){
    const entry=task.revisionBaseline.filePath || path.join(taskRoot,'frame','previs',oldTaskId,'baseline-scene.json');
    const scene=await readJson(entry);
    if(scene){evidence.baselinePath=entry;evidence.baselineHash=frameHash(scene);}
  }
  return evidence;
}

export function previsRenderRestorable(task:RecordData,files:Map<string,string>,evidence:PrevisRestoreFiles):boolean {
  if(task.revisionBaseline && (!evidence.baselinePath || task.revisionBaseline.sceneHash!==evidence.baselineHash))return false;
  const rendered=task.rendered;
  if(!rendered)return !task.shotReview && !task.blindReview;
  const matches=(filename:unknown,hash:unknown)=>typeof filename==='string' && typeof hash==='string'
    && /^[a-f0-9]{64}$/.test(hash) && files.get(filename)===hash;
  const blendHash=rendered.blendHash ?? (evidence.report?.videoHash===rendered.videoHash ? evidence.report?.blendHash : undefined);
  if(!matches(rendered.videoPath,rendered.videoHash) || !matches(rendered.blendPath,blendHash))return false;
  if(!Array.isArray(rendered.previewPaths) || !rendered.previewPaths.every((file:string)=>files.has(file)))return false;
  if(rendered.setOnlyFrames!==undefined && (!Array.isArray(rendered.setOnlyFrames)
    || !rendered.setOnlyFrames.every((sample:RecordData)=>sample && matches(sample.filePath,sample.hash))))return false;
  return [task.shotReview,task.blindReview].every(review=>!review || review.videoHash===rendered.videoHash);
}

const projectPlanIds=new Set(['source_asset_id','source_revision_id','segment_id','source_shot_ids','affected_segment_ids','source_unit_ids']);

/** Project IDs are rebased, but the copied .blend, scene, shot IDs and their observations form one unit. */
export function previsEvidenceField(key:string,fields:string[]):boolean {
  if(fields.includes('previsVisualReview') || fields.includes('previsCameraShots'))return true;
  if(fields.includes('scene') || fields.includes('cameraBaseScene') || fields.includes('shotReview') || fields.includes('storyCuts'))return true;
  if(fields.includes('rendered') && ['shot','shotId','objectId','observations','motionEvidence'].some(name=>fields.includes(name)))return true;
  if(fields.includes('blindReview') && !fields.includes('rendered'))return true;
  if(fields.includes('cameraRevision') && key==='shotId')return true;
  return (fields.includes('plan')||fields.includes('baseline_plan')) && !fields.includes('source') && !projectPlanIds.has(key);
}
