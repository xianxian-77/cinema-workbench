import {createTaskRepository} from '../repositories';
import { promises as fs } from "node:fs";
import { createHash } from "node:crypto";
import { createReadStream, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import {createLibraryAssetService,libraryAssetCacheKey,libraryAssetQueueId,libraryAssetRecordId,type LibraryAssetEntry,type LibraryAccess} from '../library-assets';
import { Library } from "../../core/library";
import { confined, ensure, safeRelative, sha256 } from "../../core/files";
import type { Settings } from "../../../shared/types";
import type { Store } from '../../core/store';
import type { ModelGateway } from '../../../shared/model-execution';
import type { ProductionProject, ProductionTask } from "../../../shared/production-types";
import type { ProjectBackupInfo, ProjectFileCheck, ProjectStorageCheck } from "../../../shared/storage-types";
import {DESKTOP_BLOCKER_CODES, errorCode, ensureCoded} from "../../../shared/desktop-blocker-codes";
import { UNHANDLED } from "../contracts";
import { text } from "../validation";
import {groupProjectIds,ownerProjectId} from '../episodes';
import {saveProjectGroup,restoreProjectGroup,groupSnapshotInfo,scopedGroupProject,type GroupManifest,type GroupBackupPort,type GroupRestorePort} from '../project-group-storage';
import {readPrevisRestoreFiles,savedPrevisRouteBinding} from '../frame/previs-restore';
import {rebaseFrameRestore,rebasePrevisTaskRestore} from '../frame/storage';
import {rebaseFrameAssetLibrary} from '../frame/asset-library';
import {restoreFrameScriptReferenceId} from '../../../shared/frame-references';
import {projectSkillApplicationInstructions} from '../skill-context';
import {promptHash} from '../prompt-compilation';
import exclusionList from "../../../../scripts/excluded-names.json";

type ReadNasSettings = () => Settings | undefined | Promise<Settings | undefined>;

export interface AssetLibraryPort {
  store: Pick<Store,'get'|'put'|'query'|'transaction'|'delete'>;
  root: string;
  active: Map<string,AbortController>;
  isClosed: () => boolean;
  closeStoreWhenIdle: () => void;
  timestamp: () => string;
  emit: () => void;
  runFrame?: ModelGateway['runFrame'];
  getProject: (id:string) => ProductionProject;
  assetOf: (project:ProductionProject,id:unknown) => ProductionProject['assets'][number];
  resolveAsset: (projectId:string,requested:string) => Promise<{filename:string;root:string}>;
  readNasSettings?: ReadNasSettings;
}

export interface StorageActionPort extends Omit<GroupBackupPort & GroupRestorePort,'store'> {
  store: GroupBackupPort['store'] & GroupRestorePort['store'];
  metadataPath: string;
  normalizeProject: (project:ProductionProject) => ProductionProject;
  libraryAssets: ReturnType<typeof assetLibrary>;
  readNasSettings: ReadNasSettings;
}

/**
 * 排除清单的单一事实来源是 scripts/excluded-names.json。
 *
 * 该 JSON 在构建期由 esbuild 内联进 dist/main/main.cjs（打包态不会去磁盘读文件），
 * 开发态与测试态（tsx）则由模块加载器按相对路径解析到仓库内的同一文件，两态读到的是同一份清单。
 * package.json 的 build.extraResources.filter 按同一份清单的 packaging.filterPatterns 展开，
 * 两者的一致性由 work/packaging-filter-check.mjs 校验。
 *
 * 改动排除规则时：先改 scripts/excluded-names.json，再同步 package.json 的 filter，最后跑校验脚本。
 */
const excludedNames = new RegExp(
  `^(?:${exclusionList.storage.dotEnvFiles.map(name => `${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:\\..*)?`).join("|")}` +
    `|${exclusionList.storage.exactNames.map(name => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})$` +
    `|\\.(?:${exclusionList.storage.extensions.join("|")})$`,
  "i",
);

type BackupManifest = {
  schema: 1;
  id: string;
  projectId: string;
  title: string;
  createdAt: string;
  projectUpdatedAt: string;
  sourceRoot: string;
  files: Array<{ path: string; bytes: number; sha256: string }>;
  omitted: ProjectFileCheck[];
};
const identifier = (value: unknown) => {
  const result = text(value, "备份标识", 100);
  ensure(/^[a-zA-Z0-9-]+$/.test(result), "备份标识无效");
  return result;
};
const frameRecordKinds = ['frame-previs-task','frame-prompt-task','frame-content-candidate','frame-breakdown-history','frame-import'] as const;
const pathFields = new Set(["imagePath", "referenceImagePath", "videoPath", "musicPath", "sourcePath", "filePath", "skillSnapshotPath", "snapshotPath", "path", "inputImagePaths", "tailFramePath", "blendPath", "reportPath", "logPath", "previewPaths"]);
const secretText = /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|(?:sk-proj-|sk-ant-api)[A-Za-z0-9_-]{20,}|(?:api[_-]?key|access[_-]?token|refresh[_-]?token|password)\s*["']?\s*[:=]\s*["'][^"']{8,}/i;

async function digest(filename: string) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filename)) hash.update(chunk);
  return hash.digest("hex");
}

function portable<T>(value: T, sourceRoot: string, mode: "backup" | "restore", restoredRoot?: string, episodeIds?:ReadonlyMap<string,string>): T {
  const visit = (item: unknown, key = ""): unknown => {
    if (typeof item === "string") {
      if (key === "openFilmDocument.map") return JSON.stringify(visit(JSON.parse(item)));
      if (pathFields.has(key) || key === "inputImagePaths") {
        const absolute = path.isAbsolute(item) ? path.resolve(item) : path.resolve(sourceRoot, item);
        if (absolute === sourceRoot || absolute.startsWith(sourceRoot + path.sep)) {
          const relative = path.relative(sourceRoot, absolute).split(path.sep).join("/");
          return mode === "restore" && !["skillSnapshotPath", "snapshotPath", "path"].includes(key) ? path.join(restoredRoot!, relative) : relative;
        }
        return "";
      }
      return episodeIds?restoreFrameScriptReferenceId(item,episodeIds)||item:item;
    }
    if (Array.isArray(item)) return item.map(child => visit(child, key));
    if (item && typeof item === "object") return Object.fromEntries(Object.entries(item).map(([field, child]) => [field, key === "openFilmDocument" && "mapUnavailable" in item && ["film","map"].includes(field) ? child : visit(child, key === "openFilmDocument" && field === "map" ? "openFilmDocument.map" : field)]));
    return item;
  };
  return visit(value) as T;
}

async function fileChecks(runtime: Pick<GroupBackupPort,'projectRoot'|'store'>, project: ProductionProject): Promise<ProjectFileCheck[]> {
  const root = runtime.projectRoot(project.id);
  ensure(!(await fs.lstat(root)).isSymbolicLink(), "项目目录发生重定向，停止文件核验");
  const references = new Map<string, string>();
  const add = (filename: string | undefined, label: string) => { if (filename) references.set(filename, references.get(filename) || label); };
  const folders = new Set([project.skillSnapshotPath, project.assetMethodSnapshot?.path, project.openFilm ? "edit/openfilm" : undefined].filter(Boolean) as string[]);
  for (const binding of project.skillBindings || []) if (binding.path) folders.add(binding.path);
  const collect = (value: unknown) => {
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value)) { value.forEach(child => collect(child)); return; }
    for (const [key, child] of Object.entries(value)) {
      if (typeof child === "string" && pathFields.has(key) && !["skillSnapshotPath", "path"].includes(key)) add(child, ({ imagePath: "资产或参考帧", videoPath: "镜头视频", musicPath: "配乐", sourcePath: "分析卡", filePath: "生成产物" } as Record<string, string>)[key] || "项目文件");
      else if (["inputImagePaths","previewPaths"].includes(key) && Array.isArray(child)) child.forEach(filename => typeof filename === "string" && add(filename, "任务输入图片"));
      else if (key === "inputVideos" && Array.isArray(child)) child.forEach(video => typeof video?.path === "string" && add(video.path, "任务白模输入"));
      else if (key === "frozenImageInputs" && Array.isArray(child)) child.forEach(image => typeof image?.path === "string" && add(image.path, "冻结任务参考图"));
      else if (key === "skillSnapshotPath" && typeof child === "string") folders.add(child);
      else collect(child);
    }
  };
  if(project.frame) for(const folder of ['frame','frame-import']) {
    try {if((await fs.stat(path.join(root,folder))).isDirectory())folders.add(folder);} catch(error) {if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
  }
  collect(project);
  const tasks = createTaskRepository(runtime.store).project(project.id);
  tasks.forEach(task => collect(task));
  const checks: ProjectFileCheck[] = [];
  for (const [filename, label] of references) {
    const absolute = path.resolve(root, filename);
    if (!absolute.startsWith(root + path.sep)) {
      checks.push({ label, path: filename, state: "external", detail: "外部引用不进入项目备份" });
      continue;
    }
    try {
      const safe = await confined(root, path.relative(root, absolute));
      const info = await fs.stat(safe);
      ensure(info.isFile(), "引用不是普通文件");
      checks.push({ label, path: absolute, state: "verified", bytes: info.size, sha256: await digest(safe) });
    } catch (error) {
      checks.push({ label, path: absolute, state: (error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "unsafe", detail: (error as Error).message });
    }
  }
  for (const relative of folders) {
    const folder = path.resolve(root, relative);
    if (!folder.startsWith(root + path.sep)) { checks.push({ label: "Skill 快照", path: folder, state: "external", detail: "快照路径超出项目目录" }); continue; }
    try {
      await confined(root, path.relative(root, folder));
      const walk = async (directory: string) => {
        for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
          const filename = path.join(directory, entry.name);
          if (excludedNames.test(entry.name)) continue;
      if (entry.isSymbolicLink()) { checks.push({ label: "Skill 快照", path: filename, state: "unsafe", detail: "拒绝符号链接" }); continue; }
          if (entry.isDirectory()) await walk(filename);
          else if (entry.isFile() && !checks.some(check => check.path === filename)) checks.push({ label: "Skill 快照", path: filename, state: "verified", bytes: (await fs.stat(filename)).size, sha256: await digest(filename) });
          ensure(checks.length <= 20000, "项目文件超过 20000 项");
        }
      };
      await walk(folder);
    } catch (error) { checks.push({ label: "Skill 快照", path: folder, state: (error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "unsafe", detail: (error as Error).message }); }
  }
  for (const reference of project.references.filter(reference => reference.kind === "file")) checks.push({ label: `参考影片 · ${reference.name}`, path: reference.value, state: "external", detail: "原始参考影片不复制；已采样且在项目内的参考帧单独保留" });
  return checks;
}

export function assetLibrary(runtime:AssetLibraryPort,customAccess?:LibraryAccess){
  const access=customAccess||(()=>nasAccess(runtime.readNasSettings));
  const {store}=runtime,table='library-asset';
  const scopeSql="NULLIF(json_extract(payload,'$.nasId'),'')";
  function readEntry(recordId:string){
    const entry=store.get<LibraryAssetEntry>(table,recordId);
    return entry&&{...entry,recordId,nasId:entry.nasId||undefined};
  }
  function getEntry(id:string,nasId:string|undefined,allowUnbound=true){
    const scoped=readEntry(libraryAssetRecordId(nasId,id));
    if(scoped&&scoped.nasId===nasId)return scoped;
    const legacy=readEntry(id);
    if(legacy&&legacy.nasId===nasId)return legacy;
    if(nasId&&allowUnbound)return readEntry(libraryAssetRecordId(undefined,id))||(!legacy?.nasId?legacy:undefined);
  }
  function putEntry(entry:LibraryAssetEntry){
    const {recordId,...value}=entry;
    store.put(table,libraryAssetQueueId(entry),value);
  }
  function listEntries(nasId:string|undefined){
    const rows=store.query<{id:string;payload:string}>(`SELECT id,payload FROM records WHERE kind=? AND (${scopeSql} IS ? OR ${scopeSql} IS NULL) ORDER BY rowid DESC`,[table,nasId??null]);
    const found=new Map<string,LibraryAssetEntry>();
    for(const {id:recordId,payload} of rows){
      const entry=JSON.parse(payload) as LibraryAssetEntry;
      if(!found.has(entry.id)||entry.nasId&&!found.get(entry.id)?.nasId)found.set(entry.id,{...entry,recordId,nasId:entry.nasId||undefined});
    }
    return [...found.values()];
  }
  const service=createLibraryAssetService({
    root:runtime.root,active:runtime.active,isClosed:runtime.isClosed,closeStoreWhenIdle:runtime.closeStoreWhenIdle,
    timestamp:runtime.timestamp,emit:runtime.emit,runFrame:runtime.runFrame,getProject:runtime.getProject,assetOf:runtime.assetOf,
    ownerId:id=>ownerProjectId(store,id),resolveAsset:runtime.resolveAsset,
    projects:()=>store.query<{id:string;name:string}>(`SELECT id,json_extract(payload,'$.title') AS name
      FROM records WHERE kind='project' AND json_extract(payload,'$.parentProjectId') IS NULL
      AND json_extract(payload,'$.archivedAt') IS NULL ORDER BY json_extract(payload,'$.updatedAt') DESC`),
    configuredNasId:runtime.readNasSettings?async()=>(await runtime.readNasSettings?.())?.nasId||undefined:undefined,
    get:getEntry,list:listEntries,put:putEntry,
    bind(entry,nasId){
      const oldId=libraryAssetQueueId(entry),recordId=libraryAssetRecordId(nasId,entry.id);
      // The cache path stays valid if an unassigned upload already staged its original.
      const bound={...entry,recordId,nasId,cacheKey:libraryAssetCacheKey(entry)};
      store.transaction(()=>{
        ensure(!getEntry(entry.id,nasId,false),'该图片已加入当前资料库');
        putEntry(bound);
        store.delete(table,oldId);
      });
      Object.assign(entry,bound);
    },
    delete(id,nasId){const row=getEntry(id,nasId);if(row)store.delete(table,libraryAssetQueueId(row));},
    next(nasId){
      const row=store.query<{id:string;payload:string}>(`SELECT id,payload FROM records AS task
        WHERE kind=? AND json_extract(payload,'$.status') IN ('queued','classifying','waiting') AND COALESCE(json_extract(payload,'$.retryAt'),0)<=?
        AND (${scopeSql} IS ? OR (${scopeSql} IS NULL AND NOT EXISTS (
          SELECT 1 FROM records AS bound WHERE bound.kind=task.kind AND json_extract(bound.payload,'$.id')=json_extract(task.payload,'$.id')
          AND NULLIF(json_extract(bound.payload,'$.nasId'),'') IS ?))) ORDER BY rowid LIMIT 1`,[table,Date.now(),nasId??null,nasId??null])[0];
      if(!row)return undefined;
      const entry=JSON.parse(row.payload) as LibraryAssetEntry;
      return {...entry,recordId:row.id,nasId:entry.nasId||undefined};
    },
  },access);
  return service;
}

async function nasAccess(readNasSettings?: ReadNasSettings) {
  const settings = await readNasSettings?.();
  ensureCoded(settings?.nasPath && settings.nasId, DESKTOP_BLOCKER_CODES.nasLibrary, "请先选择并连接 NAS 资料库");
  const library = new Library({ settings: () => settings, saveSettings() {}, secret: async () => undefined });
  const root = await library.root();
  const guard = async () => {
    const current = await readNasSettings?.();
    ensure(current?.nasId === settings.nasId && current.nasPath === settings.nasPath, "NAS 配置已变化，请重新核验");
    ensure(await library.root() === root, "NAS 连接已变化");
  };
  await guard();
  return { root, guard, nasId:settings.nasId };
}

async function readBackup(directory: string): Promise<BackupManifest | GroupManifest> {
  const filename = await confined(directory, "manifest.json");
  ensure((await fs.stat(filename)).size < 10 * 1024 * 1024, "备份清单过大");
  const bytes = await fs.readFile(filename);
  ensure((await fs.readFile(await confined(directory, "READY"), "utf8")).trim() === sha256(bytes), "备份未完成或清单不一致");
  const manifest = JSON.parse(bytes.toString()) as BackupManifest | GroupManifest;
  ensure([1,2].includes(manifest.schema) && Array.isArray(manifest.files) && manifest.files.length <= 20003 && Array.isArray(manifest.omitted), "备份清单无效");
  if(manifest.schema===2) ensure(Array.isArray(manifest.projectIds) && ['backup','release'].includes(manifest.channel),'项目组清单无效');
  identifier(manifest.id); identifier(manifest.projectId);
  ensure(typeof manifest.title === "string" && typeof manifest.createdAt === "string" && typeof manifest.projectUpdatedAt === "string", "备份信息不完整");
  const unique = new Set<string>();
  for (const file of manifest.files) {
    safeRelative(file.path);
    ensure(!unique.has(file.path) && /^(?:files\/|project\.json$|tasks\.json$|frame-records\.json$|group\.json$)/.test(file.path), "备份文件路径无效或重复");
    ensure(Number.isSafeInteger(file.bytes) && file.bytes >= 0 && /^[a-f0-9]{64}$/.test(file.sha256), "备份文件校验信息无效");
    unique.add(file.path);
  }
  ensure(manifest.schema===2 ? unique.has('group.json') : unique.has("project.json") && unique.has("tasks.json"), "备份缺少项目记录");
  return manifest;
}

function infoOf(manifest: BackupManifest | GroupManifest, directory: string): ProjectBackupInfo {
  if(manifest.schema===2)return groupSnapshotInfo(manifest,directory);
  return { id: manifest.id, projectId: manifest.projectId, title: manifest.title, createdAt: manifest.createdAt, path: directory, files: manifest.files.filter(file=>file.path.startsWith("files/")).length, bytes: manifest.files.reduce((total, file) => total + file.bytes, 0), omitted: manifest.omitted.length, projectUpdatedAt: manifest.projectUpdatedAt };
}

async function backupList(root: string, projectId: string, channel:'backup'|'release'='backup') {
  let directory: string;
  try { directory = await confined(root, `projects/${identifier(projectId)}/${channel==='release'?'releases':'backups'}`); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
  const backups: ProjectBackupInfo[] = [];
  for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith(".") || !/^[a-zA-Z0-9-]+$/.test(entry.name)) continue;
    const candidate = await confined(directory, entry.name);
    try {
      const manifest = await readBackup(candidate);
      ensure(manifest.projectId === projectId && manifest.id === entry.name, "备份项目不一致");
      ensure(channel==='backup' ? manifest.schema===1 || manifest.channel==='backup' : manifest.schema===2 && manifest.channel==='release','版本类型不一致');
      backups.push(infoOf(manifest, candidate));
    } catch {}
  }
  return backups.sort((first, second) => second.createdAt.localeCompare(first.createdAt));
}

export async function handleStorageAction(action: string, input: Record<string, unknown>, runtime: StorageActionPort) {
  if (!action.startsWith("storage.")) return UNHANDLED;
  const {libraryAssets,readNasSettings}=runtime;
  if(action==='storage.assetUpload')return libraryAssets.enqueue(input,{nasId:(await readNasSettings())?.nasId||undefined});
  if(action==='storage.assetList')return libraryAssets.list();
  if(action==='storage.assetCatalog'){
    const catalog=await libraryAssets.catalog(input.refresh===true);
    if(typeof input.projectId!=='string')return catalog;
    const selected=runtime.store.query<{parentId:string|null}>(
      "SELECT json_extract(payload,'$.parentProjectId') AS parentId FROM records WHERE kind='project' AND id=? AND json_extract(payload,'$.archivedAt') IS NULL",
      [input.projectId],
    )[0];
    const groupId=selected?.parentId||input.projectId;
    return catalog.projects.some(project=>project.id===groupId)?{...catalog,preferredProjectId:groupId}:catalog;
  }
  if(action==='storage.assetFolderCreate')return libraryAssets.createFolder(input.projectId,input.category,input.name);
  if(action==='storage.assetFolderRename')return libraryAssets.renameFolder(input.projectId,input.category,input.id,input.name);
  if(action==='storage.assetImport')return libraryAssets.importImages(input.projectId,input.paths,input.folderId);
  if(action==='storage.assetImportRetry')return libraryAssets.retryImport(input.id,input.taskId);
  if(action==='storage.assetThumbnail')return libraryAssets.thumbnail(input);
  if(action==='storage.assetSource')return libraryAssets.source(input);
  if(action==='storage.assetRename')return libraryAssets.renameImage(input);
  if(action==='storage.assetDelete')return libraryAssets.remove(input);
  if(action==='storage.assetUploadState')return libraryAssets.status(input);
  ensure(["storage.verify", "storage.backups", "storage.backup", "storage.restore", "storage.catalog", "storage.publish", "storage.releases", "storage.import"].includes(action), "不支持的存储操作");
  if (action === "storage.catalog" || action==='storage.releases') {
    const access = await nasAccess(readNasSettings);
    let projectsRoot: string;
    try { projectsRoot = await confined(access.root, "projects"); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
    const results: ProjectBackupInfo[] = [];
    const entries = await fs.readdir(projectsRoot, { withFileTypes: true });
    ensure(entries.length <= 10000, "项目目录过多，请在 NAS 整理后刷新");
    for (const entry of entries) {
      if (!entry.isDirectory() || !/^[a-zA-Z0-9-]+$/.test(entry.name)) continue;
      await access.guard();
      results.push(...await backupList(access.root, entry.name, action==='storage.releases'?'release':'backup'));
      ensure(results.length <= 20000, "项目备份过多，请在 NAS 整理后刷新");
    }
    await access.guard();
    return results.sort((first, second) => second.createdAt.localeCompare(first.createdAt));
  }
  const selectedId = identifier(input.projectId);
  const localProject=runtime.store.get<ProductionProject>('project',selectedId);
  const projectId=localProject?ownerProjectId(runtime.store,selectedId):selectedId;
  const project = ["storage.restore", "storage.backups", "storage.import"].includes(action) ? runtime.store.get<ProductionProject>("project", projectId) : runtime.getProject(projectId);
  const policy={checkFiles:(project:ProductionProject)=>fileChecks(runtime,project),digest,excludedNames,secretText};
  if (action === "storage.verify") {
    const roots = groupProjectIds(runtime.store, projectId).map(id => runtime.projectRoot(id));
    const checks = (await Promise.all(groupProjectIds(runtime.store,projectId).map(id=>fileChecks(runtime,scopedGroupProject(runtime.getProject(id),projectId))))).flat();
    const files = [...new Map(checks.filter(check => check.state !== 'external' || !roots.some(root => check.path.startsWith(root + path.sep))).map(check => [`${check.state}:${check.path}`, check])).values()];
    let nas: ProjectStorageCheck["nas"];
    let backups: ProjectBackupInfo[] = [];
    try { const access = await nasAccess(readNasSettings); backups = await backupList(access.root, projectId); await access.guard(); nas = { connected: true, root: access.root, detail: backups.length ? "已找到独立项目备份，原项目仍在本机制作" : "尚未备份此项目，连接 NAS 不会自动迁移文件" }; }
    catch (error) { nas = { connected: false, root: "", detail: (error as Error).message, blockerCode: errorCode(error) === DESKTOP_BLOCKER_CODES.nasLibrary ? errorCode(error) : undefined }; }
    return { projectId, projectRoot: runtime.projectRoot(projectId), metadataPath: runtime.metadataPath, checkedAt: runtime.timestamp(), files, nas, backups } satisfies ProjectStorageCheck;
  }
  const access = await nasAccess(readNasSettings);
  if (action === "storage.backups") { const backups = await backupList(access.root, projectId); await access.guard(); return backups; }
  if(action==='storage.publish')return saveProjectGroup(runtime,projectId,access,policy,'release',text(input.versionLabel,'版本名称',120));
  if(action==='storage.backup' && groupProjectIds(runtime.store,projectId).length>1)return saveProjectGroup(runtime,projectId,access,policy,'backup');
  if(action==='storage.restore'||action==='storage.import'){
    const versionId=identifier(action==='storage.import'?input.releaseId:input.backupId);
    const directory=await confined(access.root,`projects/${projectId}/${action==='storage.import'?'releases':'backups'}/${versionId}`);
    const manifest=await readBackup(directory);
    ensure(manifest.projectId===projectId&&manifest.id===versionId,'版本所属项目不匹配');
    if(manifest.schema===2){
      ensure(manifest.channel===(action==='storage.import'?'release':'backup'),'版本类型不匹配');
      return restoreProjectGroup(runtime,manifest,directory,access,policy);
    }
    ensure(action==='storage.restore','固定版本格式无效');
  }
  const ensureIdle = () => {
    ensure(!runtime.isProjectBusy(projectId), "项目正在处理，请稍后备份或恢复");
    ensure(!createTaskRepository(runtime.store).blocking([projectId]).length, "项目还有进行中或结果不明的任务，请先完成、暂停自动制作并核对任务后备份");
  };
  if (action === "storage.backup") {
    ensureIdle();
    const original = JSON.stringify(project);
    const validateSnapshot = () => {
      ensureIdle();
      ensure(groupProjectIds(runtime.store, projectId).length === 1, '备份期间分集列表已变化，未发布遗漏分集的单集备份；本机内容已保留');
      ensure(JSON.stringify(runtime.getProject(projectId)) === original, "项目已变化，未发布旧备份，请重新备份");
    };
    const sourceRoot = runtime.projectRoot(projectId);
    const checks = await fileChecks(runtime, project!);
    ensure(!checks.some(check => check.state === "unsafe"), "存在不安全引用，请先查看文件核验结果");
    const id = runtime.uid();
    const parentParts = ["projects", `projects/${projectId}`, `projects/${projectId}/backups`];
    for (const relative of parentParts) {
      await access.guard();
      const directory = await confined(access.root, relative, true);
      try { await fs.mkdir(directory); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
      ensure((await fs.lstat(directory)).isDirectory() && !(await fs.lstat(directory)).isSymbolicLink(), "备份目录不安全");
    }
    const parent = await confined(access.root, `projects/${projectId}/backups`);
    const staging = path.join(parent, `.upload-${id}`);
    const final = path.join(parent, id);
    await access.guard();
    await fs.mkdir(staging);
    const manifest: BackupManifest = { schema: 1, id, projectId, title: project!.title, createdAt: runtime.timestamp(), projectUpdatedAt: project!.updatedAt, sourceRoot, files: [], omitted: checks.filter(check => check.state !== "verified") };
    const write = async (relative: string, content: Buffer) => {
      ensure(!secretText.test(content.subarray(0, 2 * 1024 * 1024).toString("utf8")), "文件疑似包含凭据，备份未发布");
      await access.guard();
      const target = await confined(staging, relative, true);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, content, { flag: "wx", mode: 0o600 });
      manifest.files.push({ path: relative, bytes: content.length, sha256: sha256(content) });
    };
    let promoted = false;
    let published = false;
    let readyCreated = false;
    try {
      const savedProject = portable(project!, sourceRoot, "backup");
      savedProject.references = savedProject.references.map(reference => reference.kind === "file" ? { ...reference, value: "", confirmed: false } : reference);
      delete savedProject.trainingJobId;
      await write("project.json", Buffer.from(JSON.stringify(savedProject, null, 2)));
      const tasks = createTaskRepository(runtime.store).project(projectId).map(task => {
        const saved = portable(task, sourceRoot, "backup");
        delete saved.executionSettings;
        return saved;
      });
      await write("tasks.json", Buffer.from(JSON.stringify(tasks, null, 2)));
      if(project!.frame){
        const records=frameRecordKinds.flatMap(kind=>runtime.store.entries<{projectId?:string}>(kind).filter(entry=>entry.value.projectId===projectId).map(entry=>({kind,id:entry.id,value:portable(entry.value,sourceRoot,'backup')})));
        await write('frame-records.json',Buffer.from(JSON.stringify(records,null,2)));
      }
      for (const file of checks.filter(check => check.state === "verified")) {
        const relative = path.relative(sourceRoot, file.path);
        if (relative.split(path.sep).some(part => excludedNames.test(part))) { manifest.omitted.push({ ...file, state: "unsafe", detail: "排除配置或凭据文件" }); continue; }
        await access.guard();
        const source = await confined(sourceRoot, relative);
        ensure(await digest(source) === file.sha256, "项目文件正在变化，请稍后重试备份");
        const targetRelative = `files/${relative.split(path.sep).join("/")}`;
        const target = await confined(staging, targetRelative, true);
        await fs.mkdir(path.dirname(target), { recursive: true });
        if (/\.(?:md|txt|json|yaml|yml|toml|html|js|ts|py|sh)$/i.test(relative)) {
          ensure((await fs.stat(source)).size <= 20 * 1024 * 1024, "文本文件过大，无法核验凭据");
          ensure(!secretText.test(await fs.readFile(source, "utf8")), "文件疑似包含凭据，备份未发布");
        }
        await access.guard();
        await fs.copyFile(source, target);
        const checksum = await digest(target);
        ensure(checksum === file.sha256, "文件传输后校验不一致，备份未发布");
        manifest.files.push({ path: targetRelative, bytes: file.bytes!, sha256: checksum });
      }
      validateSnapshot();
      const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2));
      await access.guard();
      await fs.writeFile(path.join(staging, "manifest.json"), manifestBytes, { flag: "wx", mode: 0o600 });
      await access.guard();
      await fs.rename(staging, final);
      promoted = true;
      await access.guard();
      validateSnapshot();
      writeFileSync(path.join(final, "READY"), sha256(manifestBytes), { flag: "wx", mode: 0o600 });
      readyCreated = true;
      validateSnapshot();
      published = true;
      return infoOf(manifest, final);
    } finally {
      if (readyCreated && !published) unlinkSync(path.join(final, 'READY'));
      if (!published) await access.guard().then(() => fs.rm(promoted ? final : staging, { recursive: true, force: true })).catch(() => undefined);
    }
  }
  ensureIdle();
  const backupId = identifier(input.backupId);
  const directory = await confined(access.root, `projects/${projectId}/backups/${backupId}`);
  const manifest = await readBackup(directory);
  ensure(manifest.schema===1,'单集备份格式无效');
  ensure(manifest.projectId === projectId && manifest.id === backupId, "备份项目不匹配");
  for (const file of manifest.files) {
    await access.guard();
    const source = await confined(directory, file.path);
    ensure((await fs.stat(source)).size === file.bytes && await digest(source) === file.sha256, "备份文件损坏，恢复已停止");
  }
  const id = runtime.uid();
  const staging = path.join(runtime.root, `.restore-${id}`);
  const final = path.join(runtime.root, id);
  await fs.mkdir(staging);
  try {
    for (const file of manifest.files.filter(file => file.path.startsWith("files/"))) {
      await access.guard();
      const relative = safeRelative(file.path.slice(6));
      const target = await confined(staging, relative, true);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.copyFile(await confined(directory, file.path), target);
      ensure(await digest(target) === file.sha256, "恢复文件校验不一致");
    }
    const projectFile = await confined(directory, "project.json");
    const tasksFile = await confined(directory, "tasks.json");
    ensure((await fs.stat(projectFile)).size < 25 * 1024 * 1024 && (await fs.stat(tasksFile)).size < 25 * 1024 * 1024, "备份记录过大");
    const projectBytes = await fs.readFile(projectFile, "utf8");
    const tasksBytes = await fs.readFile(tasksFile, "utf8");
    const saved = JSON.parse(projectBytes) as ProductionProject;
    ensure(saved.id === projectId && Array.isArray(saved.assets) && Array.isArray(saved.shots) && Array.isArray(saved.timeline) && typeof saved.script === "string", "项目记录无效");
    ensure(!saved.parentProjectId, '此备份属于多集项目，不能作为独立项目恢复');
    const storedTasks = JSON.parse(tasksBytes) as ProductionTask[];
    ensure(Array.isArray(storedTasks) && storedTasks.every(task => task.projectId === projectId && typeof task.id === "string" && ["completed", "failed", "cancelled"].includes(task.status)), "任务记录无效");
    const original = runtime.normalizeProject(portable(saved, manifest.sourceRoot, "restore", manifest.sourceRoot));
    const episodeIds = new Map([[projectId,id]]);
    const restored = runtime.normalizeProject(portable(saved, manifest.sourceRoot, "restore", final,episodeIds));
    const taskIds = new Map(storedTasks.map(task => [task.id, runtime.uid()]));
    const mapTask = (taskId: string | undefined) => taskId ? taskIds.get(taskId) : undefined;
    restored.id = id;
    rebaseFrameAssetLibrary(restored, projectId, id);
    for (const assets of [restored.assets, ...(restored.versionSnapshots || []).map(snapshot => snapshot.assets)]) {
      for (const asset of assets) if (asset.purpose === 'atmosphere' && asset.sourceEpisodeId === projectId) asset.sourceEpisodeId = id;
    }
    delete restored.parentProjectId;
    for (const snapshot of restored.versionSnapshots || []) {
      snapshot.projectId = id;
      snapshot.lastExportTaskId = mapTask(snapshot.lastExportTaskId);
    }
    restored.title = `${saved.title}（恢复）`;
    restored.createdAt = restored.updatedAt = runtime.timestamp();
    delete restored.archivedAt; delete restored.trainingJobId;
    delete restored.draftCheckpoints;
    restored.lastExportTaskId = mapTask(restored.lastExportTaskId);
    restored.draftExportTaskId = mapTask(restored.draftExportTaskId);
    const available = new Set(manifest.files.filter(file => file.path.startsWith("files/")).map(file => path.join(final, file.path.slice(6))));
    for (const asset of restored.assets) {
      asset.revisions = asset.revisions.filter(revision => available.has(revision.imagePath));
      if (!asset.revisions.some(revision => revision.id === asset.adoptedRevisionId)) delete asset.adoptedRevisionId;
      if (!asset.revisions.some(revision => revision.id === asset.referenceRevisionId)) delete asset.referenceRevisionId;
      if (!asset.revisions.some(revision => revision.id === asset.draftRevisionId)) delete asset.draftRevisionId;
    }
    for (const shot of restored.shots) {
      shot.adoptedTaskId = mapTask(shot.adoptedTaskId); shot.draftTaskId = mapTask(shot.draftTaskId);
      if (shot.videoPath && !available.has(shot.videoPath)) { delete shot.videoPath; delete shot.adoptedTaskId; shot.stale = true; }
    }
    restored.timeline = restored.timeline.filter(clip => available.has(clip.videoPath));
    restored.draftTimeline = restored.draftTimeline?.filter(clip => available.has(clip.videoPath));
    if (restored.musicPath && !available.has(restored.musicPath)) delete restored.musicPath;
    const tasks = storedTasks.map(task => {
      const recovered = portable(task, manifest.sourceRoot, "restore", final,episodeIds);
      recovered.id = taskIds.get(task.id)!; recovered.projectId = id;
      recovered.retryOfTaskId = mapTask(recovered.retryOfTaskId);
      delete recovered.batchId; delete recovered.remoteId; delete recovered.automation; delete recovered.budgetReservation; delete recovered.executionSettings;
      recovered.queuePaused = true;
      recovered.pauseSources = ['recovery'];
      recovered.submissionState = "confirmed-not-submitted";
      recovered.remoteResolution = recovered.status === "completed" ? "completed" : "failed";
      if (recovered.filePath && !available.has(recovered.filePath)) { delete recovered.filePath; recovered.status = "failed"; recovered.error = "备份未包含此生成文件"; }
      return recovered;
    });
    const previsIds=new Map<string,string>();
    const frameRecords:Array<{kind:string;id:string;value:Record<string,any>;original?:Record<string,any>}>=[];
    if(manifest.files.some(file=>file.path==='frame-records.json')){
      const filename=await confined(directory,'frame-records.json');ensure((await fs.stat(filename)).size<25*1024*1024,'FRAME历史记录过大');
      const records=JSON.parse(await fs.readFile(filename,'utf8'));
      ensure(Array.isArray(records)&&records.length<=10000,'FRAME历史记录无效');
      for(const record of records){
        ensure(frameRecordKinds.includes(record.kind)&&typeof record.id==='string'&&record.value?.projectId===projectId,'FRAME历史记录不属于此项目');
        const value=portable(record.value,manifest.sourceRoot,'restore',final,episodeIds) as Record<string,unknown>;
        const recordId=runtime.uid();value.id=recordId;value.projectId=id;
        if(record.kind==='frame-previs-task'){
          previsIds.set(record.id,recordId);
          if(['planning','rendering'].includes(String(value.status)))value.status='interrupted';
          for(const image of Array.isArray(value.images)?value.images as Array<{path?:string}>:[])if(typeof image.path==='string')image.path=path.join(final,safeRelative(image.path));
        }
        if(record.kind==='frame-prompt-task'){
          if(value.status==='running')value.status='interrupted';
          for(const image of Array.isArray(value.images)?value.images as Array<{path?:string}>:[])if(typeof image.path==='string')image.path=path.join(final,safeRelative(image.path));
        }
        frameRecords.push({kind:record.kind,id:recordId,value,...(record.kind==='frame-previs-task'?{original:record.value}:{})});
      }
    }
    const mappedPrevis=(id:string)=>previsIds.get(id)||id;
    for(const {value,kind} of frameRecords)if(kind==='frame-previs-task'){
      if(value.cameraRevision?.baseTaskId)value.cameraRevision.baseTaskId=mappedPrevis(value.cameraRevision.baseTaskId);
      if(value.revisionBaseline?.taskId)value.revisionBaseline.taskId=mappedPrevis(value.revisionBaseline.taskId);
    }
    for(const frame of [restored.frame,...(restored.versionSnapshots||[]).map(snapshot=>snapshot.frame)])for(const program of frame?.programs||[]){
      for(const review of program.cameraSettingsReview?.previs||[])review.taskId=mappedPrevis(review.taskId);
      for(const segment of program.segments){
        for(const binding of [segment.previs,savedPrevisRouteBinding(segment)])if(binding)binding.taskId=mappedPrevis(binding.taskId);
        if(typeof segment.textReview?.previsCameraTask==='string')segment.textReview.previsCameraTask=mappedPrevis(segment.textReview.previsCameraTask);
        delete segment.promptCompilation;
      }
    }
    for(const task of tasks)for(const video of task.inputVideos||[]){
      video.taskId=previsIds.get(video.taskId)||video.taskId;
      video.path=path.join(final,safeRelative(video.path));
    }
    const restoredFileHashes=new Map(manifest.files.filter(file=>file.path.startsWith('files/')).map(file=>[path.join(final,file.path.slice(6)),file.sha256]));
    rebaseFrameRestore(original,restored,storedTasks,tasks,taskIds,{fileHashes:restoredFileHashes});
    const stagedRuntime={projectRoot:(id:string)=>id===restored.id||id===restored.parentProjectId?staging:runtime.projectRoot(id)};
    for(const record of frameRecords)if(record.kind==='frame-previs-task'&&record.original){
      const evidence=await readPrevisRestoreFiles(record.value,record.original.id,restoredFileHashes,final,
        entry=>path.join(staging,path.relative(final,entry)));
      if(!rebasePrevisTaskRestore(original,restored,record.value,restoredFileHashes,record.original,evidence))continue;
      const rules=await projectSkillApplicationInstructions(stagedRuntime,restored,'video');
      record.value.rules=rules;record.value.ruleHash=promptHash(rules);
    }
    for (const snapshot of restored.versionSnapshots || []) {
      const old=original.versionSnapshots?.find(item=>item.id===snapshot.id);
      if (!old?.frame || !snapshot.frame) continue;
      // Snapshot IDs identify versions, not the project whose Skill/source signature they carry.
      const oldProject={...original,...old,id:original.id}, newProject={...restored,...snapshot,id:restored.id};
      rebaseFrameRestore(oldProject,newProject,storedTasks,structuredClone(tasks),taskIds,{fileHashes:restoredFileHashes});
      snapshot.frame=newProject.frame;
      delete snapshot.lastExportTaskId;
    }
    const restoreEditorMap = (value: string) => {
      const map = JSON.parse(value);
      ensure(map.projectId === projectId && Array.isArray(map.clips), '剪辑来源记录与备份项目不匹配');
      map.projectId = id;
      for (const clip of map.clips) {
        if (typeof clip.sourceTaskId === 'string') clip.sourceTaskId = mapTask(clip.sourceTaskId);
        if (typeof clip.sourcePath === 'string') clip.sourcePath = portable({sourcePath: clip.sourcePath}, manifest.sourceRoot, 'restore', final).sourcePath;
      }
      return JSON.stringify(map, null, 2);
    };
    const restoreEditorFilm = (film: string) => film.replace(/\b(data-(?:project|episode|source-task)-id)\s*=\s*(["'])([^"']+)\2/g, (attribute, name, quote, value) => {
        const mapped = value === projectId ? id : taskIds.get(value);
        return mapped ? `${name}=${quote}${mapped}${quote}` : attribute;
      });
    for (const snapshot of restored.versionSnapshots || []) if (snapshot.openFilmDocument && !snapshot.openFilmDocument.mapUnavailable) {
      const oldDocument = saved.versionSnapshots?.find(item => item.id === snapshot.id)?.openFilmDocument;
      if (oldDocument) snapshot.openFilmDocument.map = restoreEditorMap(oldDocument.map);
      snapshot.openFilmDocument.film = restoreEditorFilm(snapshot.openFilmDocument.film);
    }
    const mapFile=path.join(staging,'edit/openfilm/project-map.json');
    try {
      await fs.writeFile(mapFile,restoreEditorMap(await fs.readFile(mapFile,'utf8')));
    } catch(error) {if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
    const filmFile = path.join(staging, 'edit/openfilm/film.html');
    try {await fs.writeFile(filmFile, restoreEditorFilm(await fs.readFile(filmFile, 'utf8')));} catch (error) {if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;}
    await access.guard();
    await fs.rename(staging, final);
    runtime.store.transaction(() => {
      runtime.store.put("project", id, restored);
      for (const task of tasks) runtime.store.put("task", task.id, task);
      for(const record of frameRecords)runtime.store.put(record.kind,record.id,record.value);
    });
    runtime.emit();
    return restored;
  } finally { await fs.rm(staging, { recursive: true, force: true }).catch(() => undefined); }
}
