import path from 'node:path';
import type {PrevisScene} from '../../shared/previs-render-types';

export interface PrevisSightTarget {shotId:string; target:string; objectId:string;needsSurroundings?:boolean;allowBriefReveal?:boolean;inspectActionFrames?:boolean;fullOcclusionOnly?:boolean;directFrames?:number[];requireEveryFrame?:boolean}
export interface PrevisOcclusion extends PrevisSightTarget {
  blockerId:string|null; firstFrame:number; lastFrame:number; reason?:'offscreen'|'occluded'|'featureless-target'|'intermittent'|'background-dominates';
  readableFrames?:number;shotFrames?:number;probeFrame?:number;dominantObject?:string;dominantFraction?:number;
}
type PlannedShot={id?:string;primary_action?:string;camera?:{focus_and_readability?:string};special_camera?:{kind?:string;target?:string}};
type Asset={proxy_id?:string;label?:string};

/** Resolve only an unambiguous, explicitly intended sight target in this scene. */
export function previsSightTargets(scene:PrevisScene,plan?:{shots?:PlannedShot[];assets?:Asset[]},revisedShot?:string):PrevisSightTarget[]{
  const targets:PrevisSightTarget[]=[];
  const objects=new Map(scene.objects.map(obj=>[obj.id,obj]));
  for(const shot of plan?.shots||[]){
    const evidence=shot.special_camera,target=evidence?.target?.trim();
    const cut=scene.shots.find(item=>item.id===shot.id);
    if(!cut||evidence&&!['aperture','attached','nonhuman_pov'].includes(evidence.kind||''))continue;
    const locked=!!revisedShot&&cut.id!==revisedShot;
    if(locked&&!evidence)continue;
    const focus=shot.camera?.focus_and_readability?.trim()||'';
    const names=scene.objects.filter(o=>o.name.length>=2&&focus.includes(o.name));
    const intentional=/(?:有意|故意|刻意|始终|全程|暂时|暂被|半|部分)[^，。；]{0,8}(?:遮住|遮挡|挡住|隐去|画外)|(?:只露|部分显露|保持画外|不(?:须|必|需要)可见)|intentionally (?:hidden|obscured)|off[- ]screen|partially (?:hidden|occluded)/iu.test(focus);
    // Ordinary shots qualify only when the camera explicitly names ONE proxy.
    // Off-screen voices and other cast entries do not define compulsory visibility.
    const declared=target||(!evidence&&names.length===1?names[0].name:'');
    const exact=scene.objects.filter(obj=>obj.id===declared||obj.name===declared).map(obj=>obj.id);
    const assets=(plan?.assets||[]).filter(asset=>(asset.label===declared||(declared.length>=2&&asset.label?.includes(declared)))&&objects.has(asset.proxy_id||'')).map(asset=>asset.proxy_id!);
    const matches=[...new Set(exact.length?exact:assets)];
    const root=declared&&matches.length===1?matches[0]:undefined;
    const detailOnly=/(?:只(?:见|拍)|仅(?:见|拍)|微距|局部特写|极近特写|背景(?:完全)?虚化|无须交代背景|画外空间)/u.test(focus);
    const needsSurroundings=!detailOnly&&/(?:环境|空间|背景|周围|轮廓|全貌|全身|整体|全景|中景|远景|纵深|层次)/u.test(focus);
    const allowBriefReveal=/(?:一闪而过|一掠而过|短暂(?:入画|出现|可见)|仅(?:在)?(?:末帧|最后一帧|一帧)|逐渐(?:出画|离开画面)|从画外进入|brief glimpse)/iu.test(focus+' '+(shot.primary_action||''));
    const inspectActionFrames=!!cut.qaFrames&&!!focus&&!detailOnly&&evidence?.kind!=='aperture';
    if(root&&!intentional)targets.push({shotId:cut.id,target:declared,objectId:root,...(needsSurroundings?{needsSurroundings:true}:{}),...(allowBriefReveal?{allowBriefReveal:true}:{}),...(inspectActionFrames?{inspectActionFrames:true}:{}),...(locked?{fullOcclusionOnly:true}:{})});
    if(locked)continue;
    // An authored [] intentionally exempts the entire shot from direct feature checks.
    if(cut.actionSightTargets!==undefined){
      for(const feature of cut.actionSightTargets)targets.push({shotId:cut.id,target:objects.get(feature.objectId)?.name||feature.objectId,
        objectId:feature.objectId,directFrames:feature.frames,requireEveryFrame:true});
      continue;
    }
    // Archived plans lacked explicit feature IDs. Infer only a named component in direct view.
    // An aperture can deliberately hide most of the subject. Reflection was excluded above.
    if(!focus||evidence?.kind==='aperture'||allowBriefReveal||intentional)continue;
    const group=scene.objects.filter(obj=>{
      let ancestor=obj.parentId;
      while(ancestor&&root&&ancestor!==root)ancestor=objects.get(ancestor)?.parentId??null;
      return !!obj.parentId&&(!root||ancestor===root);
    });
    let features=group.filter(obj=>(focus.includes(obj.name)||focus.split(/[^A-Za-z0-9_-]+/u).includes(obj.id))&&
      group.filter(other=>other.name===obj.name).length===1);
    if(!features.length&&root){
      // A compound label may have its material/state or parent prepended. Require a
      // unique terminal component name in focus AND an independent unique reference
      // to this same mesh in the action. Do not infer from palette, category or plural.
      features=group.filter(obj=>{
        const chars=Array.from(obj.name);
        const nameInFocus=chars.slice(0,-1).map((_,i)=>chars.slice(i).join('')).find(term=>
          focus.includes(term)&&group.filter(other=>other.name.includes(term)).length===1);
        if(!nameInFocus)return false;
        const action=shot.primary_action||'';
        // Extending the terminal name to the left must add corroborating action text.
        const first=chars.length-Array.from(nameInFocus).length;
        for(let pos=0;pos<first;pos++){
          const word=chars.slice(pos,first+1).join('');
          if(word.length>=2&&action.includes(word)&&group.filter(other=>other.name.includes(word)).length===1)return true;
        }
        return false;
      });
      if(features.length!==1)features=[];
    }
    const namedRoot=root&&objects.get(root);
    if(namedRoot&&namedRoot.parentId&&names.includes(namedRoot))features.push(namedRoot);
    const qa=cut.qaFrames;
    const frames=qa?[...new Set([qa.start,qa.contact,qa.end])]:[Math.floor((cut.startFrame+cut.endFrame)/2)];
    for(const obj of features){
      if(obj.id!==root||obj.parentId)targets.push({shotId:cut.id,target:obj.name,objectId:obj.id,directFrames:frames});
    }
  }
  return targets;
}

export class PrevisOcclusionFailure extends Error {
  readonly imagePaths:string[];
  constructor(readonly findings:PrevisOcclusion[],directory:string){
    super('白模构图自查未通过：'+findings.map(row=>{
      const cause=row.reason?{offscreen:'没有进入可见画幅',occluded:'在采样视线中被遮住','featureless-target':'仅见单个近物表面，缺少所需空间参照',intermittent:'仅在零星帧可辨','background-dominates':'在关键动作帧被近物或布景挤出画面'}[row.reason]:'被 '+row.blockerId+' 全程遮住';
      return row.shotId+' 的「'+row.target+'」'+cause;
    }).join('、'));
    this.imagePaths=findings.map(row=>path.join(directory,String(row.probeFrame??row.firstFrame).padStart(6,'0')+'.png'));
  }
}
