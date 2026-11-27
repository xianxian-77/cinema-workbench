import {runManagedProcess, ProcessStoppedError} from '../process-lifecycle';
import {promises as fs,constants} from 'node:fs';
import {createHash,randomUUID} from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import Ajv from 'ajv';
import sharp from 'sharp';
import {PrevisOcclusionFailure,type PrevisOcclusion,type PrevisSightTarget} from './previs-visibility';
import type {PrevisScene,PrevisRenderResult} from '../../shared/previs-render-types';
import {preparePrevisGeometry,readPrevisAudit,PrevisGeometryFailure} from './previs-geometry';
import {checkMacPrevisGraphics,macPrevisRenderGuard,PrevisProcessExit} from './previs-macos-graphics';
import {auditPrevisMotion,checkPrevisBeatRanges,PrevisMotionFailure,summarizePrevisMotion,type ProxyMotionSample} from './previs-motion';
import {previsPreviewSample} from './previs-camera-samples';

const number={type:'number',minimum:-100000,maximum:100000};
const vector={type:'array',items:number,minItems:3,maxItems:3};
const positiveVector={...vector,items:{type:'number',minimum:0.000001,maximum:100000}};
const frame={type:'integer',minimum:1,maximum:1800};
const id={type:'string',pattern:'^[A-Za-z][A-Za-z0-9_-]{0,63}$'};
const text={type:'string',maxLength:1500};
const object=<T extends Record<string,unknown>>(properties:T)=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false});
const requiredCameraShot=object({
  id,startFrame:frame,endFrame:frame,lens:{type:'number',minimum:8,maximum:250},description:text,
  keys:{type:'array',minItems:1,maxItems:1800,items:object({frame,position:vector,target:vector,roll:{type:'number',minimum:-180,maximum:180}})},
  motionBeats:{type:'array',minItems:1,maxItems:60,items:object({mode:{enum:['action','camera','hold']},startFrame:frame,endFrame:frame,
    objectIds:{type:'array',maxItems:10,uniqueItems:true,items:id},reason:{type:'string',pattern:'\\S',maxLength:500}})},
  qaFrames:{anyOf:[object({start:frame,contact:frame,end:frame}),{type:'null'}]},
});
const cameraShotSchema={...requiredCameraShot,properties:{...requiredCameraShot.properties,
  actionSightTargets:{type:'array',maxItems:8,items:object({objectId:id,frames:{type:'array',minItems:1,maxItems:12,uniqueItems:true,items:frame}})},
}};
const sceneObjectSchema=object({
  id,name:text,role:{enum:['actor','prop','environment','effect']},primitive:{enum:['cube','sphere','cylinder','cone','torus']},
  dimensions:positiveVector,color:{...vector,items:{type:'number',minimum:0,maximum:1}},parentId:{anyOf:[id,{type:'null'}]},
  keys:{type:'array',minItems:1,maxItems:1800,items:object({frame,position:vector,rotation:vector,scale:positiveVector})},
});
export const previsSceneSchema=object({
  version:{const:'1.0'},fps:{type:'integer',minimum:8,maximum:60},frameCount:frame,
  width:{type:'integer',minimum:8,maximum:1920},height:{type:'integer',minimum:8,maximum:1920},
  unitScale:{type:'number',minimum:0.000001,maximum:1000},
  geometryChecks:{type:'array',maxItems:8500,items:object({
    kind:{enum:['collision','support','dimension']},subjectId:id,otherId:{anyOf:[id,{const:''}]},axis:{enum:['x','y','z']},
    expectedMeters:{type:'number',minimum:0,maximum:1e8},toleranceMeters:{type:'number',minimum:0,maximum:1e8},
    start:frame,end:frame,source:{...text,minLength:1},
  })},
  objects:{type:'array',minItems:1,maxItems:128,items:{
    ...sceneObjectSchema,properties:{...sceneObjectSchema.properties,physicalOwnerId:id,edgeStyle:{enum:['sharp','soft']},
      aperture:object({axis:{enum:['x','y','z']},
        center:{type:'array',minItems:2,maxItems:2,items:{type:'number',minimum:-0.5,maximum:0.5}},
        size:{type:'array',minItems:2,maxItems:2,items:{type:'number',exclusiveMinimum:0,exclusiveMaximum:1}}}),
      colorKeys:{type:'array',minItems:1,maxItems:1800,items:object({frame,color:sceneObjectSchema.properties.color})}},
  }},
  shots:{type:'array',minItems:1,maxItems:60,items:cameraShotSchema},notes:{type:'array',maxItems:30,items:text},
});
// Reopen historical scenes without inventing geometry constraints or action frames.
const validateSchema=new Ajv({allErrors:true,strict:false,strictNumbers:true}).compile({
  ...previsSceneSchema,required:previsSceneSchema.required.filter(k=>k!=='geometryChecks'),
  properties:{...previsSceneSchema.properties,shots:{...previsSceneSchema.properties.shots,
    items:{...cameraShotSchema,required:cameraShotSchema.required.filter(k=>k!=='qaFrames'&&k!=='motionBeats')},
  }},
});
function check(condition:unknown,message:string):asserts condition {if(!condition)throw new Error(message);}
export function validatePrevisScene(raw:unknown,expected?:{duration:number;fps?:number;width?:number;height?:number}):PrevisScene {
  const value=typeof raw==='string'?JSON.parse(raw):raw;
  check(validateSchema(value),'白模场景结构无效：'+(validateSchema.errors||[]).slice(0,8).map(e=>`${e.instancePath} ${e.message}`).join('；'));
  const scene=structuredClone(value) as unknown as PrevisScene;
  check(scene.width%2===0&&scene.height%2===0,'白模宽高必须为偶数');
  check(scene.width*scene.height<=1920*1080,'白模预览分辨率过大');
  const duration=scene.frameCount/scene.fps;
  check(duration>=1&&duration<=30,'白模单段时长须为 1–30 秒');
  if(expected){
    check(Number.isFinite(expected.duration)&&Math.abs(duration-expected.duration)<=.5/scene.fps+1e-9,'白模时长与当前片段预算不符');
    for(const key of ['fps','width','height'] as const)check(expected[key]===undefined||expected[key]===scene[key],`白模 ${key} 与项目设置不符`);
  }
  const ids=new Set(scene.objects.map(o=>o.id));check(ids.size===scene.objects.length,'白模对象 ID 重复');
  for(const rule of scene.geometryChecks||[]){
    check(ids.has(rule.subjectId)&&rule.start<=rule.end&&rule.end<=scene.frameCount&&rule.source.trim(),'白模自查对象、依据或帧区间无效');
    check(rule.kind==='dimension'?(rule.otherId===''||rule.otherId===rule.subjectId)&&rule.expectedMeters>0:
      rule.subjectId!==rule.otherId&&ids.has(rule.otherId)&&rule.expectedMeters===0,'白模自查参照或度量值无效');
  }
  check(new Set(scene.shots.map(s=>s.id)).size===scene.shots.length,'白模镜头 ID 重复');
  let keyCount=0;
  for(const o of scene.objects){
    if(o.aperture){
      const {center,size,axis}=o.aperture;
      const cross=o.dimensions.filter((_,i)=>i!=='xyz'.indexOf(axis));
      const nearEdge=center.map((v,i)=>0.5-Math.abs(v)-size[i]/2);
      check(o.primitive==='cube'&&nearEdge.every(v=>v>=-1e-9)&&nearEdge.filter(v=>v<=1e-9).length<=1
        &&cross.every((length,i)=>length*size[i]>=1e-6&&length*(1-size[i])>=1e-6),
        '白模通口须位于方形工作面以内并保留侧壁，缺口最多接一条边');
    }
    check(o.parentId===null||ids.has(o.parentId),'白模父对象不存在');
    if(o.physicalOwnerId){
      const owner=scene.objects.find(part=>part.id===o.physicalOwnerId);
      check(o.role==='actor'&&o.parentId===null&&owner&&owner!==o&&owner.role==='actor'&&!owner.physicalOwnerId,'白模独立驱动部件的归属必须指向另一角色根');
      const seen=new Set<string>();
      for(let part:typeof owner|undefined=owner;part;part=scene.objects.find(p=>p.id===(part!.parentId||part!.physicalOwnerId))){
        check(part!==o&&!seen.has(part.id),'白模部件归属与父级形成循环');seen.add(part.id);
      }
    }

    const seen=new Set([o.id]);let parent=o.parentId;
    while(parent){check(!seen.has(parent),'白模父级存在循环');seen.add(parent);parent=scene.objects.find(row=>row.id===parent)!.parentId;}
    check(o.keys[0].frame===1,'白模对象需从第 1 帧定义姿态');
    let prior=0;
    for(const key of o.keys){check(key.frame>prior&&key.frame<=scene.frameCount,'白模对象关键帧乱序或超出片段');prior=key.frame;}
    keyCount+=o.keys.length;
    if(o.colorKeys){
      check(o.colorKeys[0].frame===1,'白模颜色轨道需从第 1 帧定义');
      let prior=0;for(const k of o.colorKeys){check(k.frame>prior&&k.frame<=scene.frameCount,'白模颜色关键帧乱序或超出片段');prior=k.frame;}
      keyCount+=o.colorKeys.length;
    }
  }
  let next=1;
  for(const shot of scene.shots){
    check(shot.startFrame===next&&shot.endFrame>=shot.startFrame&&shot.endFrame<=scene.frameCount,'白模镜头区间存在间隙、重叠或越界');
    if(shot.motionBeats)checkPrevisBeatRanges(shot,ids);
    const sight=shot.actionSightTargets||[];
    check(new Set(sight.map(target=>target.objectId)).size===sight.length,`白模镜头 ${shot.id} 的动作观察对象重复`);
    for(const target of sight)check(ids.has(target.objectId)&&target.frames.every(frame=>frame>=shot.startFrame&&frame<=shot.endFrame),
      `白模镜头 ${shot.id} 的动作观察对象 ${target.objectId} 不存在或帧越界`);
    if(shot.qaFrames){
      const {start,contact,end}=shot.qaFrames;
      check(shot.startFrame<=start&&start<=contact&&contact<=end&&end<=shot.endFrame,
        `白模镜头 ${shot.id} 的 qaFrames 应在第 ${shot.startFrame}–${shot.endFrame} 帧内按 start、contact、end 排列，收到 ${start}、${contact}、${end}`);
    }
    check(shot.keys[0].frame===shot.startFrame&&shot.keys.at(-1)!.frame===shot.endFrame,'白模相机关键帧必须覆盖本镜首尾');
    let prior=shot.startFrame-1;
    for(const key of shot.keys){
      check(key.frame>prior&&key.frame<=shot.endFrame,'白模相机关键帧乱序或越界');prior=key.frame;
      check(Math.hypot(...key.position.map((n,i)=>n-key.target[i]))>1e-6,'白模相机位置不能与观察目标重合');
    }
    keyCount+=shot.keys.length;next=shot.endFrame+1;
  }
  check(next===scene.frameCount+1,'白模相机未覆盖整段');check(keyCount<=20000,'白模关键帧过多');
  return scene;
}

/** Plan durations are seconds, while Blender's inclusive frame intervals start at one. */
export function validatePrevisShotTiming(shots:unknown,scene:PrevisScene):void {
  check(Array.isArray(shots)&&shots.length===scene.shots.length,'白模计划与场景的镜头数量不一致，请按当前片段重新规划');
  let seconds=0,endFrame=0;
  for(const [index,camera] of scene.shots.entries()){
    const planned=shots[index];
    check(planned?.id===camera.id,`白模第 ${index+1} 镜的计划与场景 ID 或顺序不一致，请重新规划`);
    check(Number.isFinite(planned.duration_sec)&&planned.duration_sec>0,`白模镜头 ${camera.id} 缺少有效计划时长`);
    const startFrame=endFrame+1;
    seconds+=planned.duration_sec;
    const frames=seconds*scene.fps;
    // Decimal seconds can place an exact half-frame a few ULPs below its boundary.
    endFrame=Math.round(frames+Number.EPSILON*Math.max(1,frames)*4);
    check(camera.startFrame===startFrame&&camera.endFrame===endFrame,
      `白模镜头 ${camera.id} 的计划切点为第 ${startFrame}–${endFrame} 帧，场景为第 ${camera.startFrame}–${camera.endFrame} 帧，请重新规划`);
  }
}

/** Shell-free child runner. Abort/timeout waits for process exit before returning. */
export async function runPrevisProcess(executable:string,args:string[],options:{cwd:string;signal:AbortSignal;timeoutMs?:number;onLine?:(line:string)=>void}):Promise<string>{
  const env:NodeJS.ProcessEnv={PATH:process.env.PATH,HOME:os.homedir(),TMPDIR:process.env.TMPDIR,LANG:'en_US.UTF-8',PYTHONNOUSERSITE:'1'};
  let result: Awaited<ReturnType<typeof runManagedProcess>>;
  try {result=await runManagedProcess(executable,args,{cwd:options.cwd,env,signal:options.signal,timeoutMs:options.timeoutMs??20*60_000,killGraceMs:2000,stdoutLimit:4000,stderrLimit:4000,onLine:options.onLine});}
  catch(error){if(error instanceof ProcessStoppedError)throw error.kind==='aborted'?options.signal.reason||new Error('白模制作已取消'):new Error('白模执行超时，已保存当前日志');throw error;}
  if(result.code!==0)throw new PrevisProcessExit(result.signal,result.code,result.tail);
  return result.tail;
}
export async function findBlender(signal:AbortSignal,explicit?:string):Promise<{path:string;version:string}>{
  const candidates=explicit?[explicit]:[
    '/Applications/Blender.app/Contents/MacOS/Blender',
    path.join(os.homedir(),'Applications/Blender.app/Contents/MacOS/Blender'),
    path.join(os.homedir(),'Library/Application Support/Steam/steamapps/common/Blender/Blender.app/Contents/MacOS/Blender'),
    '/opt/homebrew/bin/blender','/usr/local/bin/blender','/usr/bin/blender',
  ];
  for(const candidate of candidates){
    signal.throwIfAborted();
    try {
      check(path.isAbsolute(candidate),'Blender 必须使用绝对路径');await fs.access(candidate,constants.X_OK);
      const real=await fs.realpath(candidate),handle=await fs.open(real,'r');let header:Buffer;
      try {header=Buffer.alloc(4);await handle.read(header,0,4,0);}finally{await handle.close();}
      // A launcher script is not a background Blender executable.
      check(['cffaedfe','cefaedfe','feedfacf','feedface','cafebabe','bebafeca','7f454c46'].includes(header.toString('hex'))||header.subarray(0,2).toString()==='MZ','此文件不是 Blender 二进制');
      const output=await runPrevisProcess(real,['--version'],{cwd:os.tmpdir(),signal,timeoutMs:15_000});
      const version=/\bBlender\s+([\d.]+[^\r\n]*)/.exec(output)?.[1];check(version,'无法识别 Blender 版本');return {path:real,version};
    }catch(error){signal.throwIfAborted();if(explicit)throw error;}
  }
  throw new Error('未找到可后台运行的 Blender。请安装 Blender；Steam 桌面启动图标本身不能执行白模。');
}
function contained(root:string,target:string){const rel=path.relative(root,target);return !!rel&&!rel.startsWith('..'+path.sep)&&rel!=='..'&&!path.isAbsolute(rel);}
async function safeWorkspace(root:string,directory:string){
  check(path.isAbsolute(root)&&path.isAbsolute(directory),'白模工作区必须使用绝对路径');
  const realRoot=await fs.realpath(root);check(contained(path.resolve(root),path.resolve(directory))||contained(realRoot,path.resolve(directory)),'白模工作区必须位于本项目目录内');
  // Reject symlink ancestors before mkdir, preventing writes through an escaping parent.
  let ancestor=path.resolve(directory);
  while(true){try{const real=await fs.realpath(ancestor);check(real===realRoot||contained(realRoot,real),'白模工作区链接指向项目外');break;}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;ancestor=path.dirname(ancestor);}}
  await fs.mkdir(directory,{recursive:true});const real=await fs.realpath(directory);check(contained(realRoot,real),'白模工作区越界');return real;
}
export interface PrevisRenderInput {
  directory:string;allowedRoot:string;resourcesDir:string;scene:PrevisScene;
  sightTargets?:PrevisSightTarget[];
  setOnlyShotIds?:readonly string[];
  cameraRevisionShotId?:string;
  ffmpeg:string;ffprobe:string;signal:AbortSignal;onProgress?:(message:string)=>void;blenderPath?:string;
}
export async function renderPrevis(input:PrevisRenderInput):Promise<PrevisRenderResult>{
  input.signal.throwIfAborted();const scene=preparePrevisGeometry(validatePrevisScene(input.scene));
  const workspace=await safeWorkspace(input.allowedRoot,input.directory);
  if(process.platform==='darwin')await checkMacPrevisGraphics(input.signal);
  const blender=await findBlender(input.signal,input.blenderPath);
  const script=path.join(input.resourcesDir,'frame','previs-render.py');await fs.access(script);
  // Each attempt has its own output directory: old input MP4s cannot become new results.
  const directory=path.join(workspace,'render-'+randomUUID());await fs.mkdir(directory);
  const frames=path.join(directory,'frames');await fs.mkdir(frames);
  const scenePath=path.join(directory,'scene.json'),blendPath=path.join(directory,'scene.blend'),videoPath=path.join(directory,'preview.mp4'),reportPath=path.join(directory,'report.json'),logPath=path.join(directory,'render.log');
  await fs.writeFile(scenePath,JSON.stringify(scene,null,2));
  // A separate matched plate needs both set geometry and something to remove.
  const setOnly=scene.objects.some(o=>o.role==='environment'&&!o.parentId)&&scene.objects.some(o=>o.role!=='environment')
    ?scene.shots.flatMap(shot=>input.setOnlyShotIds?.includes(shot.id)&&shot.qaFrames?[{shot:shot.id,frame:shot.qaFrames.contact}]:[])
    :[];
  if(setOnly.length)await fs.writeFile(path.join(directory,'set-only-samples.json'),JSON.stringify(setOnly));
  if(input.sightTargets?.length)await fs.writeFile(path.join(directory,'sight-targets.json'),JSON.stringify(input.sightTargets));
  const log=await fs.open(logPath,'wx');let logWrites=Promise.resolve();let bytes=0;
  const line=(message:string)=>{
    if(bytes<8*1024*1024){
      bytes+=Buffer.byteLength(message)+1;
      logWrites=logWrites.then(async()=>{await log.write(message+'\n');});
    }
    const frame=/^PREVIS frame (\d+)\/(\d+)$/.exec(message.trim());
    if(frame)input.onProgress?.(`渲染白模 · ${frame[1]} / ${frame[2]} 帧`);
  };
  try {
    const auditPath=path.join(directory,'audit.json');
    try{
      const args=['--background','--factory-startup','--disable-autoexec','--python-exit-code','1','--python',script,'--',scenePath,directory];
      if(process.platform==='darwin'){
        await macPrevisRenderGuard.launch(blender.path,input.signal,firstFrame=>runPrevisProcess(blender.path,args,{
          cwd:directory,signal:input.signal,onLine:message=>{if(/^PREVIS frame 1\//.test(message))firstFrame();line(message);},
        }));
      }else await runPrevisProcess(blender.path,args,{cwd:directory,signal:input.signal,onLine:line});
    }catch(error){
      input.signal.throwIfAborted();
      const audit=await readPrevisAudit(auditPath,scene).catch(()=>undefined);
      if(audit?.status==='failed')throw new PrevisGeometryFailure(audit,auditPath);
      if(input.sightTargets?.length){
        const findings:PrevisOcclusion[]=await fs.readFile(path.join(directory,'occlusion.json'),'utf8').then(text=>JSON.parse(text)).catch(()=>[]);
        if(findings.length){
          const failure=new PrevisOcclusionFailure(findings,directory);
          const images=await Promise.all(failure.imagePaths.map(file=>fs.stat(file).catch(()=>undefined)));
          if(images.every(stat=>stat?.isFile()&&stat.size>0))throw failure;
        }
      }
      throw error;
    }
    const audit=await readPrevisAudit(auditPath,scene);
    if(audit.status==='failed')throw new PrevisGeometryFailure(audit,auditPath);
    check((await fs.stat(blendPath)).size>0,'白模工程未生成');
    // Every expected frame must decode; stale, missing or corrupt frame sets never publish a video.
    for(let frame=1;frame<=scene.frameCount;frame++){
      input.signal.throwIfAborted();const file=path.join(frames,String(frame).padStart(6,'0')+'.png');
      const info=await sharp(file).metadata();check(info.width===scene.width&&info.height===scene.height,'白模帧尺寸异常');await sharp(file).stats();
    }
    let motionAudit:Awaited<ReturnType<typeof auditPrevisMotion>>|undefined;
    if(scene.shots.some(shot=>shot.motionBeats)){
      const samples:ProxyMotionSample[]=JSON.parse(await fs.readFile(path.join(directory,'motion-samples.json'),'utf8'));
      const file=(frame:number)=>path.join(frames,String(frame).padStart(6,'0')+'.png');
      motionAudit=await auditPrevisMotion(scene,samples,async frame=>{
        input.signal.throwIfAborted();
        return sharp(file(frame)).resize({width:320,height:320,fit:'inside',withoutEnlargement:true}).toColourspace('srgb').removeAlpha().raw().toBuffer();
      });
      await fs.writeFile(path.join(directory,'motion-audit.json'),JSON.stringify(motionAudit,null,2));
      const actionable=motionAudit.findings.filter(row=>!input.cameraRevisionShotId||row.shotId===input.cameraRevisionShotId);
      if(actionable.length){
        const evidence=[...new Set(actionable.map(row=>file(Math.floor((row.firstFrame+row.lastFrame)/2))))];
        throw new PrevisMotionFailure(actionable,evidence.slice(0,8));
      }
    }
    input.onProgress?.('正在编码并完整解码检查白模视频');
    await runPrevisProcess(input.ffmpeg,['-hide_banner','-loglevel','error','-nostdin','-framerate',String(scene.fps),'-start_number','1','-i',path.join(frames,'%06d.png'),'-frames:v',String(scene.frameCount),'-c:v','libx264','-pix_fmt','yuv420p','-movflags','+faststart','-y',videoPath],{cwd:directory,signal:input.signal,onLine:line});
    const metadataText=await runPrevisProcess(input.ffprobe,['-v','error','-count_frames','-show_entries','stream=codec_type,width,height,avg_frame_rate,nb_read_frames:format=duration','-of','json',videoPath],{cwd:directory,signal:input.signal,timeoutMs:60_000});
    const metadata=JSON.parse(metadataText),stream=metadata.streams?.find((s:{codec_type:string})=>s.codec_type==='video');
    check(stream&&stream.width===scene.width&&stream.height===scene.height&&Number(stream.nb_read_frames)===scene.frameCount,'白模视频实际帧数或画幅与计划不符');
    const [num,den]=String(stream.avg_frame_rate).split('/').map(Number);check(Math.abs(num/den-scene.fps)<.0001,'白模视频实际帧率不符');
    check(Math.abs(Number(metadata.format?.duration)-scene.frameCount/scene.fps)<1/scene.fps,'白模视频实际时长不符');
    await runPrevisProcess(input.ffmpeg,['-hide_banner','-loglevel','error','-xerror','-nostdin','-i',videoPath,'-map','0:v:0','-f','null','-'],{cwd:directory,signal:input.signal,timeoutMs:60_000,onLine:line});
    const geometry=JSON.parse(await fs.readFile(path.join(directory,'geometry-report.json'),'utf8'));
    const previews:number[]=geometry.frames.map((row:{frame:number})=>row.frame);
    const previewPaths=previews.map(n=>path.join(frames,String(n).padStart(6,'0')+'.png'));
    const previewSamples=previews.map(frame=>previsPreviewSample(scene.shots,frame));
    const setOnlyFrames=await Promise.all(setOnly.map(async sample=>{
      const filePath=path.join(directory,'set-only',String(sample.frame).padStart(6,'0')+'.png');
      const bytes=await fs.readFile(filePath),info=await sharp(bytes).metadata();
      check(info.width===scene.width&&info.height===scene.height,'白模空景采样尺寸异常');await sharp(bytes).stats();
      return {...sample,filePath,hash:createHash('sha256').update(bytes).digest('hex')};
    }));
    const internalFrames={...(setOnlyFrames.length?{setOnlyFrames}:{}),
      ...(motionAudit?{motionEvidence:summarizePrevisMotion(motionAudit,scene.fps)}:{})};
    const videoHash=createHash('sha256').update(await fs.readFile(videoPath)).digest('hex');
    const blendHash=createHash('sha256').update(await fs.readFile(blendPath)).digest('hex');
    const warnings=['几何自查只覆盖已建模的实体、已知支撑和有依据的尺寸；不代替成片视觉验收。','工作室照明和代理纯色仅用于预演，不代表正式影片光影与外观。'];
    await fs.writeFile(reportPath,JSON.stringify({version:'1.0',renderer:'declarative-blender-v1',blenderVersion:blender.version,videoHash,sceneHash:createHash('sha256').update(JSON.stringify(scene)).digest('hex'),blendHash,metadata,decodedFrames:scene.frameCount,previewFrames:previews,previewSamples,...internalFrames,geometry,geometryAudit:audit,motionAudit,warnings,visualReview:'pending',physicsReview:audit.status,externalDependencies:[]},null,2));
    input.signal.throwIfAborted();return {videoPath,blendPath,videoHash,blendHash,fps:scene.fps,duration:scene.frameCount/scene.fps,frameStart:1,frameEnd:scene.frameCount,reportPath,logPath,previewPaths,warnings,...internalFrames};
  }catch(error){throw Object.assign(error instanceof Error?error:new Error(String(error)),{logPath});}
  finally{await logWrites;await log.close();}
}
