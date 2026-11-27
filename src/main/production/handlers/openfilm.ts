import { promises as fs } from "node:fs";
import path from "node:path";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import sharp from "sharp";
import { confined, ensure } from "../../core/files";
import { OPENFILM_EDIT_BRIEF_VERSION, OPENFILM_SPEED_MAX, OPENFILM_SPEED_MIN, type OpenFilmEditOperation, type OpenFilmInspectResult, type OpenFilmProjectInfo } from "../../../shared/openfilm-types";
import type {ProductionProject} from "../../../shared/production-types";
import { UNHANDLED } from "../contracts";
import type { OpenFilmActionPort } from "../editing-ports";
import { currentOpenFilmSignature, freezeOpenFilmExport, openFilmBriefSourceSignature, openFilmMediaSourceSignature, openFilmRoot, prepareOpenFilm, readOpenFilm, saveOpenFilm } from "../openfilm";
import {projectSkillApplicationInstructions} from "../skill-context";
import {renderProceduralScore,type ProceduralScorePlan} from "../frame/procedural-score";
import { number, record, text } from "../validation";
import { probeMedia } from "../timeline-validation";
import { inspectVideoMedia,videoDisplaySize } from "../media-validation";
import { draftMode, freezeAutomation } from "../automation";
import {getFrameProgram} from '../frame/state';
import {frameProgramSourceProject} from '../frame/story-source';
import {hasFrameAutomationContext} from '../frame/automation-context';
import {createTaskRepository} from '../repositories';

let hostChain = Promise.resolve();
const execFileAsync=promisify(execFile);
async function withHostExclusive<T>(work: () => Promise<T>): Promise<T> {
  const previous = hostChain;
  let release!: () => void;
  hostChain = new Promise<void>((resolve) => { release = resolve; });
  await previous;
  try { return await work(); }
  finally { release(); }
}

function currentEditProject(runtime:OpenFilmActionPort,projectId:string,sourceSignature:string):ProductionProject {
  const fresh=runtime.getProject(projectId);
  ensure(!fresh.archivedAt&&editSourceSignature(runtime,fresh)===sourceSignature,"剪辑处理期间素材来源或画幅已变化，请重新读取工程；项目新修改已保留");
  return fresh;
}
const editSourceSignature=(runtime:OpenFilmActionPort,project:ProductionProject)=>project.frame?openFilmMediaSourceSignature(runtime,project):openFilmBriefSourceSignature(runtime,project);
function editNarrative(project:ProductionProject):ProductionProject {
  const program=getFrameProgram(project);
  return program?frameProgramSourceProject(project,program):project;
}
function commitEditState(runtime:OpenFilmActionPort,projectId:string,sourceSignature:string,info:OpenFilmProjectInfo,reset:boolean,patch:Partial<ProductionProject>={}) {
  const fresh=currentEditProject(runtime,projectId,sourceSignature);
  Object.assign(fresh,patch);
  fresh.openFilm={projectPath:path.relative(runtime.projectRoot(fresh.id),openFilmRoot(runtime,fresh)),filmPath:path.join(path.relative(runtime.projectRoot(fresh.id),openFilmRoot(runtime,fresh)),"film.html"),hash:info.hash||"",dependencyHash:info.dependencyHash,aspectRatio:info.aspectRatio,updatedAt:runtime.timestamp()};
  if(reset)runtime.resetStages(fresh,"edit");
  return runtime.saveProject(fresh);
}

const operation = (value: unknown): OpenFilmEditOperation => {
  const row = record(value);
  const type = text(row.type, "编辑操作", 30);
  if (type === "sync-sources") return { type };
  if (type === "restore") return { type, recoveryId: text(row.recoveryId, "恢复点", 100) };
  if (type === "trim") return { type, clipId: text(row.clipId, "片段 ID"), inSeconds: number(row.inSeconds, "入点", 0, 86400), outSeconds: number(row.outSeconds, "出点", 0, 86400) };
  if (type === "speed") return { type, clipId: text(row.clipId, "片段 ID"), speed: number(row.speed, "播放速度", OPENFILM_SPEED_MIN, OPENFILM_SPEED_MAX) };
  if (type === "volume") return { type, clipId: text(row.clipId, "片段 ID"), volume: number(row.volume, "音量", 0, 2) };
  if (type === "fade") return {type,clipId:text(row.clipId,"片段 ID"),fadeInSeconds:number(row.fadeInSeconds,"淡入时长",0,30),fadeOutSeconds:number(row.fadeOutSeconds,"淡出时长",0,30)};
  if (type === "transition") {
    const kind=text(row.kind,"转场类型",30);
    ensure(["dissolve","crossfade","dip-black","dip-white","fade-in","fade-out"].includes(kind),"转场类型无效");
    return {type,kind:kind as "dissolve"|"crossfade"|"dip-black"|"dip-white"|"fade-in"|"fade-out",...(typeof row.fromClipId==="string"&&row.fromClipId?{fromClipId:row.fromClipId}:{}),...(typeof row.toClipId==="string"&&row.toClipId?{toClipId:row.toClipId}:{}),durationSeconds:number(row.durationSeconds,"转场时长",.05,10)};
  }
  if (type === "music-volume") return { type, volume: number(row.volume, "配乐音量", 0, 2) };
  if (type === "order") {
    ensure(Array.isArray(row.clipIds) && row.clipIds.every((id) => typeof id === "string"), "片段顺序无效");
    return { type, clipIds: row.clipIds as string[] };
  }
  throw new Error("不支持的 OpenFilm 编辑操作");
};

const autoEditSchema={
  type:"object",
  properties:{
    summary:{type:"string"},
    operations:{
      type:"array",
      minItems:0,
      maxItems:100,
      items:{
        type:"object",
        properties:{
          type:{type:"string",enum:["trim","speed","volume","fade","transition","order","music-volume","sync-sources"]},
          kind:{type:"string",enum:["dissolve","crossfade","dip-black","dip-white","fade-in","fade-out"]},
          fromClipId:{type:"string"},
          toClipId:{type:"string"},
          durationSeconds:{type:"number"},
          clipId:{type:"string"},
          inSeconds:{type:"number"},
          outSeconds:{type:"number"},
          speed:{type:"number"},
          volume:{type:"number"},
          fadeInSeconds:{type:"number"},
          fadeOutSeconds:{type:"number"},
          clipIds:{type:"array",items:{type:"string"}},
        },
        required:["type"],
        additionalProperties:false,
      },
    },
    music:{
      type:"object",
      properties:{
        mode:{type:"string",enum:["none","keep","generate"]},
        bpm:{type:"number",minimum:50,maximum:180},
        rootMidi:{type:"integer",minimum:28,maximum:72},
        scale:{type:"string",enum:["minorPentatonic","majorPentatonic","minor"]},
        volume:{type:"number",minimum:0,maximum:.8},
        sections:{type:"array",minItems:1,maxItems:8,items:{type:"object",properties:{startSec:{type:"number"},endSec:{type:"number"},intensity:{type:"number"},mood:{type:"string"}},required:["startSec","endSec","intensity"],additionalProperties:false}},
      },
      required:["mode","bpm","rootMidi","scale","volume","sections"],
      additionalProperties:false,
    },
  },
  required:["summary","operations","music"],
  additionalProperties:false,
};

const editBriefSchema={
  type:"object",
  properties:{
    summary:{type:"string"},
    targetDurationSeconds:{type:"number",minimum:0.1,maximum:86400},
    mustKeep:{type:"array",maxItems:12,items:{type:"string"}},
    tighten:{type:"array",maxItems:12,items:{type:"string"}},
    speedNotes:{type:"array",maxItems:10,items:{type:"string"}},
    orderNotes:{type:"array",maxItems:6,items:{type:"string"}},
    soundNotes:{type:"array",maxItems:8,items:{type:"string"}},
    transitions:{
      type:"array",
      maxItems:8,
      items:{
        type:"object",
        properties:{
          fromClipId:{type:"string"},
          toClipId:{type:"string"},
          kind:{type:"string",enum:["dissolve","crossfade","dip-black","dip-white","fade-in","fade-out"]},
          reason:{type:"string"},
        },
        required:["kind","reason"],
        additionalProperties:false,
      },
    },
    music:{type:"string"},
    reviewPoints:{type:"array",maxItems:8,items:{type:"string"}},
  },
  required:["summary","targetDurationSeconds","mustKeep","tighten","speedNotes","orderNotes","soundNotes","transitions","music","reviewPoints"],
  additionalProperties:false,
};

async function editReferenceContext(runtime:OpenFilmActionPort,project:ProductionProject){
  const root=path.join(runtime.options.resourcesDir||path.resolve("resources"),"frame","content","openfilm-editor");
  const [method,briefMethod,autoEditMethod,skill]=await Promise.all([
    fs.readFile(path.join(root,"SKILL.md"),"utf8"),
    fs.readFile(path.join(root,"references","host-edit-brief.md"),"utf8"),
    fs.readFile(path.join(root,"references","host-auto-edit.md"),"utf8"),
    projectSkillApplicationInstructions(runtime,project,"edit"),
  ]);
  return {
    method,
    briefMethod,
    autoEditMethod,
    skill,
    skillText:skill||"未绑定额外风格 Skill；按项目原稿和 OpenFilm 方法执行。",
  };
}

function editClipContext(project:ProductionProject,info:OpenFilmProjectInfo){
  const program=project.frame?.programs.find(item=>item.id===project.frame?.selectedProgramId);
  const clips=info.clips.slice().sort((first,second)=>first.at-second.at).map(clip=>{
    const segment=program?.segments.find(item=>item.id===clip.sourceId);
    const shots=(segment?.sourceShotIds||(clip.shotId?[clip.shotId]:[])).map(id=>project.shots.find(shot=>shot.id===id)).filter(Boolean);
    return {
      id:clip.id,
      title:clip.title,
      at:clip.at,
      inSeconds:clip.inSeconds,
      outSeconds:clip.outSeconds,
      duration:clip.durationSeconds,
      speed:clip.speed,
      speechProtected:clip.speechProtected,
      hasAudio:clip.hasAudio,
      volume:clip.volume,
      locked:clip.locked,
      status:clip.status,
      source:shots.length?{
        title:segment?.title||clip.title,
        sourceUnitIds:segment?.sourceUnitIds,
        shots:shots.map(shot=>({
          title:shot!.title,
          action:shot!.action,
          continuity:shot!.continuity,
          dialogue:shot!.dialogue,
        })),
      }:undefined,
    };
  });
  return {
    program,
    clips,
    pacing:project.frame?.scriptSettings?.pacing?.stage_weights||[],
    targetDuration:project.frame?.scriptSettings?.targetDurationSec,
  };
}

function briefRows(value:unknown,maximum:number){
  if(!Array.isArray(value))return [];
  return value.flatMap(item=>typeof item==="string"&&item.trim()?[`- ${item.trim().slice(0,500)}`]:[]).slice(0,maximum);
}

function formatEditBrief(parsed:Record<string,unknown>,clipTitles:Map<string,string>,currentDuration:number){
  const summary=text(parsed.summary,"剪辑要求摘要",2000);
  const target=number(parsed.targetDurationSeconds,"目标时长",.1,86400);
  const mustKeep=briefRows(parsed.mustKeep,12);
  const tighten=briefRows(parsed.tighten,12);
  const speedNotes=briefRows(parsed.speedNotes,10);
  const orderNotes=briefRows(parsed.orderNotes,6);
  const soundNotes=briefRows(parsed.soundNotes,8);
  const reviewPoints=briefRows(parsed.reviewPoints,8);
  const rawTransitions=Array.isArray(parsed.transitions)?parsed.transitions:[];
  const transitions=rawTransitions.slice(0,8).flatMap(value=>{
    const row=record(value);
    const kind=text(row.kind,"转场类型",30);
    if(!["dissolve","crossfade","dip-black","dip-white","fade-in","fade-out"].includes(kind))return [];
    const reason=text(row.reason,"转场理由",500);
    const from=typeof row.fromClipId==="string"?clipTitles.get(row.fromClipId):undefined;
    const to=typeof row.toClipId==="string"?clipTitles.get(row.toClipId):undefined;
    const boundary=from&&to?`${from} → ${to}`:from?`${from} 出点`:to?`${to} 入点`:"项目边界";
    return [`- ${boundary}：${kind}。${reason}`];
  });
  const music=text(parsed.music,"配乐方向",1000);
  const section=(title:string,rows:string[],fallback:string)=>[
    title,
    ...(rows.length?rows:[`- ${fallback}`]),
    "",
  ];
  return [
    "剪辑目标",
    `- ${summary}`,
    `- 目标成片时长：${target.toFixed(1)} 秒；生成时工程时长：${currentDuration.toFixed(1)} 秒。`,
    "",
    ...section("必须保留",mustKeep,"保留推动剧情、动作因果、关键反应和对白的片段。"),
    ...section("可压缩与节奏",tighten,"只压缩没有信息量的首尾等待、重复起势和动作完成后的空余。"),
    ...section("调速",speedNotes,"只为允许调速的视频或音频片段指定播放倍速；普通对白和关键同期声保持原速，确需改变时写明片段、倍速和原因。"),
    ...section("顺序",orderNotes,"默认保持现有叙事顺序；只有明确因果要求时才调整。"),
    ...section("声音",soundNotes,"对白和关键动作声必须可理解，普通连续动作之间保持直切。"),
    ...section("转场",transitions,"只在叙事阶段转折、时间跳跃或明显情绪切换处使用当前支持的真实转场。"),
    "配乐",
    `- ${music}`,
    "",
    ...section("人工重点",reviewPoints,"完成后重点检查动作完整性、节奏断点、声音衔接和转场位置。"),
    "执行边界",
    "- 只修改当前 OpenFilm 工程中真实存在的片段。",
    "- 不新增不存在的画面、台词、字幕、素材或转场。",
    "- 保持剧情连贯；若修改会影响理解下一镜，必须保留必要动作、反应和声音。",
  ].join("\n").trim();
}

async function generateEditBrief(runtime:OpenFilmActionPort,project:ProductionProject,input:Record<string,unknown>){
  let info=await readOpenFilm(runtime,project);
  if(!info.exists)info=await prepareOpenFilm(runtime,project);
  ensure(info.videoGatePassed,"请先准备完整的当前视频片段，再生成剪辑要求");
  ensure(info.hash&&info.clips.length,"当前 OpenFilm 工程没有可剪辑片段");
  ensure(info.issues.every(issue=>issue.severity!=="error"),info.issues.map(issue=>issue.message).join("；"));
  const sourceSignature=openFilmBriefSourceSignature(runtime,project);
  if(project.openFilmBrief?.version===OPENFILM_EDIT_BRIEF_VERSION&&project.openFilmBrief.sourceSignature===sourceSignature&&input.regenerate!==true)return readOpenFilm(runtime,project);
  const narrative=editNarrative(project);
  const context=editClipContext(narrative,info),reference=await editReferenceContext(runtime,narrative);
  const instruction=typeof input.instruction==="string"?input.instruction.trim().slice(0,3500):"";
  const prompt=`${reference.method}

${reference.briefMethod}

项目 Skill（剪辑阶段完整适用规则）：
${reference.skillText}

当前项目原稿：
${narrative.script}

项目框架：
${JSON.stringify(narrative.projectFramework||null)}

当前片段与来源：
${JSON.stringify(context.clips)}
片段已按当前叙事位置列示。

目标节奏：
${JSON.stringify({target_duration_sec:context.targetDuration,stage_weights:context.pacing,current_duration_sec:info.duration})}

本次补充要求：
${instruction||"无额外要求；以项目原稿、目标时长和片段实际内容为准。"}

可用转场：dissolve、crossfade、dip-black、dip-white、fade-in、fade-out。
音频保护：speechProtected=true 的片段没有已核实的对白时间点，禁止缩短其入出点、改变速度、降低音量、增加淡出或叠化；需要这些修改时说明人工在编辑器核对声音后完成。画面采样不证明声音。
配乐方式：${input.musicMode || "keep"}。keep保留当前配乐（没有时不新增），none只移除配乐而保留对白和音效，generate才创建新配乐；保留明确的0音量。music.mode须遵循此选择。
可用播放速度：${OPENFILM_SPEED_MIN}× 到 ${OPENFILM_SPEED_MAX}×。`;
  const core=runtime.options.core,run=core.runFrame||core.runConversation||core.runProduction;
  ensure(run,"请先配置文字模型");
  const raw=run===core.runFrame
    ? (await core.runFrame!.call(core,runtime.projectRoot(project.id),prompt,editBriefSchema,{images:[],stage:"剪辑要求"})).text
    : run===core.runConversation
      ? (await core.runConversation!.call(core,runtime.projectRoot(project.id),prompt,editBriefSchema,{images:[],stage:"剪辑要求"})).text
      : (await core.runProduction!.call(core,runtime.projectRoot(project.id),prompt,editBriefSchema)).text;
  let parsed:Record<string,unknown>;
  try{parsed=record(JSON.parse(raw.trim().replace(/^```(?:json)?\s*/i,"").replace(/\s*```$/,"")));}catch{throw new Error("Codex 没有返回完整的剪辑要求，现有要求和时间线均未修改");}
  const clipTitles=new Map(info.clips.map(clip=>[clip.id,clip.title]));
  const textValue=formatEditBrief(parsed,clipTitles,info.duration);
  const fresh=runtime.getProject(project.id);
  ensure(!fresh.archivedAt&&openFilmBriefSourceSignature(runtime,fresh)===sourceSignature,"剪辑资料已变化，请重新读取工程");
  ensure(JSON.stringify(fresh.openFilmBrief)===JSON.stringify(project.openFilmBrief),"编写期间剪辑要求已修改，已保留最新要求，请重新读取");
  fresh.openFilmBrief={version:OPENFILM_EDIT_BRIEF_VERSION,text:textValue,sourceSignature,generatedAt:runtime.timestamp()};
  runtime.saveProject(fresh);
  return readOpenFilm(runtime,fresh);
}

async function autoEdit(runtime:OpenFilmActionPort,project:ProductionProject,input:Record<string,unknown>){
  const originalBrief=JSON.stringify(project.openFilmBrief),originalMusic=JSON.stringify([project.musicPath,project.musicVolume]);
  let info=await readOpenFilm(runtime,project);
  if(!info.exists)info=await prepareOpenFilm(runtime,project);
  ensure(info.videoGatePassed,"请先准备完整的当前视频片段，再让 Codex 初剪");
  ensure(info.hash&&info.clips.length,"当前 OpenFilm 工程没有可剪辑片段");
  ensure(info.issues.every(issue=>issue.severity!=="error"),info.issues.map(issue=>issue.message).join("；"));
  const inspectionId=runtime.uid(),inspectionDirectory=await confined(runtime.projectRoot(project.id),`frame/edit-inspection/${inspectionId}`,true);
  await fs.mkdir(inspectionDirectory,{recursive:true});
  const sampledCandidates=await Promise.all(info.clips.filter(clip=>clip.status!=="missing"&&!clip.locked).slice(0,12).map(async clip=>{
    if(!runtime.options.ffmpeg||!/\.(?:mp4|mov|mkv|webm|m4v)$/i.test(clip.src))return undefined;
    try{
      const source=await confined(runtime.projectRoot(project.id),path.posix.join("edit/openfilm",clip.src));
      const duration=clip.outSeconds-clip.inSeconds;
      if(!(duration>0))return undefined;
      const times=[0.15,0.5,0.8].map(ratio=>clip.inSeconds+duration*ratio);
      const settled=await Promise.allSettled(times.map(async (time,index)=>{
        const filename=path.join(inspectionDirectory,`${clip.id.replace(/[^a-zA-Z0-9_-]/g,"_")}-${index}.jpg`);
        await execFileAsync(runtime.options.ffmpeg!,["-y","-v","error","-ss",time.toFixed(3),"-i",source,"-frames:v","1","-vf","scale=640:-2",filename]);
        await fs.access(filename);
        return filename;
      }));
      const frames=settled.filter((item):item is PromiseFulfilledResult<string>=>item.status==="fulfilled").map(item=>item.value);
      if(frames.length<2)return undefined;
      const buffers=await Promise.all(frames.map(frame=>sharp(frame).resize({height:360,fit:"inside"}).jpeg({quality:88}).toBuffer()));
      const metadata=await Promise.all(buffers.map(buffer=>sharp(buffer).metadata()));
      const widths=metadata.map(item=>item.width||0);if(widths.some(width=>!width))return undefined;
      const output=path.join(inspectionDirectory,`${clip.id.replace(/[^a-zA-Z0-9_-]/g,"_")}-strip.jpg`);
      await sharp({create:{width:widths.reduce((sum,width)=>sum+width,0)+4,height:360,channels:3,background:"#111111"}}).composite(buffers.map((input,index)=>({input,left:widths.slice(0,index).reduce((sum,width)=>sum+width,0)+index*2,top:0}))).jpeg({quality:88}).toFile(output);
      return {clipId:clip.id,path:output};
    }catch{return undefined;}
  }));
  const sampledClips=sampledCandidates.filter((item):item is {clipId:string;path:string}=>Boolean(item));
  const sampledIds=new Set(sampledClips.map(item=>item.clipId));
  const sampledImages=sampledClips.map(item=>item.path);
  const hostSampled=sampledImages.length?undefined:await withHostExclusive(async()=>{
    ensure(runtime.openFilmHost,"OpenFilm 采样运行时未就绪");
    await runtime.openFilmHost.open(project.id,openFilmRoot(runtime,project));
    return runtime.openFilmHost.inspect(openFilmRoot(runtime,project));
  }).catch(()=>undefined);
  const inspectionImages=sampledImages.length?sampledImages:hostSampled?.images||[];
  const inspectionLabels=sampledClips.length
    ? sampledClips.map((item,index)=>`画面${index+1}=片段「${info.clips.find(clip=>clip.id===item.clipId)?.title||item.clipId}」前、中、后三个真实采样帧`)
    : inspectionImages.length?inspectionImages.map((_,index)=>`画面${index+1}=OpenFilm 实际采样，片段对应关系未登记，使用前须核对`):[];
  const inspectionDetail=sampledImages.length?`已从 ${sampledImages.length} 个片段各抽取前、中、后可见帧。`:hostSampled?.detail||"未取得真实画面采样";
  const narrative=editNarrative(project);
  const reference=await editReferenceContext(runtime,narrative);
  const context=editClipContext(narrative,info);
  const suppliedInstruction=typeof input.instruction==="string"?input.instruction.trim().slice(0,3500):"";
  const instruction=suppliedInstruction||project.openFilmBrief?.text||"";
  const sourceSignature = openFilmBriefSourceSignature(runtime, project);
  const mediaSourceSignature=editSourceSignature(runtime,project);
  const originalSignature = currentOpenFilmSignature(info);
  if (input.musicMode !== undefined) ensure(["none", "keep", "generate"].includes(String(input.musicMode)), "配乐方式无效");
  const prompt=`${reference.method}

${reference.autoEditMethod}

项目 Skill（剪辑阶段完整适用规则）：
${reference.skillText}

当前项目原稿：
${narrative.script}

当前片段与来源：
${JSON.stringify(context.clips)}
片段已按当前叙事位置列示。

本次初剪要求：
${instruction||"在不改变剧情因果和镜头可理解性的前提下完成第一版初剪。按建立、推进、变化、高潮、余韵重新检查节奏，保留必要动作、反应、对白和声音，裁掉没有信息量的首尾等待。"}

目标节奏：${JSON.stringify({target_duration_sec:context.targetDuration,stage_weights:context.pacing,current_duration_sec:info.duration})}。
音频保护：speechProtected=true 的片段没有已核实的对白时间点，禁止缩短其入出点、改变速度、降低音量、增加淡出或叠化；需要这些修改时说明人工在编辑器核对声音后完成。画面采样不证明声音。
配乐方式：${input.musicMode || "keep"}。keep保留当前配乐（没有时不新增），none只移除配乐而保留对白和音效，generate才创建新配乐；保留明确的0音量。music.mode须遵循此选择。
可用播放速度：${OPENFILM_SPEED_MIN}× 到 ${OPENFILM_SPEED_MAX}×。可用转场：dissolve、crossfade、dip-black、dip-white、fade-in、fade-out。

${inspectionImages.length?`已附 ${inspectionImages.length} 张真实画面证据。${inspectionLabels.join("；")}。${sampledClips.length?"每张条带从左到右依次是该片段前、中、后三个时刻。":""}`:"本次没有取得真实画面采样。"}`;
  const core=runtime.options.core,run=core.runFrame||core.runConversation||(!inspectionImages.length?core.runProduction:undefined);
  ensure(run,"请先配置文字模型");
  const raw=core.runFrame
    ? (await core.runFrame.call(core,runtime.projectRoot(project.id),prompt,autoEditSchema,{images:inspectionImages,stage:"初剪"})).text
    : core.runConversation
      ? (await core.runConversation.call(core,runtime.projectRoot(project.id),prompt,autoEditSchema,{images:inspectionImages,stage:"初剪"})).text
      : (await core.runProduction.call(core,runtime.projectRoot(project.id),prompt,autoEditSchema)).text;
  let parsed:Record<string,unknown>;
  try{parsed=record(JSON.parse(raw.trim().replace(/^```(?:json)?\s*/i,"").replace(/\s*```$/,"")));}catch{throw new Error("Codex 初剪没有返回完整 JSON，原时间线未修改");}
  const fresh = runtime.getProject(project.id);
  ensure(openFilmBriefSourceSignature(runtime, fresh) === sourceSignature && currentOpenFilmSignature(await readOpenFilm(runtime, fresh)) === originalSignature, "初剪期间剧本、视频或剪辑已变化，请重新读取后再初剪");
  ensure(JSON.stringify(fresh.openFilmBrief)===originalBrief&&JSON.stringify([fresh.musicPath,fresh.musicVolume])===originalMusic,"初剪期间剪辑要求或配乐已修改，请重新读取后合并；新修改已保留");
  project = {...fresh};
  if(instruction&&instruction!==project.openFilmBrief?.text){
    project.openFilmBrief={
      version:OPENFILM_EDIT_BRIEF_VERSION,
      text:instruction,
      sourceSignature:openFilmBriefSourceSignature(runtime,project),
      generatedAt:project.openFilmBrief?.generatedAt||runtime.timestamp(),
      editedAt:runtime.timestamp(),
    };
  }
  const summary=text(parsed.summary,"初剪说明",2000);
  ensure(Array.isArray(parsed.operations)&&parsed.operations.length<=100,"Codex 初剪没有返回实际编辑操作，原时间线未修改");
  const operations=parsed.operations.map(operation);
  for (const item of operations) {
    ensure(item.type !== "restore", "初剪不能恢复历史工程，请使用人工恢复操作");
    if(item.type==='order')ensure(item.clipIds.every(id=>sampledIds.has(id)),"整体重排包含未采样片段，缺少逐片画面证据；请人工调整或先取得对应片段采样");
    const visualIds=item.type==='transition'?[item.fromClipId,item.toClipId].filter((id):id is string=>!!id):'clipId' in item?[item.clipId]:[];
    if(['trim','speed','fade','transition'].includes(item.type))ensure(visualIds.every(id=>sampledIds.has(id)),"初剪操作涉及未采样片段，缺少该片段的画面证据；时间线未修改，请人工核对后编辑");
    for (const clip of info.clips.filter(clip => clip.speechProtected)) {
      const touches = "clipId" in item && item.clipId === clip.id;
      const destructive = touches && (item.type === "trim" && (item.inSeconds > clip.inSeconds + .001 || item.outSeconds < clip.outSeconds - .001)
        || item.type === "speed" && Math.abs(item.speed - clip.speed) > .0001
        || item.type === "volume" && item.volume < clip.volume
        || item.type === "fade" && (item.fadeInSeconds > clip.fadeInSeconds || item.fadeOutSeconds > clip.fadeOutSeconds))
        || item.type === "transition" && (item.fromClipId === clip.id || item.toClipId === clip.id);
      ensure(!destructive, `「${clip.title}」含对白或尚未核对的声音，画面采样不能确定安全切点。初剪已停止且时间线未修改；请在 OpenFilm 听取声音后人工裁切、调速或调音，再重新读取工程。`);
    }
  }
  const rawMusic=record(parsed.music);
  const musicMode = String(input.musicMode || "keep");
  ensure(["none", "keep", "generate"].includes(musicMode), "配乐方式无效");
  if (musicMode === "keep") {
    const musicIds = new Set(info.clips.filter(clip => clip.id === "music").map(clip => clip.id));
    ensure(!operations.some(item => item.type === "music-volume" || "clipId" in item && musicIds.has(item.clipId) || item.type === "transition" && (musicIds.has(item.fromClipId || "") || musicIds.has(item.toClipId || ""))), "当前选择保留配乐，初剪不能改变现有音乐混音；请明确选择生成新配乐，或在编辑器人工调音");
  }
  ensure(operations.length || musicMode !== "keep", "初剪没有实际编辑操作，原时间线未修改");
  const rawSections=Array.isArray(rawMusic.sections)?rawMusic.sections.flatMap(value=>{
    const row=record(value),start=Number(row.startSec),end=Number(row.endSec),intensity=Number(row.intensity);
    if(!Number.isFinite(start)||!Number.isFinite(end)||!Number.isFinite(intensity)||end<=start||start<0||start>=info.duration)return [];
    return [{startSec:start,endSec:Math.min(info.duration,end),intensity:Math.max(0,Math.min(1,intensity)),...(typeof row.mood==="string"&&row.mood.trim()?{mood:row.mood.slice(0,120)}:{})}];
  }).sort((first,second)=>first.startSec-second.startSec):[];
  const fallbackSections=[0,.24,.56,.78].map((ratio,index,list)=>({startSec:info.duration*ratio,endSec:info.duration*(list[index+1]??1),intensity:[.35,.55,.4,.75][index]}));
  const musicPlan:ProceduralScorePlan={
    bpm:Number.isFinite(Number(rawMusic.bpm))?Math.max(50,Math.min(180,Number(rawMusic.bpm))):108,
    rootMidi:Number.isInteger(Number(rawMusic.rootMidi))?Math.max(28,Math.min(72,Number(rawMusic.rootMidi))):45,
    scale:["minorPentatonic","majorPentatonic","minor"].includes(String(rawMusic.scale))?rawMusic.scale as ProceduralScorePlan["scale"]:"minorPentatonic",
    volume:Number.isFinite(Number(rawMusic.volume))?Math.max(0,Math.min(.8,Number(rawMusic.volume))):.22,
    sections:rawSections.length?rawSections:fallbackSections,
  };
  let generatedMusic:string|undefined;
  if (musicMode === "none") project.musicPath = undefined;
  const finalOperations:Array<Record<string,unknown>>=operations.filter(item=>!project.frame||item.type!=="sync-sources");
  if(!project.frame||musicMode==='none')finalOperations.push({type:"sync-sources",...(project.frame?{preserveVideoSelection:true}:{})});
  const validateSource=()=>{currentEditProject(runtime,project.id,mediaSourceSignature);};
  let updated=await saveOpenFilm(runtime,project,info.hash,finalOperations,validateSource);
  if(musicMode === "generate"){
    const videoEnd=updated.clips
      .filter(clip=>/\.(?:mp4|mov|mkv|webm|m4v)$/i.test(clip.src))
      .reduce((end,clip)=>Math.max(end,clip.at+clip.durationSeconds),0);
    const musicFile=path.join(runtime.projectRoot(project.id),"music",`codex-autocut-${runtime.uid()}.wav`);
    const seed=[...project.id].reduce((value,character)=>(Math.imul(value,31)+character.charCodeAt(0))>>>0,7);
    await renderProceduralScore(musicFile,videoEnd,musicPlan,seed);
    ensure(openFilmBriefSourceSignature(runtime, runtime.getProject(project.id)) === sourceSignature, "配乐生成期间项目来源已变化，请重新读取工程");
    const relative=path.relative(runtime.projectRoot(project.id),musicFile).split(path.sep).join("/");
    project.musicPath=relative;project.musicVolume=musicPlan.volume;
    generatedMusic=relative;
    const musicOperations:Array<Record<string,unknown>>=[
      {type:"sync-sources",...(project.frame?{preserveVideoSelection:true}:{})},
      {type:"music-volume",volume:project.musicVolume},
      {type:"trim",clipId:"music",inSeconds:0,outSeconds:videoEnd},
    ];
    updated=await saveOpenFilm(runtime,project,updated.hash!,musicOperations,validateSource);
    finalOperations.push(...musicOperations);
  }
  runtime.store.put("openfilm-edit-plan",runtime.uid(),{projectId:project.id,summary,operations:finalOperations,music:{...musicPlan,mode:musicMode},generatedMusic,raw,inspection:{sampledClipIds:[...sampledIds],unreviewedClipIds:info.clips.filter(clip=>!sampledIds.has(clip.id)).map(clip=>clip.id),detail:inspectionDetail},createdAt:runtime.timestamp()});
  const latest=currentEditProject(runtime,project.id,mediaSourceSignature);
  ensure(JSON.stringify(latest.openFilmBrief)===originalBrief&&(musicMode==='keep'||JSON.stringify([latest.musicPath,latest.musicVolume])===originalMusic),"剪辑保存期间要求或配乐已修改，已保留新修改，请重新读取工程");
  commitEditState(runtime,project.id,mediaSourceSignature,updated,true,{openFilmBrief:project.openFilmBrief,...(musicMode==='keep'?{}:{musicPath:project.musicPath,musicVolume:project.musicVolume})});
  return {...updated,plan:{summary,operations:finalOperations,music:{...musicPlan,mode:musicMode,generated:!!generatedMusic}},inspection:{available:!!inspectionImages.length,detail:inspectionDetail,sampledClipIds:[...sampledIds]}};
}

export async function handleOpenFilmAction(action: string, input: Record<string, unknown>, runtime: OpenFilmActionPort): Promise<unknown | typeof UNHANDLED> {
  if (!["edits.prepare", "edits.read", "edits.brief", "edits.brief.save", "edits.save", "edits.autoEdit", "edits.inspect", "edits.open", "edits.export"].includes(action)) return UNHANDLED;
  const project = runtime.getProject(input.projectId);
  const sourceSignature=editSourceSignature(runtime,project);
  switch (action) {
    case "edits.prepare": {
      const before = await readOpenFilm(runtime, project);
      const info = await prepareOpenFilm(runtime, project,()=>{currentEditProject(runtime,project.id,sourceSignature);});
      if (!before.exists || before.hash !== info.hash) {
        commitEditState(runtime,project.id,sourceSignature,info,true);
      }
      return info;
    }
    case "edits.read": return readOpenFilm(runtime, project);
    case "edits.brief": return generateEditBrief(runtime,project,input);
    case "edits.brief.save": {
      const info=await readOpenFilm(runtime,project);
      ensure(info.exists&&info.clips.length,"当前 OpenFilm 工程没有可剪辑片段");
      const briefText=text(input.text,"剪辑要求",8000);
      const fresh=currentEditProject(runtime,project.id,sourceSignature);
      ensure(JSON.stringify(fresh.openFilmBrief)===JSON.stringify(project.openFilmBrief),"保存期间剪辑要求已更新，请重新读取后合并");
      fresh.openFilmBrief={
        version:OPENFILM_EDIT_BRIEF_VERSION,
        text:briefText,
        sourceSignature:openFilmBriefSourceSignature(runtime,project),
        generatedAt:project.openFilmBrief?.generatedAt||runtime.timestamp(),
        editedAt:runtime.timestamp(),
      };
      runtime.saveProject(fresh);
      return readOpenFilm(runtime,fresh);
    }
    case "edits.autoEdit": return autoEdit(runtime,project,input);
    case "edits.save": {
      ensure(typeof input.expectedHash === "string", "保存剪辑需要 expectedHash");
      ensure(Array.isArray(input.operations), "编辑操作无效");
      const before = await readOpenFilm(runtime, project);
      const operations = input.operations.map(operation).map(item=>project.frame&&hasFrameAutomationContext(project.id)&&item.type==='sync-sources'?{...item,existingVideoOnly:true}:item);
      const info = await saveOpenFilm(runtime, project, input.expectedHash, operations,()=>{currentEditProject(runtime,project.id,sourceSignature);});
      return commitEditState(runtime,project.id,sourceSignature,info,currentOpenFilmSignature(before)!==currentOpenFilmSignature(info));
    }
    case "edits.inspect": {
      const info = await readOpenFilm(runtime, project);
      if (input.expectedHash && info.hash !== input.expectedHash) info.issues.push({ severity: "error", message: "剪辑工程已被修改，请重新读取" });
      const images: string[] = [];
      let detail = "结构检查完成";
      if (!runtime.openFilmHost) info.issues.push({ severity: "error", message: "剪辑运行时未就绪，尚未检查真实画面" });
      if (runtime.openFilmHost && info.exists && !info.issues.some((issue) => issue.severity === "error")) {
        const inspected = await withHostExclusive(async () => {
          await runtime.openFilmHost!.open(project.id, openFilmRoot(runtime, project));
          return runtime.openFilmHost!.inspect(openFilmRoot(runtime, project));
        });
        images.push(...inspected.images);
        detail = inspected.detail;
        if (!inspected.images.length) info.issues.push({ severity: "error", message: "实际画面采样为空，请重试检查" });
        if (inspected.valid === false) info.issues.push({ severity: "error", message: detail || "实际画面检查未通过" });
        const latest = await readOpenFilm(runtime, runtime.getProject(project.id));
        if (currentOpenFilmSignature(latest) !== currentOpenFilmSignature(info)) info.issues.push({ severity: "error", message: "检查期间工程或素材发生变化，请重新检查" });
      }
      const result: OpenFilmInspectResult = { ...info, valid: info.issues.every((issue) => issue.severity !== "error"), images, detail };
      return result;
    }
    case "edits.open": {
      ensure(runtime.openFilmHost, "OpenFilm 运行时未就绪");
      const info = await readOpenFilm(runtime, project);
      ensure(info.exists, "请先准备 OpenFilm 剪辑工程");
      const opened = await withHostExclusive(() => runtime.openFilmHost!.open(project.id, openFilmRoot(runtime, project)));
      return { ...info, ...opened };
    }
    case "edits.export": {
      return runtime.withSubmissionLock(`${project.id}:export`, async () => {
      const project=runtime.getProject(input.projectId);
      ensure(!project.archivedAt&&runtime.openFilmHost, "项目已归档或 OpenFilm 运行时未就绪");
      const info = await readOpenFilm(runtime, project);
      ensure(info.exists, "请先准备 OpenFilm 剪辑工程");
      if(!project.frame)ensure(info.videoGatePassed, "请先准备完整的当前已采用视频片段，再导出成片");
      ensure(info.issues.every((issue) => issue.severity !== "error"), info.issues.map((issue) => issue.message).join("；"));
      const clipSources=project.frame?new Set(info.clips.flatMap(clip=>clip.sourceId?[clip.sourceId]:[])):undefined;
      if (input.expectedHash) ensure(info.hash === input.expectedHash, "剪辑工程已被修改，请重新读取");
      const fps = input.fps === undefined ? 24 : number(input.fps, "导出帧率", 1, 120);
      const signature = currentOpenFilmSignature(info);
      const active = createTaskRepository(runtime.store).query({projectIds:[project.id],kinds:['export'],statuses:['queued','running','pending']})
        .find(task=>task.exportSignature===signature&&task.exportSettings?.fps===fps);
      if (active) return active;
      const task = runtime.newTask(project, "export", project.id, "OpenFilm 成片导出", []);
      freezeAutomation(project, task);
      task.exportSignature = signature;
      const requireAudio = info.clips.some(clip => clip.hasAudio && clip.volume > 0 && clip.durationSeconds > 0);
      task.exportSettings = {fps, width: info.width!, height: info.height!, duration: info.duration, requireAudio};
      runtime.saveTask(task);
      const output = path.join(runtime.projectRoot(project.id), "exports", `openfilm-${task.id}.mp4`);
      await fs.mkdir(path.dirname(output), { recursive: true });
      void runtime.launchTask(task, async (signal) => {
        const renderDirectory = path.join(openFilmRoot(runtime, project), ".film", "exports");
        await fs.mkdir(renderDirectory, { recursive: true });
        const rendered = path.join(renderDirectory, `${task.id}.mp4`);
        const snapshot = path.join(renderDirectory, `${task.id}-snapshot`);
        try {
        await freezeOpenFilmExport(runtime, project, task.exportSignature!, snapshot);
        await withHostExclusive(async () => {
          if (signal.aborted) throw new Error("OpenFilm 导出已取消");
          await runtime.openFilmHost!.open(project.id, openFilmRoot(runtime, project));
          await runtime.openFilmHost!.render(snapshot, rendered, fps, signal, (detail) => runtime.recordTaskEvent(task.id, "progress", detail));
        });
        if (signal.aborted) throw new Error("OpenFilm 导出已取消");
        await fs.rename(rendered, output);
        const metadata = await probeMedia(runtime.options.ffprobe, output);
        const video = metadata.streams?.find((stream) => stream.codec_type === "video");
        ensure(video, "导出结果缺少有效视频轨道");
        const display=videoDisplaySize(metadata);
        ensure(display.width === info.width && display.height === info.height, "导出尺寸与剪辑画布不一致，请重新导出");
        ensure(Math.abs(Number(metadata.format?.duration) - info.duration) <= Math.max(0.2, 1 / fps), "导出时长与剪辑序列不一致，请重新检查");
        const [numerator, denominator = 1] = (video.avg_frame_rate || "").split("/").map(Number);
        const actualFps = numerator / denominator;
        ensure(Number.isFinite(actualFps) && Math.abs(actualFps - fps) <= .01, "导出帧率与请求不一致，请重新导出");
        task.mediaValidation = await inspectVideoMedia({ffmpeg: runtime.options.ffmpeg, ffprobe: runtime.options.ffprobe, filename: output, expectedDuration: info.duration, requireAudio, signal});
        const checked = runtime.getProject(project.id);
        const checkedSources = openFilmMediaSourceSignature(runtime, checked, clipSources);
        const latest = await readOpenFilm(runtime, checked);
        const fresh = runtime.getProject(project.id);
        if (runtime.getTask(task.id).status !== "cancelled") {
          task.filePath = output;
          task.status = "completed";
          runtime.saveTask(task);
          if (!fresh.archivedAt && checkedSources === openFilmMediaSourceSignature(runtime, fresh, clipSources)
              && JSON.stringify(fresh.openFilm) === JSON.stringify(checked.openFilm)
              && currentOpenFilmSignature(latest) === task.exportSignature && !latest.issues.some((issue) => issue.severity === "error")) {
            if (draftMode(fresh)) fresh.draftExportTaskId = task.id;
            else fresh.lastExportTaskId = task.id;
            fresh.openFilm = fresh.openFilm ? { ...fresh.openFilm, hash: latest.hash || "", dependencyHash: latest.dependencyHash, updatedAt: runtime.timestamp() } : undefined;
            runtime.saveProject(fresh);
          } else runtime.recordTaskEvent(task.id, "stale", "导出期间剪辑工程发生变化，成片未标记为当前版本。");
        }
        } finally { await fs.rm(rendered, { force: true }); await fs.rm(snapshot, {recursive: true, force: true}); }
      });
      return task;
      });
    }
    default: return UNHANDLED;
  }
}

