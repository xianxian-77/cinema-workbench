import {createHash} from 'node:crypto';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import type {ProductionRuntime} from '../contracts';
import type {ProductionAsset,ProductionProject} from '../../../shared/production-types';
import type {FrameVideoSegment} from '../../../shared/frame-types';
import {currentFrameVideoPromptDocument,mapFrameVideoPromptDocumentText,renderFrameVideoPromptDocument,validateFrameVideoPromptDocument} from '../../../shared/frame-video-prompt-document';
import {replaceOutsideVideoDialogue,videoPromptLineMatches} from '../../../shared/video-prompt-timing';
import {ensure} from '../../core/files';
import {frameReferenceDeclarationRange,selectFrameReferences} from './video-reference-selection';

type Panel = NonNullable<ProductionAsset['atmospherePanel']>;
type CropHost = Pick<ProductionRuntime,'resolveAsset'|'projectRoot'|'timestamp'>;
const heading='【氛围参考】';

export async function ensureAtmospherePanelImage(host:Pick<CropHost,'resolveAsset'>,projectId:string,panel:ProductionAsset,imagePath?:string):Promise<void> {
  const message=`氛围裁图「${panel.name}」图片不可用，请取消选择或换一个版本`;
  ensure(imagePath,message);
  try{
    const image=await host.resolveAsset(projectId,imagePath);
    await sharp(image.filename,{limitInputPixels:100_000_000}).resize(1,1).toBuffer();
  }catch{throw new Error(message);}
}

export async function prepareAtmospherePanels(host:CropHost,project:ProductionProject,selections:Panel[]):Promise<ProductionAsset[]> {
  const keys=new Set<string>();
  const decoded=new Map<string,Promise<{data:Buffer;info:{width:number;height:number}}>>();
  const result:ProductionAsset[]=[];
  for(const selection of selections){
    const {assetId,revisionId,rect}=selection;
    const {left,top,width,height}=rect;
    const key=JSON.stringify([assetId,revisionId,left,top,width,height]);
    ensure([left,top,width,height].every(Number.isSafeInteger)&&left>=0&&top>=0&&width>0&&height>0&&!keys.has(key),'请选择有效且不重复的裁切区域');
    keys.add(key);
    const existing=project.assets.find(asset=>{
      const panel=asset.atmospherePanel;
      return asset.sourceEpisodeId===project.id&&panel?.assetId===assetId&&panel.revisionId===revisionId&&panel.rect?.left===left&&panel.rect.top===top&&panel.rect.width===width&&panel.rect.height===height;
    });
    if(existing){result.push(existing);continue;}
    const board=project.assets.find(asset=>asset.id===assetId&&asset.purpose==='atmosphere'&&!asset.atmospherePanel&&asset.sourceEpisodeId===project.id);
    const revision=board?.revisions.find(item=>item.id===revisionId);
    ensure(board&&revision?.imagePath,'这张氛围图版本已不可用，请重新选择');
    const revisionKey=JSON.stringify([assetId,revisionId]);
    if(!decoded.has(revisionKey))decoded.set(revisionKey,(async()=>{
      const source=await host.resolveAsset(project.id,revision.imagePath);
      return sharp(source.filename,{limitInputPixels:100_000_000}).autoOrient().png().toBuffer({resolveWithObject:true});
    })());
    const {data,info}=await decoded.get(revisionKey)!;
    ensure(left+width<=info.width&&top+height<=info.height,'裁切区域超出了原图，请重新框选');
    ensure(width<info.width||height<info.height,'请选择局部区域，整张氛围图不作为视频参考');
    const cropped=await sharp(data,{limitInputPixels:100_000_000}).extract({left,top,width,height}).png().toBuffer();
    const id='atmosphere-crop-'+createHash('sha256').update(key).update(cropped).digest('hex');
    const directory=path.join(host.projectRoot(project.id),'frame','atmosphere-panels'),imagePath=path.join(directory,id+'.png');
    await fs.mkdir(directory,{recursive:true});
    await fs.writeFile(imagePath,cropped,{flag:'wx'}).catch((error:NodeJS.ErrnoException)=>{if(error.code!=='EEXIST')throw error;});
    const imageId=id+'-image',name=`${board.name} · 裁剪 ${left},${top}`;
    result.push({id,kind:'scene',purpose:'atmosphere',sourceEpisodeId:project.id,atmospherePanel:{assetId,revisionId,rect:{left,top,width,height}},name,
      description:'仅参考这张单格图的光影、色彩与环境质感；角色身份和动作以角色参考和剧本为准。',prompt:'',adoptedRevisionId:imageId,
      revisions:[{id:imageId,number:1,imagePath,prompt:'',changeRequest:name,createdAt:host.timestamp(),sourceRevisionIds:[revisionId]}]});
  }
  return result;
}

export function applyAtmospherePanels(project:ProductionProject,segment:FrameVideoSegment,panels:Pick<ProductionAsset,'id'>[],shotNumbers?:ReadonlyMap<string,number[]>):void {
  const previous=segment.referenceAssetIds;
  const newPanels=new Set(panels.map(panel=>panel.id));
  const base=previous.filter(id=>!newPanels.has(id)&&project.assets.find(asset=>asset.id===id)?.purpose!=='atmosphere');
  if(!panels.length&&base.length===previous.length)return;
  const ids=[...base,...panels.map(panel=>panel.id)];
  const remap=new Map(ids.map((id,index)=>[id,`@图片${index+1}`]));
  const normalize=(value:string)=>replaceOutsideVideoDialogue(value,/[@＠]图(?:片)?[ \t\u3000]*([0-9０-９]+)/gu,([,digits])=>'@图片'+digits.normalize('NFKC'));
  const updateAliases=(value:string)=>replaceOutsideVideoDialogue(normalize(value),/@图片[ \t\u3000]*([0-9]+)/gu,([,digits])=>{
    const id=previous[Number(digits)-1];
    if(!id)return '未绑定的参考图';
    return remap.get(id)||'本段场景氛围';
  });
  const atmosphereReferences=panels.map(panel=>{
    const shots=shotNumbers?.get(panel.id);
    return `${remap.get(panel.id)}作为视频氛围参考，${shots?.length?'对应分镜'+shots.join('、')+'的构图、空间、光色与质感':'仅取光影、色彩与环境质感'}。`;
  });
  const originalReference=/^[ \t]*@图片(\d+)[：:]沿用本段原有参考图。[ \t]*(?:\r?\n|$)/gmu;
  const atmosphereReference=/^[ \t]*(?:@图片(\d+)[ \t]*|本段场景氛围[ \t]*)作为视频氛围参考(?:，仅取光影、色彩与环境质感|，对应分镜[\d、]+的构图、空间、光色与质感)?[。.]?[ \t]*(?:\r?\n|$)/gmu;
  const retainOriginalReference=([line,digits]:RegExpExecArray)=>{
    const id=previous[Number(digits)-1];
    const bound=segment.referenceBindings?.some(binding=>binding.assetId===id);
    return id&&(bound??project.assets.some(asset=>asset.id===id))?line:'';
  };
  const usedReferences=(source:string)=>{
    try{return selectFrameReferences(source,previous).referenceIds;}catch{
      const [id]=base;
      return base.length===1&&(segment.referenceBindings?.some(binding=>binding.assetId===id)??project.assets.some(asset=>asset.id===id))?[id]:[];
    }
  };
  const implicitReferences=(body:string,used:string[])=>{
    const mentioned=new Set(videoPromptLineMatches(body,/@图片[ \t\u3000]*(\d+)/gu,true).map(match=>Number(match[1])));
    return base.flatMap((id,index)=>!used.includes(id)||mentioned.has(index+1)?[]:[`${remap.get(id)}：沿用本段原有参考图。`]);
  };
  const document=currentFrameVideoPromptDocument(segment);
  if(document){
    const references=document.references.map(value=>replaceOutsideVideoDialogue(normalize(value),originalReference,retainOriginalReference)).filter(value=>value.trim());
    const used=usedReferences(renderFrameVideoPromptDocument({...document,references}));
    const retained=references.map(value=>replaceOutsideVideoDialogue(value,atmosphereReference,([line,digits])=>digits&&base.includes(previous[Number(digits)-1])?line:'')).filter(value=>value.trim());
    const updated=mapFrameVideoPromptDocumentText({...document,references:retained},updateAliases);
    if(panels.length)updated.references.push(...implicitReferences(renderFrameVideoPromptDocument(updated),used),...atmosphereReferences);
    ensure(validateFrameVideoPromptDocument(updated),'提示词已达字数上限，请精简后再添加氛围图');
    segment.referenceAssetIds=ids;
    segment.promptDocument=updated;
    segment.prompt=renderFrameVideoPromptDocument(updated);
    return;
  }
  let source=replaceOutsideVideoDialogue(normalize(segment.prompt),originalReference,retainOriginalReference);
  const used=usedReferences(source);
  const sourceLines=source.split('\n');
  const {end:legacyBodyStart}=frameReferenceDeclarationRange(sourceLines);
  const legacyHeadingOffset=legacyBodyStart<0?-1:sourceLines.slice(0,legacyBodyStart).reduce((sum,line)=>sum+line.length+1,0);
  source=replaceOutsideVideoDialogue(source,/^[ \t]*【氛围参考】[ \t\r]*(?:\n|$)/gmu,match=>match.index===legacyHeadingOffset?match[0]:'');
  source=replaceOutsideVideoDialogue(source,atmosphereReference,([line,digits])=>{
    if(!digits)return '';
    const id=previous[Number(digits)-1];
    return id&&base.includes(id)?line:'';
  }).trimEnd();
  const storyHeading=/^[ \t]*故事内容[：:]/gmu;
  const prompt=updateAliases(source);
  segment.referenceAssetIds=ids;
  if(!prompt||!panels.length){segment.prompt=prompt;return;}
  const lines=prompt.split('\n');
  const {start:declarations,end:bodyStart}=frameReferenceDeclarationRange(lines);
  const body=declarations<0?prompt:[...lines.slice(0,declarations),...lines.slice(bodyStart<0?lines.length:bodyStart)].join('\n');
  const references=[...implicitReferences(body,used),...atmosphereReferences].join('\n');
  const story=declarations<0?videoPromptLineMatches(prompt,storyHeading,true)[0]:undefined;
  segment.prompt=story?`${prompt.slice(0,story.index)}${references}\n${prompt.slice(story.index)}`:`${prompt}\n\n${heading}\n${references}`;
}
