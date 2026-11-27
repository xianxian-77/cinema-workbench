import {FRAME_PRODUCT_CAPACITY} from '../../shared/frame-production';
import type {FrameContentSettings} from '../../shared/frame-types';
import type {CreateProjectIntent} from './types';
import type {SlateOptions} from './SlateToolDialog';

export const initialFrameSettings = ():FrameContentSettings => ({count:1,targetDurationSec:90,density:'balanced',pacing:{stage_weights:[15,20,25,25,15]}});
export interface CreationFormDraft {
  title:string;
  brief:string;
  intent:CreateProjectIntent;
  importedDocument?:{name:string;text:string};
  options:SlateOptions;
  paramsSaved:boolean;
}
export const creationDraftKey=(workspace:string)=>'project-creation-draft:v1:'+workspace;
export const emptyCreationDraft=():CreationFormDraft=>({title:'',brief:'',intent:'import',options:{styleGoal:'',skillId:'',settings:initialFrameSettings(),references:[],notes:''},paramsSaved:false});
export function readCreationDraft(key:string):CreationFormDraft {
  const empty=emptyCreationDraft();
  try {
    const saved=JSON.parse(localStorage.getItem(key)||'null');
    if(!saved||typeof saved.title!=='string'||typeof saved.brief!=='string')return empty;
    const options=saved.options,settings=options?.settings;
    const validSettings=!!settings&&Number.isInteger(settings.count)&&settings.count>=1&&settings.count<=FRAME_PRODUCT_CAPACITY.candidateCount&&Number.isInteger(settings.targetDurationSec)&&settings.targetDurationSec>=1&&settings.targetDurationSec<=FRAME_PRODUCT_CAPACITY.targetDurationSec&&['relaxed','balanced','brisk'].includes(settings.density)&&Array.isArray(settings.pacing?.stage_weights)&&settings.pacing.stage_weights.length>0&&settings.pacing.stage_weights.every((v:unknown)=>typeof v==='number'&&Number.isInteger(v)&&v>=0)&&settings.pacing.stage_weights.reduce((sum:number,v:number)=>sum+v,0)===100;
    return {title:saved.title,brief:saved.brief,intent:'import',paramsSaved:validSettings&&saved.paramsSaved===true,
      importedDocument:typeof saved.importedDocument?.name==='string'&&typeof saved.importedDocument?.text==='string'?saved.importedDocument:undefined,
      options:{styleGoal:typeof options?.styleGoal==='string'?options.styleGoal:'',skillId:typeof options?.skillId==='string'?options.skillId:'',skillBindings:Array.isArray(options?.skillBindings)?options.skillBindings.filter((item:any)=>item&&typeof item.id==='string'&&typeof item.version==='string'&&['project-style','visual-reference','asset-method'].includes(item.role)):undefined,notes:typeof options?.notes==='string'?options.notes:'',settings:validSettings?settings:empty.options.settings,
        references:Array.isArray(options?.references)?options.references.filter((r:any)=>r&&['path','name','note','thumbnail'].every(key=>typeof r[key]==='string')&&['character','scene','prop','atmosphere','form'].includes(r.type)&&(r.designMode===undefined||['adapt','preserve'].includes(r.designMode))):[]}};
  }catch{return empty;}
}
export function writeCreationDraft(key:string,draft:CreationFormDraft):boolean {
  try{localStorage.setItem(key,JSON.stringify(draft));return true;}catch{return false;}
}
export function clearCreationDraft(key:string):void {
  try{localStorage.removeItem(key);}catch{/* Creation already committed; a local storage error must not retry it. */}
}
