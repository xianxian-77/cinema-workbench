import {createTaskRepository} from './repositories';
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, promises as fs, renameSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { clipFade, filmHtml, readFilmFile, type FilmClip, type FilmDoc } from "openfilm/film-doc";
import { OPENFILM_EDIT_BRIEF_VERSION, OPENFILM_SPEED_MAX, OPENFILM_SPEED_MIN, type OpenFilmClipInfo, type OpenFilmDocument, type OpenFilmIssue, type OpenFilmProjectInfo } from "../../shared/openfilm-types";
import type { ProductionProject } from "../../shared/production-types";
import type { OpenFilmPort } from "./editing-ports";
type OpenFilmFiles = Pick<OpenFilmPort,'projectRoot'>;
import { confined, ensure } from "../core/files";
import { probeMedia, type MediaMetadata } from "./timeline-validation";
import type { ProductionTask } from "../../shared/production-types";
import { draftProjection, effectiveGate } from "./draft-core";
import {frameVideoSources} from "./frame/state";
import { inspectVideoMedia, videoStreamDuration } from "./media-validation";
import {captureOpenFilmResources,prepareOpenFilmResourceRestore} from './openfilm-resources';
import {projectFormat} from '../../shared/project-format';
import {frameProgramSourceProject} from './frame/story-source';

export const openFilmRoot = (runtime: OpenFilmFiles, project: ProductionProject) =>
  path.join(runtime.projectRoot(project.id), "edit", "openfilm");
export const openFilmPath = (runtime: OpenFilmFiles, project: ProductionProject) =>
  path.join(openFilmRoot(runtime, project), "film.html");
const mapPath = (runtime: OpenFilmFiles, project: ProductionProject) =>
  path.join(openFilmRoot(runtime, project), "project-map.json");

export interface OpenFilmMapClip {
  id: string;
  shotId?: string;
  sourceType?: "shot" | "segment";
  sourceId?: string;
  sourceTaskId?: string;
  sourceShotIds?: string[];
  title?: string;
  sourcePath?: string;
  sourceHash?: string;
  stale?: boolean;
  sourcePlayback?: {inSeconds:number;outSeconds:number};
}
export interface OpenFilmMap {
  schema: 1;
  projectId: string;
  aspectRatio: "16:9" | "9:16";
  canvasSize?: {width:number;height:number};
  formatVersionId?: string;
  clips: OpenFilmMapClip[];
  dependencyHash: string;
}

const stageFor = (project: ProductionProject) => {const format=projectFormat({...project,aspectRatio:projectAspect(project)});return {w:format.width,h:format.height};};
const projectAspect = (project: ProductionProject): "16:9" | "9:16" => project.aspectRatio === "9:16" ? "9:16" : "16:9";
const formatIdentity = (project:ProductionProject) => JSON.stringify([project.formatVersionId,stageFor(project)]);
function formatGuard(runtime:OpenFilmPort,project:ProductionProject,validate?:()=>void) {
  const expected=formatIdentity(project);
  return ()=>{const current=runtime.getProject(project.id);ensure(!current.archivedAt&&formatIdentity(current)===expected,'剪辑处理期间项目画幅版本或目标尺寸已变化，请重新读取后重试；原工程保留');validate?.();};
}
const hashText = (text: string) => createHash("sha256").update(text).digest("hex");

const cachedFiles = new Map<string, { stamp: string; hash: string; legacyHash?: string; metadata?: MediaMetadata }>();
const projectLocks = new Map<string, Promise<void>>();
export async function withOpenFilmLock<T>(root: string, work: () => Promise<T>): Promise<T> {
  const previous = projectLocks.get(root) || Promise.resolve();
  let release!: () => void;
  const next = new Promise<void>((resolve) => { release = resolve; });
  projectLocks.set(root, next);
  await previous;
  try { return await work(); }
  finally { release(); if (projectLocks.get(root) === next) projectLocks.delete(root); }
}
async function fileRecord(filename: string) {
  const stat = await fs.stat(filename);
  ensure(stat.isFile(), "素材不是普通文件");
  const stamp = `${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
  let cached = cachedFiles.get(filename);
  if (!cached || cached.stamp !== stamp) {
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(filename)) hash.update(chunk);
    cached = { stamp, hash: `sha256:${hash.digest("hex")}` };
    if (cachedFiles.size > 512) cachedFiles.clear();
    cachedFiles.set(filename, cached);
  }
  return cached;
}
async function fileHash(filename: string, expected?: string) {
  const cached = await fileRecord(filename);
  if (expected && !expected.startsWith("sha256:")) cached.legacyHash ??= hashText((await fs.readFile(filename)).toString("base64"));
  return expected && !expected.startsWith("sha256:") ? cached.legacyHash! : cached.hash;
}
async function mediaMetadata(runtime: OpenFilmPort, filename: string) {
  const cached = await fileRecord(filename);
  cached.metadata ??= await probeMedia(runtime.options.ffprobe, filename);
  const video = cached.metadata.streams?.find(stream => stream.codec_type === "video");
  if (video && !Number.isFinite(videoStreamDuration(cached.metadata))) {
    const checked = await inspectVideoMedia({ ffmpeg: runtime.options.ffmpeg, ffprobe: runtime.options.ffprobe, filename });
    video.duration = String(checked.videoDuration);
  }
  return cached.metadata;
}
function adoptedVideo(runtime: OpenFilmPort, project: ProductionProject, shot: ProductionProject["shots"][number]) {
  const task = shot.adoptedTaskId ? runtime.store.get<ProductionTask>("task", shot.adoptedTaskId) : undefined;
  return Boolean(!shot.stale && shot.videoPath && task?.kind === "video" && task.projectId === project.id && task.targetId === shot.id && task.status === "completed" && task.filePath === shot.videoPath);
}

interface EditVideoSource {id: string; title: string; order: number; duration: number; videoPath?: string; valid: boolean; sourceType: 'shot'|'segment'; taskId?: string; sourceShotIds: string[]; inSeconds?: number; outSeconds?: number; mediaHash?: string;}
function videoSources(runtime: OpenFilmPort, project: ProductionProject): EditVideoSource[] {
  if (project.frame) return frameVideoSources(project,createTaskRepository(runtime.store).adopted(project)).map(source => ({id:source.sourceId,title:source.title,order:source.order,duration:source.duration,videoPath:source.task?.filePath,valid:!!source.task,sourceType:'segment',taskId:source.task?.id,sourceShotIds:source.sourceShotIds,inSeconds:source.inSeconds,outSeconds:source.outSeconds,mediaHash:source.task?.mediaValidation?.hash}));
  return project.shots.map(shot => ({...shot,valid:adoptedVideo(runtime,project,shot),sourceType:'shot',taskId:shot.adoptedTaskId,sourceShotIds:[shot.id],mediaHash:shot.adoptedTaskId?runtime.store.get<ProductionTask>('task',shot.adoptedTaskId)?.mediaValidation?.hash:undefined}));
}
export function openFilmMediaSourceSignature(runtime:OpenFilmPort,project:ProductionProject,clipSources?:ReadonlySet<string>):string {
  return hashText(JSON.stringify([formatIdentity(project),project.musicPath,project.musicVolume,!project.frame&&effectiveGate(project,'video'),videoSources(runtime,project).filter(source=>!clipSources||clipSources.has(source.id)).map(source=>[source.id,source.title,source.order,source.valid,source.duration,source.taskId,source.videoPath,source.inSeconds,source.outSeconds,source.mediaHash,source.sourceShotIds.map(id=>Boolean(project.shots.find(shot=>shot.id===id)?.dialogue?.trim()))])]));
}
function sourceMetadata(source: EditVideoSource) {return {sourceType:source.sourceType,sourceId:source.id,sourceTaskId:source.taskId,sourceShotIds:source.sourceShotIds,...(source.sourceType==='shot'?{shotId:source.id}:{}),...(source.inSeconds!==undefined&&source.outSeconds!==undefined?{sourcePlayback:{inSeconds:source.inSeconds,outSeconds:source.outSeconds}}:{})};}
function playbackChanged(source:EditVideoSource|undefined,clip:OpenFilmMapClip|undefined):boolean {
  return !!source&&!!clip?.sourcePlayback&&(source.inSeconds!==clip.sourcePlayback.inSeconds||source.outSeconds!==clip.sourcePlayback.outSeconds);
}
function sourceAttributes(source: EditVideoSource) {return {[source.sourceType==='segment'?'data-segment-id':'data-shot-id']:source.id};}
const hasVideoSource = (clip: {shotId?: string; sourceId?: string}) => !!(clip.sourceId || clip.shotId);

async function readMap(runtime: OpenFilmFiles, project: ProductionProject): Promise<OpenFilmMap | undefined> {
  try {
    const value = JSON.parse(await fs.readFile(await confined(runtime.projectRoot(project.id), "edit/openfilm/project-map.json"), "utf8")) as OpenFilmMap;
    ensure(value.schema === 1 && value.projectId === project.id && Array.isArray(value.clips), "剪辑来源记录与当前项目不匹配");
    return value;
  } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw error; }
}

async function writeMap(runtime: OpenFilmFiles, project: ProductionProject, value: OpenFilmMap) {
  await fs.writeFile(mapPath(runtime, project), JSON.stringify(value, null, 2));
}

export async function filmFile(runtime: OpenFilmFiles, project: ProductionProject) {
  try { return await fs.readFile(await confined(runtime.projectRoot(project.id), "edit/openfilm/film.html"), "utf8"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw error; }
}

function mapByClip(map: OpenFilmMap | undefined) {
  return new Map((map?.clips || []).map((clip) => [clip.id, clip]));
}

async function recoveryPoints(runtime: OpenFilmFiles, project: ProductionProject): Promise<string[]> {
  try {
    const directory = await confined(runtime.projectRoot(project.id), "edit/openfilm/.film/recovery");
    const ids = (await fs.readdir(directory)).filter((id) => /^[a-f0-9-]{36}$/.test(id));
    const entries = await Promise.all(ids.map(async (id) => ({ id, time: (await fs.stat(path.join(directory, id))).mtimeMs })));
    return entries.sort((first, second) => second.time - first.time).map((entry) => entry.id);
  } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
}

async function pageDependencies(runtime: OpenFilmFiles, project: ProductionProject) {
  const records: Array<[string, string]> = [];
  const walk = async (relative: string) => {
    const directory = await confined(runtime.projectRoot(project.id), `edit/openfilm/${relative}`, false);
    for (const entry of (await fs.readdir(directory, { withFileTypes: true })).sort((first, second) => first.name.localeCompare(second.name))) {
      if ([".film", ".git", "node_modules", ".DS_Store"].includes(entry.name) || /^\.(?:film|map)-/.test(entry.name)) continue;
      const child = `${relative ? relative + "/" : ""}${entry.name}`;
      if (entry.isSymbolicLink()) throw new Error("剪辑工程包含符号链接，请改用当前项目素材副本");
      if (entry.isDirectory()) await walk(child);
      else if (entry.isFile()) {
        ensure(records.length < 10000, "剪辑依赖过多，请清理未使用的页面资料");
        const filename = await confined(runtime.projectRoot(project.id), `edit/openfilm/${child}`);
        records.push([child, await fileHash(filename)]);
      }
    }
  };
  const root = await confined(runtime.projectRoot(project.id), "edit/openfilm");
  for (const entry of (await fs.readdir(root, { withFileTypes: true })).sort((first, second) => first.name.localeCompare(second.name))) {
    if ([".film", ".git", "node_modules", ".DS_Store", "film.html", "project-map.json"].includes(entry.name) || /^\.(?:film|map)-/.test(entry.name)) continue;
    if (entry.isSymbolicLink()) throw new Error("剪辑工程包含符号链接，请改用当前项目素材副本");
    if (entry.isDirectory()) await walk(entry.name);
    else if (entry.isFile()) {
      ensure(records.length < 10000, "剪辑依赖过多，请清理未使用的页面资料");
      records.push([entry.name, await fileHash(await confined(runtime.projectRoot(project.id), `edit/openfilm/${entry.name}`))]);
    }
  }
  return records;
}

function clipInfo(doc: FilmDoc, map: OpenFilmMap | undefined, issueList: OpenFilmIssue[]): OpenFilmClipInfo[] {
  const mapped = mapByClip(map);
  return doc.tracks.flatMap((track) => track.clips.map((clip) => {
    const clipMap = mapped.get(clip.id);
    const shotId = clipMap?.shotId || clip.attrs?.["data-shot-id"];
    const sourceId = clipMap?.sourceId || clip.attrs?.["data-segment-id"] || shotId;
    const inSeconds = clip.time?.[0] || 0;
    const outSeconds = clip.time?.[1] ?? inSeconds;
    const speed = Number.isFinite(clip.speed) && (clip.speed || 0) >= OPENFILM_SPEED_MIN && (clip.speed || 0) <= OPENFILM_SPEED_MAX ? Number(clip.speed) : 1;
    const at = clip.at || 0;
    const locked = Boolean(track.locked || clip.overrides?.some((override) => override.lock));
    const fade = clipFade(clip) || [0, 0];
    const stale = Boolean(clipMap?.stale);
    const status: OpenFilmClipInfo["status"] = stale ? "stale" : locked ? "locked" : "ready";
    if (!clipMap && !/\.html?$/i.test(clip.src)) issueList.push({ severity: "error", clipId: clip.id, shotId, message: "剪辑片段未登记来源，请同步采用素材" });
    return {
      id: clip.id,
      shotId,
      sourceId, sourceType: clipMap?.sourceType || (shotId ? "shot" : sourceId ? "segment" : undefined),
      title: clipMap?.title || clip.attrs?.title || shotId || clip.id,
      at,
      inSeconds,
      outSeconds,
      speed,
      durationSeconds:Math.max(0,outSeconds-inSeconds)/speed,
      volume: typeof clip.volume === "number" ? clip.volume : 1,
      fadeInSeconds: fade[0],
      fadeOutSeconds: fade[1],
      locked,
      stale,
      status,
      src: clip.src,
      sourceHash: clipMap?.sourceHash,
    };
  }));
}

export async function readOpenFilm(runtime: OpenFilmPort, project: ProductionProject): Promise<OpenFilmProjectInfo> {
  const legacyVideoReady = !project.frame && effectiveGate(project,'video');
  if (legacyVideoReady) project = draftProjection(runtime, project);
  const html = await filmFile(runtime, project);
  const briefSourceSignature = openFilmBriefSourceSignature(runtime, project);
  const editBrief = project.openFilmBrief
    ? { ...project.openFilmBrief, stale: project.openFilmBrief.version !== OPENFILM_EDIT_BRIEF_VERSION || project.openFilmBrief.sourceSignature !== briefSourceSignature }
    : undefined;
  if (!html) return {
    projectId: project.id,
    exists: false,
    videoGatePassed:legacyVideoReady,
    aspectRatio: projectAspect(project),
    duration: 0,
    clips: [],
    issues: [],
    briefSourceSignature,
    ...(editBrief ? { editBrief } : {}),
  };
  const parsed = readFilmFile(html);
  const issues: OpenFilmIssue[] = parsed.problems.map((message) => ({ message, severity: "error" }));
  let map:OpenFilmMap|undefined;
  try {map = await readMap(runtime, project);}
  catch(error){issues.push({severity:'error',message:`剪辑来源记录损坏，请从有效恢复点恢复：${error instanceof Error?error.message:String(error)}`});}
  const doc = parsed.doc;
  if (!doc) return {
    projectId: project.id,
    exists: true,
    videoGatePassed:legacyVideoReady,
    hash: hashText(html),
    aspectRatio: projectAspect(project),
    duration: 0,
    clips: [],
    issues,
    briefSourceSignature,
    ...(editBrief ? { editBrief } : {}),
  };
  const clips = clipInfo(doc, map, issues);
  const sources = new Map(videoSources(runtime,project).map(source=>[source.id,source]));
  const videoClips = clips.filter(hasVideoSource);
  const videoGatePassed=project.frame ? videoClips.length>0&&videoClips.every(clip=>sources.get(clip.sourceId||clip.shotId||'')?.valid) : legacyVideoReady;
  if (!map) issues.push({ severity: "error", message: "缺少有效剪辑来源记录，请从有效恢复点恢复" });
  // Preserve a deliberate cut. New FRAME sources are available for explicit sync.
  for (const source of sources.values()) {
    if (map && source.valid && !map.clips.some(clip => (clip.sourceId || clip.shotId) === source.id)) {
      issues.push({ severity: project.frame ? "warning" : "error", shotId: source.sourceType === "shot" ? source.id : undefined, message: `「${source.title}」的采用视频尚未同步到剪辑` });
    }
  }
  if (project.musicPath && map && !map.clips.some((clip) => !hasVideoSource(clip) && clip.sourcePath)) issues.push({ severity: "error", message: "项目配乐尚未同步到剪辑，请同步采用素材" });
  if (!clips.some(hasVideoSource)) issues.push({ severity: "error", message: "没有镜头视频，请先采用视频后同步素材" });
  const expectedStage=stageFor(project);
  if(doc.stage.w!==expectedStage.w||doc.stage.h!==expectedStage.h)issues.push({severity:'error',message:`剪辑画幅尺寸 ${doc.stage.w} × ${doc.stage.h} 与项目目标 ${expectedStage.w} × ${expectedStage.h} 不一致，请同步采用素材以迁移画布；迁移前保留完整恢复点`});
  for (const clip of clips) {
    const shot = sources.get(clip.sourceId || clip.shotId || '');
    const clipMap = mapByClip(map).get(clip.id);
    const sourcePath = hasVideoSource(clip) ? shot?.videoPath : clipMap?.sourcePath ? project.musicPath : undefined;
    let sourceChanged = Boolean(hasVideoSource(clip) && (!shot?.valid || clipMap?.sourceTaskId && clipMap.sourceTaskId !== shot.taskId || playbackChanged(shot,clipMap))) || Boolean(clipMap?.sourcePath && clipMap.sourcePath !== sourcePath);
    if (!sourceChanged && sourcePath && clipMap?.sourceHash) {
      try {
        const located = await runtime.resolveAsset(project.id, sourcePath);
        sourceChanged = await fileHash(located.filename, clipMap.sourceHash) !== clipMap.sourceHash || !!shot?.mediaHash && await fileHash(located.filename) !== `sha256:${shot.mediaHash}`;
      } catch {
        sourceChanged = true;
      }
    }
    if (sourceChanged) {
      clip.stale = true;
      clip.status = clip.locked ? "locked" : "stale";
      issues.push({ severity: "error", clipId: clip.id, shotId: clip.shotId, message: hasVideoSource(clip) ? "上游镜头或视频已变化，此剪辑片段需要重新确认素材" : "项目配乐已变化，请同步采用素材" });
    }
  }
  const duration = clips.reduce((max, clip) => Math.max(max, clip.at + clip.durationSeconds), 0);
  for (const clip of clips) {
    try {
      const filename = await confined(runtime.projectRoot(project.id), `edit/openfilm/${clip.src}`);
      const clipMap = mapByClip(map).get(clip.id);
      if (clipMap?.sourceHash && await fileHash(filename, clipMap.sourceHash) !== clipMap.sourceHash) {
        clip.stale = true;
        clip.status = clip.locked ? "locked" : "stale";
        issues.push({ severity: "error", clipId: clip.id, shotId: clip.shotId, message: "剪辑源文件 hash 已变化，请重新确认素材" });
      }
      if (!/\.html?$/i.test(clip.src)) {
        const metadata = await mediaMetadata(runtime, filename);
        const music = !hasVideoSource(clip);
        ensure(metadata.streams?.some((stream) => stream.codec_type === (music ? "audio" : "video")), music ? "素材没有音频轨道" : "素材没有视频轨道");
        clip.hasAudio = metadata.streams?.some(stream => stream.codec_type === "audio") || false;
        const source = sources.get(clip.sourceId || '');
        clip.speechProtected = hasVideoSource(clip) && (clip.hasAudio || !!source?.sourceShotIds.some(id => project.shots.find(shot => shot.id === id)?.dialogue?.trim()));
        const duration = music ? Number(metadata.streams?.find(stream => stream.codec_type === "audio")?.duration || metadata.format?.duration) : videoStreamDuration(metadata);
        ensure(clip.inSeconds >= 0 && clip.outSeconds > clip.inSeconds && clip.outSeconds <= duration + 0.05, "裁切范围超出实际素材时长，请调整入点和出点");
        if (source?.inSeconds !== undefined && source.outSeconds !== undefined) ensure(clip.inSeconds >= source.inSeconds - .001 && clip.outSeconds <= source.outSeconds + .001, "裁切超出已采用播放区间，请重新采用指定范围");
      } else {
        const page = await fs.readFile(filename, "utf8");
        clip.hasAudio = /<audio\b|new\s+Audio\s*\(/i.test(page) || /<video\b(?![^>]*\bmuted\b)[^>]*>/i.test(page);
      }
    }
    catch (error) { clip.status = "missing"; issues.push({ severity: "error", clipId: clip.id, shotId: clip.shotId, message: `${clip.title}：${error instanceof Error ? error.message : String(error)}` }); }
  }
  let dependencyHash = map?.dependencyHash;
  try { dependencyHash = hashText(JSON.stringify([dependencyHash,...(map?.canvasSize?[{canvasSize:map.canvasSize,formatVersionId:map.formatVersionId}]:[]), await pageDependencies(runtime, project)])); }
  catch (error) { issues.push({ severity: "error", message: error instanceof Error ? error.message : String(error) }); }
  const editPlan=runtime.store.list<{projectId?:string;summary?:string;operations?:Array<Record<string,unknown>>;createdAt?:string}>("openfilm-edit-plan")
    .filter(item=>item.projectId===project.id&&typeof item.summary==="string"&&Array.isArray(item.operations))
    .sort((first,second)=>String(second.createdAt||"").localeCompare(String(first.createdAt||"")))[0];
  return {
    projectId: project.id,
    exists: true,
    videoGatePassed,
    hash: hashText(html),
    aspectRatio: doc.stage.w > doc.stage.h ? "16:9" : "9:16",
    duration,
    width: doc.stage.w,
    height: doc.stage.h,
    clips,
    issues,
    dependencyHash,
    recoveryPoints: await recoveryPoints(runtime, project),
    briefSourceSignature,
    ...(editBrief ? { editBrief } : {}),
    ...(editPlan?{editPlan:{summary:String(editPlan.summary),operations:editPlan.operations||[],createdAt:String(editPlan.createdAt||"")}}:{}),
  };
}

export function currentOpenFilmSignature(info: OpenFilmProjectInfo) {
  return hashText(JSON.stringify({ hash: info.hash, dependencyHash: info.dependencyHash, aspectRatio: info.aspectRatio, clips: info.clips }));
}

export async function freezeOpenFilmExport(runtime: OpenFilmPort, project: ProductionProject, signature: string, directory: string) {
  return withOpenFilmLock(openFilmRoot(runtime, project), async () => {
    ensure(currentOpenFilmSignature(await readOpenFilm(runtime, project)) === signature, "剪辑工程已变化，请重新导出");
    const records = await pageDependencies(runtime, project);
    for (const name of ["film.html", "project-map.json"]) records.push([name, await fileHash(await confined(runtime.projectRoot(project.id), `edit/openfilm/${name}`))]);
    await fs.mkdir(directory, {recursive: true});
    try {
      for (const [relative, hash] of records) {
        const source = await confined(runtime.projectRoot(project.id), `edit/openfilm/${relative}`);
        const target = path.join(directory, relative);
        await fs.mkdir(path.dirname(target), {recursive: true});
        await fs.copyFile(source, target);
        ensure(await fileHash(target) === hash, "冻结剪辑素材期间内容已变化，请重新导出");
      }
      ensure(currentOpenFilmSignature(await readOpenFilm(runtime, project)) === signature, "冻结剪辑期间工程已变化，请重新导出");
      return directory;
    } catch (error) { await fs.rm(directory, {recursive: true, force: true}); throw error; }
  });
}

/**
 * 剪辑要求由剧本、项目框架、镜头内容和当前采用的视频来源决定。
 * 不包含时间线入出点，避免 Codex 完成初剪后要求立刻被标记为过期。
 */
export function openFilmBriefSourceSignature(runtime: OpenFilmPort, project: ProductionProject) {
  const program = project.frame?.programs.find(item => item.id === project.frame?.selectedProgramId);
  const narrative=program?frameProgramSourceProject(project,program):project;
  const sources = videoSources(runtime, project)
    .slice()
    .sort((first, second) => first.order - second.order)
    .map(source => ({
      id: source.id,
      sourceType: source.sourceType,
      order: source.order,
      title: source.title,
      duration: source.duration,
      taskId: source.taskId,
      videoPath: source.videoPath,
    }));
  return hashText(JSON.stringify({
    script: narrative.script,
    projectFramework: narrative.projectFramework,
    scriptSettings: narrative.frame?.scriptSettings,
    program: program ? {
      id: program.id,
      segments: program.segments,
      notes: program.notes,
    } : undefined,
    shots: narrative.shots,
    sources,
    format:formatIdentity(project),
  }));
}

export async function captureOpenFilm(runtime: OpenFilmFiles, project: ProductionProject, allowUnavailableMap=false): Promise<OpenFilmDocument | undefined> {
  const film = await filmFile(runtime, project);
  if (film === undefined) return undefined;
  const readRawMap=async()=>{try{return await fs.readFile(await confined(runtime.projectRoot(project.id),'edit/openfilm/project-map.json'),'utf8');}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return undefined;throw error;}};
  const rawMap=await readRawMap();
  let mapUnavailable:OpenFilmDocument['mapUnavailable'];
  try {ensure(await readMap(runtime, project), "剪辑来源记录缺失，暂不能保存完整恢复点");}
  catch(error){if(!allowUnavailableMap)throw error;mapUnavailable=rawMap===undefined?'missing':'invalid';}
  const records=await pageDependencies(runtime,project),resources=await captureOpenFilmResources(runtime,project,records);
  ensure(await filmFile(runtime,project)===film&&await readRawMap()===rawMap&&JSON.stringify(await pageDependencies(runtime,project))===JSON.stringify(records),'保存剪辑恢复点期间工程资源已变化，请重试');
  return { film, map: rawMap||'',resources,...(mapUnavailable?{mapUnavailable}:{}) };
}

export async function restoreOpenFilmDocument<T>(runtime: OpenFilmFiles, project: ProductionProject, document: OpenFilmDocument | undefined, expected: OpenFilmDocument | undefined, operation?: {validate: () => void; commit: () => T}) {
  return withOpenFilmLock(openFilmRoot(runtime, project), () => restoreOpenFilmDocumentUnlocked(runtime,project,document,expected,operation));
}
async function restoreOpenFilmDocumentUnlocked<T>(runtime: OpenFilmFiles, project: ProductionProject, document: OpenFilmDocument | undefined, expected: OpenFilmDocument | undefined, operation?: {validate: () => void; commit: () => T}) {
    const current = await captureOpenFilm(runtime, project,true);
    ensure(JSON.stringify(current) === JSON.stringify(expected), "恢复期间剪辑已变化，请重新读取后再恢复");
    if (!current && !document) {operation?.validate(); return operation?.commit();}
    if (document) {
      ensure(!document.mapUnavailable,'此恢复点保留的是损坏工程证据，请选择有效恢复点');
      ensure(readFilmFile(document.film).doc, "恢复点的剪辑内容无效");
      const targetMap=JSON.parse(document.map) as OpenFilmMap;
      ensure(targetMap.schema===1&&targetMap.projectId === project.id&&Array.isArray(targetMap.clips), "恢复点来源记录无效或不属于当前项目");
    }
    const root = openFilmRoot(runtime, project);
    const id = randomUUID();
    if (current) {
      const recovery = await confined(runtime.projectRoot(project.id), `edit/openfilm/.film/recovery/${id}`, true);
      await fs.mkdir(recovery, { recursive: true });
      await fs.writeFile(path.join(recovery, "film.html"), current.film);
      if(current.mapUnavailable!=='missing')await fs.writeFile(path.join(recovery, "project-map.json"), current.map);
      await fs.writeFile(path.join(recovery,"document.json"),JSON.stringify(current));
    }
    const pending = path.join(root, `.film-${id}.html`);
    const pendingMap = path.join(root, `.map-${id}.json`);
    const film = openFilmPath(runtime, project);
    const map = mapPath(runtime, project);
    const resources=await prepareOpenFilmResourceRestore(runtime,project,document?document.resources:[],current?.resources||[]);
    try {
      if (document) {
        await confined(runtime.projectRoot(project.id), `edit/openfilm/.film-${id}.html`, true);
        await confined(runtime.projectRoot(project.id), `edit/openfilm/.map-${id}.json`, true);
        await fs.mkdir(root, { recursive: true });
        await fs.writeFile(pending, document.film, { flag: "wx" });
        await fs.writeFile(pendingMap, document.map, { flag: "wx" });
      }
      ensure(JSON.stringify(await captureOpenFilm(runtime, project,true)) === JSON.stringify(current), "恢复期间剪辑已变化，请重新读取后再恢复");
      operation?.validate();
      try {
        resources.apply();
        if (document) {renameSync(pending, film); renameSync(pendingMap, map);}
        else {unlinkSync(film);if(current?.mapUnavailable!=='missing')unlinkSync(map);}
        return operation?.commit();
      } catch (error) {
        resources.rollback();
        if (current) {writeFileSync(film, current.film);if(current.mapUnavailable==='missing'){try{unlinkSync(map);}catch(cleanup){if((cleanup as NodeJS.ErrnoException).code!=='ENOENT')throw cleanup;}}else writeFileSync(map, current.map);}
        else for (const filename of [film, map]) {try {unlinkSync(filename);} catch (cleanup) {if ((cleanup as NodeJS.ErrnoException).code !== 'ENOENT') throw cleanup;}}
        throw error;
      }
    } finally {
      await fs.rm(pending, {force: true}).catch(() => undefined);
      await fs.rm(pendingMap, {force: true}).catch(() => undefined);
      await resources.cleanup();
    }
}

export async function prepareOpenFilm(runtime: OpenFilmPort, project: ProductionProject,validate?:()=>void) {
  const guard=formatGuard(runtime,project,validate);
  return withOpenFilmLock(openFilmRoot(runtime, project), () => prepareUnlocked(runtime, project,guard));
}
async function prepareUnlocked(runtime: OpenFilmPort, project: ProductionProject,validate:()=>void) {
  validate();
  if (!project.frame && effectiveGate(project,'video')) project = draftProjection(runtime, project);
  const root = openFilmRoot(runtime, project);
  await confined(runtime.projectRoot(project.id), "edit/openfilm/assets", true);
  await fs.mkdir(path.join(root, "assets"), { recursive: true });
  await fs.mkdir(path.join(root, "scenes"), { recursive: true });
  const existing = await filmFile(runtime, project);
  if(existing){
    const map=await readMap(runtime,project).catch(()=>undefined);
    const target=stageFor(project);
    const changed=map&&(map.aspectRatio!==projectAspect(project)||map.formatVersionId!==project.formatVersionId||map.canvasSize&&(map.canvasSize.width!==target.w||map.canvasSize.height!==target.h));
    return changed?saveUnlocked(runtime,project,hashText(existing),[],validate,true):readOpenFilm(runtime,project);
  }
  const stage=stageFor(project);
  const map: OpenFilmMap = { schema: 1, projectId: project.id, aspectRatio: projectAspect(project), canvasSize:{width:stage.w,height:stage.h},formatVersionId:project.formatVersionId, clips: [], dependencyHash: "" };
  const clips: FilmClip[] = [];
  const musicClips: FilmClip[] = [];
  const sources = videoSources(runtime, project);
  const projection = !project.frame && project.timeline.length ? project.timeline : sources.filter(source => source.valid && source.videoPath).sort((a,b)=>a.order-b.order).map(source => ({id:`${source.sourceType}-${source.id}`,shotId:source.id,videoPath:source.videoPath!,inSeconds:source.inSeconds??0,outSeconds:source.outSeconds??source.duration,volume:1}));
  let at = 0;
  for (const timelineClip of projection) {
    const shot = sources.find(item => item.id === timelineClip.shotId);
    ensure(shot?.valid, "镜头缺少已采用视频，请先在视频阶段采用版本");
    ensure(shot.videoPath, "镜头缺少视频");
    const located = await runtime.resolveAsset(project.id, shot.videoPath);
    const clipId = timelineClip.id || `shot-${shot.id}`;
    const sourceHash = await fileHash(located.filename);
    ensure(!shot.mediaHash || sourceHash === `sha256:${shot.mediaHash}`, '已采用视频内容已变化，请重新核验采用版本后再准备剪辑');
    const srcName = `${clipId.replace(/[^a-zA-Z0-9_-]/g, "_")}-${sourceHash.slice(-16)}${path.extname(located.filename) || ".mp4"}`;
    const target = path.join(root, "assets", srcName);
    await confined(runtime.projectRoot(project.id), `edit/openfilm/assets/${srcName}`, true);
    await fs.copyFile(located.filename, target);
    const src = path.posix.join("assets", srcName);
    clips.push({ id: clipId, src, at, time: [timelineClip.inSeconds, timelineClip.outSeconds], volume: timelineClip.volume, attrs: { ...sourceAttributes(shot), "data-source-hash": sourceHash, title: shot.title } });
    map.clips.push({ id: clipId, ...sourceMetadata(shot), title: shot.title, sourcePath: shot.videoPath, sourceHash });
    at += Math.max(0, timelineClip.outSeconds - timelineClip.inSeconds);
  }
  ensure(clips.length, "暂无已采用视频，请先采用一个镜头视频再准备剪辑");
  if (project.musicPath) {
    const located = await runtime.resolveAsset(project.id, project.musicPath);
    const sourceHash = await fileHash(located.filename);
    const srcName = `music-${sourceHash.slice(-16)}${path.extname(located.filename) || ".mp3"}`;
    const target = path.join(root, "assets", srcName);
    await confined(runtime.projectRoot(project.id), `edit/openfilm/assets/${srcName}`, true);
    await fs.copyFile(located.filename, target);
    const metadata = await mediaMetadata(runtime, located.filename);
    musicClips.push({ id: "music", src: path.posix.join("assets", srcName), at: 0, time: [0, Math.min(at, Number(metadata.format?.duration))], volume: project.musicVolume, sound: true, attrs: { "data-role": "music", title: "配乐" } });
    map.clips.push({ id: "music", title: "配乐", sourcePath: project.musicPath, sourceHash });
  }
  map.dependencyHash = hashText(JSON.stringify(map.clips));
  validate();
  await fs.writeFile(path.join(root, "film.html"), filmHtml({ stage, tracks: [{ clips }, ...(musicClips.length ? [{ clips: musicClips }] : [])] }));
  await writeMap(runtime, project, map);
  return readOpenFilm(runtime, project);
}

export async function saveOpenFilm(runtime: OpenFilmPort, project: ProductionProject, expectedHash: string, operations: Array<Record<string, unknown>>,validate?:()=>void) {
  const guard=formatGuard(runtime,project,validate);
  return withOpenFilmLock(openFilmRoot(runtime, project), () => saveUnlocked(runtime, project, expectedHash, operations,guard));
}
function setClipFade(clip:FilmClip,fadeIn:number,fadeOut:number){
  const overrides=[...(clip.overrides||[])],own=overrides.findIndex(item=>item.at===undefined&&item.fade!==undefined);
  if(fadeIn===0&&fadeOut===0){if(own>=0)overrides.splice(own,1);}
  else if(own>=0)overrides[own]={...overrides[own],fade:[fadeIn,fadeOut]};
  else overrides.unshift({fade:[fadeIn,fadeOut]});
  if(overrides.length)clip.overrides=overrides;
  else delete clip.overrides;
}
function clipSpeed(clip:FilmClip){return Number.isFinite(clip.speed)&&(clip.speed||0)>=OPENFILM_SPEED_MIN&&(clip.speed||0)<=OPENFILM_SPEED_MAX?Number(clip.speed):1;}
function clipLength(clip:FilmClip){return Math.max(0,(clip.time?.[1]||0)-(clip.time?.[0]||0))/clipSpeed(clip);}
function clipSupportsSpeed(clip:FilmClip){return /\.(?:mp4|mov|mkv|webm|m4v|m4a|mp3|wav|aac|flac|ogg)$/i.test(clip.src);}
function isMusicClip(clip:FilmClip){return clip.attrs?.["data-role"]==="music"||clip.id==="music";}
function isVideoClip(clip:FilmClip){return /\.(?:mp4|mov|mkv|webm|m4v)$/i.test(clip.src)&&!isMusicClip(clip);}
function filmEnd(clips:Iterable<FilmClip>){return [...clips].reduce((end,clip)=>Math.max(end,(clip.at||0)+clipLength(clip)),0);}
async function ensureWhiteTransition(runtime:OpenFilmPort,project:ProductionProject){
  const filename=path.join(openFilmRoot(runtime,project),"transitions","white.html");
  await fs.mkdir(path.dirname(filename),{recursive:true});
  const legacy='<!doctype html><meta charset="utf-8"><style>html,body{margin:0;width:100%;height:100%;overflow:hidden;background:#fff}</style>';
  const page=legacy+'<script>window.film={duration:10,frame(){}}</script>';
  try{await fs.writeFile(filename,page,{flag:"wx"});}catch(error){
    if((error as NodeJS.ErrnoException).code!=="EEXIST")throw error;
    if(await fs.readFile(filename,"utf8")===legacy)await fs.writeFile(filename,page);
  }
  return "transitions/white.html";
}
async function saveUnlocked(runtime: OpenFilmPort, project: ProductionProject, expectedHash: string, operations: Array<Record<string, unknown>>,validate?:()=>void,synchronizeCanvas=false) {
  if (!project.frame && effectiveGate(project,'video')) project = draftProjection(runtime, project);
  const before = await filmFile(runtime, project);
  if (!before) throw new Error("请先准备 OpenFilm 剪辑工程");
  const current = await readOpenFilm(runtime, project);
  if (current.hash !== expectedHash) throw new Error("剪辑工程已被修改，请重新读取后再保存");
  const previousDocument=await captureOpenFilm(runtime,project,operations.some(operation=>operation.type==='restore'));
  ensure(previousDocument?.film===before,'剪辑工程已被并发修改，请重新读取后再保存');
  if(operations.some(operation=>operation.type==='restore')){
    const operation=operations[0];
    ensure(operations.length===1&&operation.type==='restore'&&typeof operation.recoveryId==='string'&&/^[a-f0-9-]{36}$/.test(operation.recoveryId),'恢复必须单独使用有效恢复点');
    const recovery=`edit/openfilm/.film/recovery/${operation.recoveryId}`;
    let document:OpenFilmDocument;
    try{document=JSON.parse(await fs.readFile(await confined(runtime.projectRoot(project.id),`${recovery}/document.json`),'utf8'));}
    catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;document={film:await fs.readFile(await confined(runtime.projectRoot(project.id),`${recovery}/film.html`),'utf8'),map:await fs.readFile(await confined(runtime.projectRoot(project.id),`${recovery}/project-map.json`),'utf8')};}
    await restoreOpenFilmDocumentUnlocked(runtime,project,document,previousDocument,{validate:()=>validate?.(),commit:()=>undefined});
    return readOpenFilm(runtime,project);
  }
  const parsed = readFilmFile(before);
  if (!parsed.doc) throw new Error(parsed.problems.join("；") || "OpenFilm 工程无效");
  const doc: FilmDoc = JSON.parse(JSON.stringify(parsed.doc));
  const byId = new Map(doc.tracks.flatMap((track) => track.clips.map((clip) => [clip.id, clip] as const)));
  const locked = new Set(doc.tracks.flatMap((track) => track.clips.filter((clip) => track.locked || clip.overrides?.some((override) => override.lock)).map((clip) => clip.id)));
  let map = JSON.parse(previousDocument.map) as OpenFilmMap;
  const syncSources=operations.some(operation=>operation.type==='sync-sources');
  const syncCanvas=synchronizeCanvas||operations.some(operation=>operation.type==='sync-sources'&&!operation.existingVideoOnly&&!operation.preserveVideoSelection);
  if(syncCanvas){
    ensure(map,'缺少来源记录，无法迁移画布；请先恢复有效来源记录');
    const target=stageFor(project);doc.stage={...doc.stage,...target};
    map.aspectRatio=projectAspect(project);map.canvasSize={width:target.w,height:target.h};map.formatVersionId=project.formatVersionId;
  }
  const recoveryId = randomUUID();
  const rangeChangedClips = new Set<string>();
  const sequential = new Set(doc.tracks.filter((track) => {
    let at = 0;
    return track.clips.every((clip) => {
      const contiguous = Math.abs((clip.at || 0) - at) < 0.001;
      at += clipLength(clip);
      return contiguous;
    });
  }));
  const reflow = () => {
    for (const track of sequential) {
      if (!track.clips.some(clip => rangeChangedClips.has(clip.id)||operations.some(operation => (operation.type === "trim" || operation.type === "speed") && operation.clipId === clip.id))) continue;
      let at = 0;
      for (const clip of track.clips) {
        ensure(!locked.has(clip.id) || Math.abs((clip.at || 0) - at) < .001, "裁切或调速会移动锁定片段，请先在编辑器解锁");
        clip.at = at;
        at += clipLength(clip);
      }
    }
  };
  const orderedOperations = [...operations.filter(operation => operation.type !== "transition"), ...operations.filter(operation => operation.type === "transition")];
  let reflowed = false;
  for (const operation of orderedOperations) {
    if (operation.type === "transition" && !reflowed) { reflow(); reflowed = true; }
    const type = String(operation.type);
    ensure((!operation.clipId || !locked.has(String(operation.clipId))) && (!operation.fromClipId || !locked.has(String(operation.fromClipId))) && (!operation.toClipId || !locked.has(String(operation.toClipId))), "片段已锁定，请先在编辑器解锁");
    if (type === "trim") {
      const clip = byId.get(String(operation.clipId)); if (!clip) throw new Error("找不到剪辑片段");
      const start = Number(operation.inSeconds); const end = Number(operation.outSeconds);
      if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) throw new Error("裁切范围无效");
      const source = map?.clips.find(item => item.id === clip.id);
      const currentSource = videoSources(runtime, project).find(item => item.id === source?.sourceId);
      if (!/\.html?$/i.test(clip.src)) {
        const metadata = await mediaMetadata(runtime, await confined(runtime.projectRoot(project.id), `edit/openfilm/${clip.src}`));
        const duration = hasVideoSource(source || {}) ? videoStreamDuration(metadata) : Number(metadata.streams?.find(stream => stream.codec_type === "audio")?.duration || metadata.format?.duration);
        ensure(end <= duration + .05, "裁切范围超出实际素材时长，请调整入点和出点");
        if (currentSource?.inSeconds !== undefined && currentSource.outSeconds !== undefined) ensure(start >= currentSource.inSeconds - .001 && end <= currentSource.outSeconds + .001, "裁切超出已采用播放区间，请重新采用指定范围");
      }
      clip.time = [start, end];
    } else if (type === "speed") {
      const clip = byId.get(String(operation.clipId)); if (!clip) throw new Error("找不到剪辑片段");
      ensure(clipSupportsSpeed(clip), "当前片段不是视频或音频，不能调速");
      const speed = Number(operation.speed);
      ensure(Number.isFinite(speed) && speed >= OPENFILM_SPEED_MIN && speed <= OPENFILM_SPEED_MAX, `播放速度必须在 ${OPENFILM_SPEED_MIN}× 到 ${OPENFILM_SPEED_MAX}× 之间`);
      if (Math.abs(speed - 1) < 0.0001) delete clip.speed;
      else clip.speed = speed;
    } else if (type === "volume") {
      const clip = byId.get(String(operation.clipId)); if (!clip) throw new Error("找不到剪辑片段");
      const volume = Number(operation.volume); if (!Number.isFinite(volume) || volume < 0 || volume > 2) throw new Error("片段音量无效"); clip.volume = volume;
    } else if (type === "music-volume") {
      const volume = Number(operation.volume); if (!Number.isFinite(volume) || volume < 0 || volume > 2) throw new Error("配乐音量无效");
      const music = [...byId.values()].find((clip) => clip.attrs?.["data-role"] === "music");
      if (!music) throw new Error("当前工程没有配乐片段");
      ensure(!locked.has(music.id), "配乐已锁定，请先在编辑器解锁");
      music.volume = volume;
    } else if (type === "fade") {
      const clip = byId.get(String(operation.clipId)); if (!clip) throw new Error("找不到转场片段");
      const fadeIn=Number(operation.fadeInSeconds),fadeOut=Number(operation.fadeOutSeconds);
      if(!Number.isFinite(fadeIn)||!Number.isFinite(fadeOut)||fadeIn<0||fadeOut<0)throw new Error("淡入淡出时长无效");
      const length=clipLength(clip);
      if(fadeIn+fadeOut>length+0.001)throw new Error("淡入与淡出总时长不能超过片段长度");
      setClipFade(clip,fadeIn,fadeOut);
    } else if(type==="transition"){
      const kind=String(operation.kind),duration=Number(operation.durationSeconds);
      if(!Number.isFinite(duration)||duration<=0||duration>10)throw new Error("转场时长无效");
      const from=operation.fromClipId?byId.get(String(operation.fromClipId)):undefined;
      const to=operation.toClipId?byId.get(String(operation.toClipId)):undefined;
      if(kind==="fade-in"||kind==="fade-out"){
        const clip=to||from;if(!clip)throw new Error("单向淡入淡出缺少片段");
        if(duration>clipLength(clip)+.001)throw new Error("转场时长超过片段长度");
        const [fadeIn,fadeOut]=clipFade(clip)||[0,0];setClipFade(clip,kind==="fade-in"?duration:fadeIn,kind==="fade-out"?duration:fadeOut);continue;
      }
      if(!from||!to)throw new Error("转场缺少前后片段");
      if(duration>Math.min(clipLength(from),clipLength(to))+.001)throw new Error("转场时长超过相邻片段");
      if(kind==="dip-black"||kind==="dip-white"){
        const half=duration/2,fromFade=clipFade(from)||[0,0],toFade=clipFade(to)||[0,0];
        setClipFade(from,fromFade[0],half);setClipFade(to,half,toFade[1]);
        if(kind==="dip-white"){
          const cut=(from.at||0)+clipLength(from),white=await ensureWhiteTransition(runtime,project),id=`transition-white-${randomUUID()}`;
          const clip:FilmClip={id,src:white,at:Math.max(0,cut-half),time:[0,duration],attrs:{title:"白场转场"}};
          doc.tracks.push({clips:[clip]});byId.set(id,clip);
        }
        continue;
      }
      const fromTrack=doc.tracks.find(track=>track.clips.some(clip=>clip.id===from.id)),toTrack=doc.tracks.find(track=>track.clips.some(clip=>clip.id===to.id));
      if(!fromTrack||!toTrack)throw new Error("找不到转场片段所在轨道");
      const cut=(from.at||0)+clipLength(from),start=to.at||0;
      if(Math.abs(cut-start)>.02)throw new Error("叠化只用于两个首尾相接的片段");
      for (const track of doc.tracks) for (const clip of track.clips) {
        if (clip.id !== from.id && clip.id !== to.id && (clip.at || 0) >= cut - .001) ensure(!locked.has(clip.id), "转场会移动锁定片段，请先在编辑器解锁");
      }
      to.at=Math.max(0,start-duration);
      const fromFade=clipFade(from)||[0,0],toFade=clipFade(to)||[0,0];
      setClipFade(to,duration,toFade[1]);
      if(kind==="crossfade")setClipFade(from,fromFade[0],duration);
      toTrack.clips=toTrack.clips.filter(clip=>clip.id!==to.id);
      for(const track of doc.tracks){
        for(const clip of track.clips){
          if(clip.id===to.id||clip.id===from.id)continue;
          if((clip.at||0)>=cut-.001)clip.at=Math.max(0,(clip.at||0)-duration);
        }
      }
      const insertion=doc.tracks.indexOf(fromTrack)+(kind==="crossfade"?1:0);
      doc.tracks.splice(Math.max(0,insertion),0,{clips:[to]});
    } else if (type === "order") {
      const requested = Array.isArray(operation.clipIds) ? operation.clipIds.map(String) : [];
      const videoClips = [...byId.values()]
        .filter(isVideoClip)
        .sort((first, second) => (first.at || 0) - (second.at || 0));
      const ids = requested.filter(id => videoClips.some(clip => clip.id === id));
      ensure(ids.length === videoClips.length && new Set(ids).size === videoClips.length && ids.every(id => videoClips.some(clip => clip.id === id)), "片段排序必须完整列出全部视频片段，配乐和白场不能混入顺序");
      ensure(!ids.some(id => locked.has(id)), "轨道包含锁定片段，请先在编辑器解锁");
      const currentOrder = videoClips.map(clip => clip.id);
      const sameOrder = ids.every((id, index) => id === currentOrder[index]);
      const videoTracks = doc.tracks.filter(track => track.clips.some(clip => videoClips.some(video => video.id === clip.id)));
      if (!sameOrder) {
        ensure(videoTracks.length === 1, "当前剪辑包含叠化或分层片段，不能整体重排；请先在 OpenFilm 中解除分层或只调整单轨顺序");
        const track = videoTracks[0];
        ensure(track.clips.every(isVideoClip),"视频轨包含手工页面或其他非视频片段，自动重排会改变其位置；请在 OpenFilm 中人工调整混合轨道");
        track.clips = ids.map(id => byId.get(id)!);
        let at = 0;
        for (const clip of track.clips) { clip.at = at; at += clipLength(clip); }
      }
    } else if (type === "sync-sources") {
      ensure(map, "缺少来源记录，无法自动同步；请从项目恢复点恢复来源记录");
      const existingVideoOnly = operation.existingVideoOnly === true;
      const sources = videoSources(runtime, project);
      for (const clip of byId.values()) {
        const clipMap = map.clips.find((item) => item.id === clip.id);
        if (!clipMap) continue;
        const music = !hasVideoSource(clipMap) && clip.attrs?.["data-role"] === "music";
        if (music && existingVideoOnly) continue;
        if (!hasVideoSource(clipMap) && !music) continue;
        const shot = sources.find(item => item.id === (clipMap.sourceId || clipMap.shotId));
        if (!music) ensure(shot?.valid && shot.videoPath, `「${clipMap.title || clip.id}」需要先采用有效视频`);
        const sourcePath = music ? project.musicPath : shot!.videoPath;
        if (music && !sourcePath) {
          ensure(!locked.has(clip.id), "配乐已锁定，请解锁后同步素材");
          for (const track of doc.tracks) track.clips = track.clips.filter((item) => item.id !== clip.id);
          map.clips = map.clips.filter((item) => item.id !== clip.id);
          continue;
        }
        const located = await runtime.resolveAsset(project.id, sourcePath!);
        const sourceHash = await fileHash(located.filename);
        ensure(music || !shot?.mediaHash || sourceHash === `sha256:${shot.mediaHash}`, '已采用视频内容已变化，请重新核验采用版本后再同步');
        if(!music&&shot&&playbackChanged(shot,clipMap)){
          const [start, end] = clip.time ?? [];
          if(existingVideoOnly){
            ensure(start !== undefined && end !== undefined && shot.inSeconds !== undefined && shot.outSeconds !== undefined && start >= shot.inSeconds - .001 && end <= shot.outSeconds + .001, '已采用区间不包含现有裁切，请在剪辑台核对后同步');
          }else{
            ensure(!locked.has(clip.id),`「${clipMap.title||clip.id}」已锁定，请解锁后同步播放区间`);
            const baseline=clipMap.sourcePlayback!;
            const fullRange=Math.abs((start??0)-baseline.inSeconds)<.001&&Math.abs((end??0)-baseline.outSeconds)<.001;
            ensure(fullRange,"已采用播放区间变化且片段已有人工裁切，请先核对裁切或恢复原采用区间后同步");
            ensure([...sequential].some(track=>track.clips.includes(clip)),"播放区间变化影响分层布局，请在 OpenFilm 中核对片段位置后再同步");
            clip.time=[shot.inSeconds!,shot.outSeconds!];rangeChangedClips.add(clip.id);
          }
        }
        if (sourceHash === clipMap.sourceHash && !clipMap.stale) {
          Object.assign(clipMap, {sourcePath, ...(!music && shot ? sourceMetadata(shot) : {})});
          continue;
        }
        ensure(!locked.has(clip.id), `「${clipMap.title || clip.id}」已锁定，请解锁后同步素材`);
        const metadata = await mediaMetadata(runtime, located.filename);
        const sourceDuration = music ? Number(metadata.streams?.find(stream => stream.codec_type === 'audio')?.duration || metadata.format?.duration) : videoStreamDuration(metadata);
        ensure((clip.time?.[1] || 0) <= sourceDuration + 0.05, `「${clipMap.title || clip.id}」新素材更短，请先缩短片段出点再同步`);
        if (music) ensure(metadata.streams?.some((stream) => stream.codec_type === "audio"), "配乐素材没有音频轨道");
        const srcName = `${clip.id.replace(/[^a-zA-Z0-9_-]/g, "_")}-${sourceHash.slice(-16)}${path.extname(located.filename) || ".mp4"}`;
        const target = await confined(runtime.projectRoot(project.id), `edit/openfilm/assets/${srcName}`, true);
        await fs.copyFile(located.filename, target);
        clip.src = path.posix.join("assets", srcName);
        clip.attrs = { ...clip.attrs, "data-source-hash": sourceHash };
        Object.assign(clipMap, { sourcePath, sourceHash, stale: false, ...(!music && shot ? sourceMetadata(shot) : {}) });
      }
      if (existingVideoOnly) {
        map.dependencyHash = hashText(JSON.stringify(map.clips));
        continue;
      }
      const track = doc.tracks
        .filter(item => item.clips.some(isVideoClip))
        .sort((first, second) => second.clips.filter(isVideoClip).length - first.clips.filter(isVideoClip).length)[0]
        || (doc.tracks[0] = { clips: [] });
      let at = filmEnd(doc.tracks.flatMap(item => item.clips).filter(isVideoClip));
      for (const shot of operation.preserveVideoSelection === true ? [] : sources.sort((first, second) => first.order - second.order)) {
        if (!shot.valid || !shot.videoPath || map.clips.some(item => (item.sourceId || item.shotId) === shot.id) || [...byId.values()].some((clip) => (map!.clips.find((item) => item.id === clip.id)?.sourceId || map!.clips.find((item) => item.id === clip.id)?.shotId || clip.attrs?.["data-segment-id"] || clip.attrs?.["data-shot-id"]) === shot.id)) continue;
        ensure(!track.locked, "镜头轨道已锁定，请先解锁后同步新镜头");
        const located = await runtime.resolveAsset(project.id, shot.videoPath);
        const sourceHash = await fileHash(located.filename);
        ensure(!shot.mediaHash || sourceHash === `sha256:${shot.mediaHash}`, '已采用视频内容已变化，请重新核验采用版本后再同步');
        const id = `${shot.sourceType}-${shot.id}`;
        ensure(!byId.has(id), "新镜头片段 ID 与现有片段冲突，请在编辑器更名后同步");
        const srcName = `${id.replace(/[^a-zA-Z0-9_-]/g, "_")}-${sourceHash.slice(-16)}${path.extname(located.filename) || ".mp4"}`;
        await fs.copyFile(located.filename, await confined(runtime.projectRoot(project.id), `edit/openfilm/assets/${srcName}`, true));
        const metadata = await mediaMetadata(runtime, located.filename);
        const inSeconds = shot.inSeconds ?? 0;
        const outSeconds = shot.outSeconds ?? Math.min(shot.duration, videoStreamDuration(metadata));
        const duration = outSeconds - inSeconds;
        ensure(Number.isFinite(duration) && duration > 0, "镜头视频时长无效");
        const clip: FilmClip = { id, src: path.posix.join("assets", srcName), at, time: [inSeconds, outSeconds], volume: 1, attrs: { ...sourceAttributes(shot), "data-source-hash": sourceHash, title: shot.title } };
        track.clips.push(clip);
        byId.set(id, clip);
        map.clips = map.clips.filter((item) => item.id !== id);
        map.clips.push({ id, ...sourceMetadata(shot), title: shot.title, sourcePath: shot.videoPath, sourceHash });
        at += duration;
      }
      if (project.musicPath && !map.clips.some((clip) => !hasVideoSource(clip) && clip.sourcePath)) {
        ensure(!byId.has("music"), "配乐片段 ID 与现有片段冲突，请在编辑器更名后同步");
        const located = await runtime.resolveAsset(project.id, project.musicPath);
        const metadata = await mediaMetadata(runtime, located.filename);
        ensure(metadata.streams?.some((stream) => stream.codec_type === "audio"), "配乐素材没有音频轨道");
        const duration = Math.min(at, Number(metadata.format?.duration));
        ensure(Number.isFinite(duration) && duration > 0, "配乐时长无效");
        const sourceHash = await fileHash(located.filename);
        const srcName = `music-${sourceHash.slice(-16)}${path.extname(located.filename) || ".mp3"}`;
        await fs.copyFile(located.filename, await confined(runtime.projectRoot(project.id), `edit/openfilm/assets/${srcName}`, true));
        const clip: FilmClip = { id: "music", src: path.posix.join("assets", srcName), at: 0, time: [0, duration], volume: project.musicVolume, sound: true, attrs: { "data-role": "music", title: "配乐" } };
        doc.tracks.push({ clips: [clip] });
        byId.set(clip.id,clip);
        map.clips.push({ id: "music", title: "配乐", sourcePath: project.musicPath, sourceHash });
      }
      map.dependencyHash = hashText(JSON.stringify(map.clips));
    } else throw new Error("不支持的 OpenFilm 编辑操作");
  }
  if (!reflowed) reflow();
  const originalLocked = parsed.doc.tracks.flatMap(track => track.clips).filter(clip => locked.has(clip.id));
  for (const clip of originalLocked) ensure(JSON.stringify(byId.get(clip.id)) === JSON.stringify(clip), "编辑会改变锁定片段，请先在编辑器解锁");
  const next = filmHtml(doc, before);
  if (hashText(await filmFile(runtime, project) || "") !== expectedHash) throw new Error("剪辑工程已被并发修改，请重新读取后再保存");
  if (next === before && !syncSources && !syncCanvas) return current;
  const recovery = await confined(runtime.projectRoot(project.id), `edit/openfilm/.film/recovery/${recoveryId}`, true);
  await fs.mkdir(recovery, { recursive: true });
  await fs.writeFile(path.join(recovery, "film.html"), before);
  const oldMap = previousDocument.map;
  await fs.writeFile(path.join(recovery, "project-map.json"), oldMap);
  if(previousDocument)await fs.writeFile(path.join(recovery,"document.json"),JSON.stringify(previousDocument));
  const pending = await confined(runtime.projectRoot(project.id), `edit/openfilm/.film-${recoveryId}.html`, true);
  const pendingMap=await confined(runtime.projectRoot(project.id),`edit/openfilm/.map-${recoveryId}.json`,true);
  const writeSourceMap=(syncSources||syncCanvas)&&!!map;
  try{
    await fs.writeFile(pending,next,{flag:'wx'});
    if(writeSourceMap)await fs.writeFile(pendingMap,JSON.stringify(map),{flag:'wx'});
    ensure(hashText(await filmFile(runtime,project)||'')===expectedHash,'剪辑工程已被并发修改，请重新读取后再保存');
    ensure(await fs.readFile(mapPath(runtime,project),'utf8')===oldMap,'剪辑来源记录已被并发修改，请重新读取后再保存');
    validate?.();
    try{renameSync(pending,openFilmPath(runtime,project));if(writeSourceMap)renameSync(pendingMap,mapPath(runtime,project));}
    catch(error){writeFileSync(openFilmPath(runtime,project),before);writeFileSync(mapPath(runtime,project),oldMap);throw error;}
  }finally{await fs.rm(pending,{force:true});await fs.rm(pendingMap,{force:true});}
  return readOpenFilm(runtime, project);
}

