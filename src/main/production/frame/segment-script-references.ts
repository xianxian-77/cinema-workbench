import {randomUUID} from 'node:crypto';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import type {ProductionAsset, ProductionProject} from '../../../shared/production-types';
import type {FrameReferenceBinding} from '../../../shared/frame-reference-bindings';
import {framePlanningScriptReferences, frameProjectCreativeReferences, frameScriptReferenceAssetId, frameScriptReferenceRevisionId, type FrameCreativeReference} from '../../../shared/frame-references';
import {confined, ensure, sha256} from '../../core/files';
import type {ProductionRuntime} from '../contracts';

type ImageStorage = Pick<ProductionRuntime, 'resolveAsset'> & Partial<Pick<ProductionRuntime, 'projectRoot'>>;

export function selectableScriptReference(project: ProductionProject, assetId: string) {
  if (!assetId.startsWith('script-ref:')) return;
  return frameProjectCreativeReferences(project).find(ref => frameScriptReferenceAssetId(project.id, ref.id) === assetId);
}

function planningScriptReferenceMatcher(project:ProductionProject) {
  const references=framePlanningScriptReferences(project);
  const frame=project.frame;
  const breakdown=frame?.breakdownCandidates?.find(candidate=>candidate.id===frame.selectedBreakdownId)?.output;
  const normalize=(value:string)=>value.normalize('NFKC').trim().replace(/\s+/gu,' ').toLowerCase();
  const match=(type:'scene'|'prop',names:string[])=>{
    const labels=new Set(names.map(normalize).filter(Boolean));
    const matches=references.filter(ref=>ref.type===type&&labels.has(normalize(ref.name)));
    return matches.length===1?matches:[];
  };
  const material=(locationId:string|null|undefined,propIds:string[],heading:string)=>{
    const location=breakdown?.locations?.find(item=>item.id===locationId);
    const sceneRefs=location?match('scene',[location.name,...(location.aliases||[])]):locationId===null?[]:match('scene',[heading]);
    const props=propIds.flatMap(id=>{
      const prop=breakdown?.props?.find(item=>item.id===id);
      return prop?match('prop',[prop.name,...(prop.aliases||[])]):[];
    });
    return [...new Set([...sceneRefs,...props])];
  };
  return {breakdown,material};
}

export function planningScriptReferencesByScene(project:ProductionProject):Map<string,FrameCreativeReference[]> {
  const {breakdown,material}=planningScriptReferenceMatcher(project);
  return new Map((breakdown?.scenes||[]).map(scene=>[scene.id,material(scene.location_id,scene.prop_ids||[],scene.heading)]));
}

export function planningScriptReferencesByShot(project:ProductionProject):Map<string,FrameCreativeReference[]> {
  const {breakdown,material}=planningScriptReferenceMatcher(project);
  return new Map(project.shots.map(shot=>{
    const source=breakdown?.shots?.find(item=>item.id===shot.sourceBreakdownShotId);
    const scene=source&&breakdown?.scenes?.find(item=>item.id===source.scene_id);
    const locationId=source?.location_id===undefined?scene?.location_id:source.location_id;
    return [shot.id,material(locationId===null&&source?.location_id!==null?undefined:locationId,source?.prop_ids||[],shot.scene||'')];
  }));
}

/** Freeze the bytes the user selected so that removing or editing the upload cannot change this segment. */
export async function pinScriptReference(runtime: ImageStorage, project: ProductionProject, ref: FrameCreativeReference, expectedRevisionId?: string): Promise<FrameReferenceBinding> {
  const source = await runtime.resolveAsset(project.id, ref.imagePath);
  const size = (await fs.stat(source.filename)).size;
  ensure(size > 0 && size <= 40 * 1024 * 1024, `剧本参考图「${ref.name}」须为 40 MB 以内的图片`);
  const bytes = await fs.readFile(source.filename);
  const hash = sha256(bytes);
  const revisionId = frameScriptReferenceRevisionId(hash);
  ensure(!expectedRevisionId || revisionId === expectedRevisionId, '所选剧本参考图版本已变化，请重新核对');
  ensure(!ref.contentHash || ref.contentHash === hash, `剧本参考图「${ref.name}」的内容已变化，请重新上传后选择`);
  const metadata = await sharp(bytes, {limitInputPixels: 100_000_000}).metadata();
  ensure(metadata.width && metadata.height && ['png','jpeg','webp'].includes(metadata.format || ''), `无法读取剧本参考图「${ref.name}」`);

  const imagePath = await confined(runtime.projectRoot?.(project.id) || source.root, `frame/video-script-references/${hash}.${metadata.format}`, true);
  const directory = path.dirname(imagePath);
  await fs.mkdir(directory, {recursive: true});
  // Concurrent selections of the same bytes publish the same complete file.
  const temporary = path.join(directory, randomUUID() + '.tmp');
  try {
    await fs.writeFile(temporary, bytes, {flag: 'wx', mode: 0o600});
    await fs.rename(temporary, imagePath);
  } finally {
    await fs.rm(temporary, {force: true});
  }
  return {
    assetId: frameScriptReferenceAssetId(project.id, ref.id), revisionId, imagePath, imageHash: hash,
    name: ref.name, description: ref.note, prompt: '', selectionMode: 'fixed', creativeReference: {id: ref.id, type: ref.type},
  };
}

export function pinnedScriptReferenceAsset(projectId: string, binding: FrameReferenceBinding): ProductionAsset | undefined {
  const ref = binding.creativeReference;
  if (!ref || binding.assetId !== frameScriptReferenceAssetId(projectId, ref.id) || binding.revisionId !== frameScriptReferenceRevisionId(binding.imageHash) || !binding.imagePath) return;
  const kind = ref.type === 'character' || ref.type === 'prop' ? ref.type : 'scene';
  return {
    id: binding.assetId, sourceEpisodeId: projectId, kind, name: binding.name, description: binding.description, prompt: binding.prompt,
    adoptedRevisionId: binding.revisionId,
    revisions: [{id: binding.revisionId, number: 1, imagePath: binding.imagePath, prompt: binding.prompt, changeRequest: '', createdAt: ''}],
  };
}
