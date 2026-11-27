import {createTaskRepository,createSessionRepository} from '../repositories';
import {validCanvasSize} from '../../../shared/project-format';
import {readScriptFile} from '../script-file';
import { ensure } from "../../core/files";
import type {
  ProductionProject,
  ProductionState,
  ProductionTask,
  ProductionVersionSnapshot,
  ProductionVersionSnapshotPage,
} from "../../../shared/production-types";
import { productionStages } from "../../../shared/production-types";
import type { ProjectAspectRatio } from "../../../shared/production-types";
import { projectAspectRatio, projectAspectRatios, projectFormat, projectFormats } from "../../../shared/project-format";
import { record, text } from "../validation";
import { UNHANDLED } from "../contracts";
import {updateWorkspaceScript} from '../workspace-input';
import type { Store } from '../../core/store';
import type { TrainingJob } from "../../../shared/types";
import { mergeProjectEvidence } from "../evidence";
import { frameTimelineSignature, timelineSignature } from "../timeline-validation";
import { captureOpenFilm, restoreOpenFilmDocument } from "../openfilm";
import { automationPolicy, hasDraftCheckpoint } from "../automation";
import {aspectLockedMessage, formatTaskRequiresVersion, projectAspectMaterial, projectFormatLocked} from "../aspect-lock";
import { blocksNewSubmission } from '../queue';
import { hasPendingAssistantWork } from '../assistant-types';
import type { purgeProject } from '../project-purge';
import { listTaskCenter } from '../task-list';
import {groupProjectIds, mergeEpisodeProject, ownerProjectId} from '../episodes';
import {workbenchProjectActivity,workbenchProjectDetail,workbenchShellState,workbenchState} from '../workbench-state';
import {workspaceGenerationTasksAsync,workspaceFrameActivity,workspaceTaskPageAsync,workspaceUsageAsync} from '../workspace-projection';
import { initProject, type ProjectInitPort, type ScriptMode } from '../project-init';
import {restoreWorkflowCompatibility} from '../workflow-compatibility';
import {FRAME_SCRIPT_MAX_CHARS} from '../../../shared/frame-production';
const sameGroup = (first: string[], second: string[]) => first.length === second.length && first.every((id, index) => id === second[index]);

/**
 * 建项目时的剧本准备方式。
 *
 * 桌面「新建项目」与助手 `projects.create` 现在共用同一条流水线，
 * 入口只声明「导入 / 创作 / 拆解 / 不准备」，不再各自复制实现。
 */
function projectScriptMode(value: unknown): ScriptMode | undefined {
  if (value === "import") return "import";
  if (value === "create") return "create";
  if (value === "analyze") return "analyze";
  return undefined;
}

export interface ProjectActionPort {
  store: Pick<Store,'get'|'getAsync'|'query'|'queryAsync'|'list'|'put'|'delete'|'transaction'>;
  root: string;
  projectRoot: (id:unknown) => string;
  settings: ProductionState['settings'];
  uid: () => string;
  timestamp: () => string;
  getProject: (id:unknown) => ProductionProject;
  saveProject: (project:ProductionProject) => ProductionProject;
  normalizeProject: (project:ProductionProject) => ProductionProject;
  busyProjects: Pick<Set<string>,'has'|'add'|'delete'>;
  hasScopedWork: (id:string) => boolean;
  closeStoreWhenIdle: () => void;
  emit: () => void;
  getTrainingJob: (id:string) => Promise<TrainingJob>;
  syncEvidence: (project:ProductionProject,job:TrainingJob) => Promise<void>;
  initialization: ProjectInitPort;
  workbench: Parameters<typeof workbenchState>[1];
  taskCenter: Parameters<typeof listTaskCenter>[1];
  purge: (project:ProductionProject) => ReturnType<typeof purgeProject>;
  saveScript: ProjectInitPort['importScript'];
  frameScript: (action:'frame.script.save'|'frame.script.import',input:Record<string,unknown>) => Promise<unknown>;
}

export async function handleProjectAction(
  action: string,
  input: Record<string, unknown>,
  runtime: ProjectActionPort,
): Promise<unknown | typeof UNHANDLED> {
  const {
    store,
    emit,
    settings,
    uid,
    timestamp,
    getProject,
    saveProject,
    busyProjects,
    hasScopedWork,
    closeStoreWhenIdle,
  } = runtime;

  const clone = <T,>(value: T): T => value === undefined ? value : JSON.parse(JSON.stringify(value)) as T;
  const projectTasks = (id: string) => createTaskRepository(store).project(id);
  const ensureFormatIdle = (project:ProductionProject) => {
    const ids=groupProjectIds(store,project.id),group=ids.map(id=>getProject(id));
    const pending=ids.flatMap(id=>projectTasks(id)).find(blocksNewSubmission);
    ensure(!pending,`任务「${pending?.id}」仍在进行或结果待核对，请先在任务中心停止尚未提交的任务，或核实原请求，再创建画幅版本`);
    ensure(group.every(item=>item.frame?.automation?.status!=='running'&&!busyProjects.has(item.id)&&!hasScopedWork(item.id)),'项目组仍在制作，请先暂停自动制作并等待当前操作结束，再创建画幅版本');
  };
  const ensureLocallyIdle = (project: ProductionProject) => {
      ensure(runtime.getProject(project.id).frame?.automation?.status!=="running","自动草稿正在运行，请先暂停再执行此操作");
      ensure(!busyProjects.has(project.id) && !hasScopedWork(project.id), "项目正在分析，请完成或停止后再删除");
      ensure(!projectTasks(project.id).some(blocksNewSubmission), "项目还有进行中或结果不明的任务，请先停止或核实任务后再删除");
      ensure(!createSessionRepository(store).project(project.id).some(session => (['ready', 'running', 'waiting'].includes(session.status) || hasPendingAssistantWork(session))), '项目助手仍在执行、待确认或有结果待核对，请先处理后再删除');
      ensure(!store.list<{projectId: string; state: string}>('assistant-chat-submission').some(submission => submission.projectId === project.id && submission.state === 'pending'), '项目还有待回报的对话，请稍后再删除');
  };
  const ensureIdle = async (project: ProductionProject) => {
    ensureLocallyIdle(project);
    if (project.trainingJobId) {
      const job = await runtime.getTrainingJob(project.trainingJobId);
      ensure(!["queued", "running"].includes(job.status), "项目正在训练 Skill，请先停止训练后再删除");
    }
    ensureLocallyIdle(project);
  };
  const snapshotOf = async (
    project: ProductionProject,
    label: string,
    reason: string,
    allowUnavailableMap=false,
  ): Promise<ProductionVersionSnapshot> => ({
    id: uid(), projectId: project.id, label, reason, createdAt: timestamp(),
    aspectRatio: project.aspectRatio, canvasSize: clone(project.canvasSize), formatVersionId:project.formatVersionId, formatVersions:clone(project.formatVersions), frame: clone(project.frame), projectFramework: clone(project.projectFramework),
    script: project.script, scriptRevisions: clone(project.scriptRevisions),
    assets: clone(project.assets), assetLibrary: clone(project.assetLibrary), shots: clone(project.shots), timeline: clone(project.timeline),
    musicPath: project.musicPath, musicVolume: project.musicVolume, exportPreset: project.exportPreset,
    openFilm: clone(project.openFilm),
    openFilmBrief: clone(project.openFilmBrief),
    openFilmDocument: await captureOpenFilm(runtime, project,allowUnavailableMap),
    lastExportTaskId: project.lastExportTaskId,
    skillId: project.skillId, skillName: project.skillName, skillVersion: project.skillVersion,
    skillSnapshotPath: project.skillSnapshotPath, skillHash: project.skillHash, skillBindings: clone(project.skillBindings),
    timelineSignature: timelineSignature(project),
    summary: {
      assets: project.assets.length, shots: project.shots.length, clips: project.timeline.length,
    },
  });
  const snapshotDiff = (project: ProductionProject, snapshot: ProductionVersionSnapshot) => {
    const changed: string[] = [];
    if (JSON.stringify(project.frame) !== JSON.stringify(snapshot.frame)) changed.push("frame");
    if (JSON.stringify(project.projectFramework) !== JSON.stringify(snapshot.projectFramework)) changed.push("framework");
    if (project.script !== snapshot.script) changed.push("script");
    if (JSON.stringify(project.assets) !== JSON.stringify(snapshot.assets) || JSON.stringify(project.assetLibrary) !== JSON.stringify(snapshot.assetLibrary)) changed.push("assets");
    if (JSON.stringify(project.shots) !== JSON.stringify(snapshot.shots)) changed.push("shots");
    if (JSON.stringify(project.timeline) !== JSON.stringify(snapshot.timeline)) changed.push("timeline");
    if (JSON.stringify(project.openFilm) !== JSON.stringify(snapshot.openFilm)) changed.push("edit");
    if (JSON.stringify(project.openFilmBrief) !== JSON.stringify(snapshot.openFilmBrief)) changed.push("edit");
    if (project.skillHash !== snapshot.skillHash) changed.push("style");
    if (projectAspectRatio(project) !== projectAspectRatio(snapshot)||project.formatVersionId!==snapshot.formatVersionId||JSON.stringify(project.canvasSize)!==JSON.stringify(snapshot.canvasSize)) changed.push("format");
    const snapshotTimeline = snapshot.frame ? frameTimelineSignature(snapshot) : snapshot.timelineSignature;
    if (timelineSignature(project) !== snapshotTimeline && !changed.includes("timeline")) changed.push("timeline");
    const impact = changed.map((field) => ({
      frame: "制作方案或片段版本变化，需要重新核对提示词、视频与剪辑",
      framework: "项目框架变化，需要重新核对剧本、镜头、资产与后续视频",
      script: "剧本变化，需要检查并重新确认对应分场",
      assets: "资产版本变化，需要重新确认资产并检查引用镜头",
      shots: "分镜脚本变化，需要重新确认分镜脚本并重新生成受影响视频",
      timeline: "时间线变化，需要重新导出剪辑成片",
      edit: "OpenFilm 工程变化，需要重新检查并导出剪辑成片",
      style: "风格快照变化，需要重新核对提示词与生成参数",
      format: "项目画幅变化，视频生成和导出采用恢复版本的画幅",
    } as Record<string, string>)[field]);
    return { changed, impact, isCurrent: changed.length === 0 };
  };

  switch (action) {
      case 'frame.script.draft': return updateWorkspaceScript(action,input,runtime);
      case 'scripts.read': return readScriptFile(input.path);
      case 'workbench.state': return workbenchState(input, runtime.workbench);
      case 'workbench.shell': return workbenchShellState(input, runtime.workbench);
      case 'workbench.project': return workbenchProjectDetail(input, runtime.workbench);
      case 'workbench.projectActivity': return workbenchProjectActivity(input, runtime.workbench);
      case 'workbench.tasks': return workspaceTaskPageAsync(store,input);
      case 'workbench.usage': return workspaceUsageAsync(store,input);
      case 'workbench.activity': return workspaceGenerationTasksAsync(store);
      case 'workbench.frameActivity': return workspaceFrameActivity(store,typeof input.projectId==='string'?input.projectId:undefined);
      case 'tasks.list': return listTaskCenter(input, runtime.taskCenter);
      case 'projects.options': {
        const summaries = store.query<{id: string; title: string; parentProjectId: string | null; episodeNumber: number | null; episodeTitle: string | null; archivedAt: string | null}>(`SELECT id,json_extract(payload,'$.title') AS title,json_extract(payload,'$.parentProjectId') AS parentProjectId,json_extract(payload,'$.episodeNumber') AS episodeNumber,json_extract(payload,'$.episodeTitle') AS episodeTitle,json_extract(payload,'$.archivedAt') AS archivedAt FROM records WHERE kind='project' ORDER BY json_extract(payload,'$.updatedAt') DESC,id`);
        return summaries.map(project => {const owner = summaries.find(item => item.id === project.parentProjectId) || project; return {...project, title: owner.title, parentProjectId: project.parentProjectId || undefined, episodeNumber: project.episodeNumber || 1, episodeTitle: project.episodeTitle || `第${project.episodeNumber || 1}集`, archivedAt: owner.archivedAt || project.archivedAt || undefined, assets: [], shots: []};});
      }
      case "state": {
        for (const project of store.list<ProductionProject>("project").filter((item) => !item.archivedAt && !item.parentProjectId).map(item => getProject(item.id))) {
          if (!project.trainingJobId) continue;
          try {
            const job = await runtime.getTrainingJob(project.trainingJobId);
            await runtime.syncEvidence(project, job);
            const fresh = getProject(project.id);
            const original = JSON.stringify(fresh);
            mergeProjectEvidence(fresh, project);
            if (JSON.stringify(fresh) !== original) saveProject(fresh);
          } catch {}
        }
        const allProjects = store.list<ProductionProject>("project").map(item => getProject(item.id)).map((project) => ({ ...project, draftReadyStages: productionStages.filter((stage) => hasDraftCheckpoint(project, stage)) }));
        const activeIds = new Set(allProjects.filter((project) => !project.archivedAt).map((project) => project.id));
        return {
          projects: allProjects.filter((project) => !project.archivedAt),
          archivedProjects: allProjects.filter((project) => project.archivedAt),
          pendingProjectCleanup: store.list('project-purge-pending').length,
          tasks: createTaskRepository(store).query({projectIds:[...activeIds]}),
          batches: createTaskRepository(store).batches([...activeIds]),
          settings,
        } satisfies ProductionState;
      }
      case "projects.create": {
        // 建项目与准备剧本正文收敛到同一条流水线：
        // 桌面「新建项目」与助手 projects.create 现在走完全相同的语义，
        // 不再出现「手机建的项目是空壳、没有剧本正文」的分叉。
        const result = await initProject(runtime.initialization, {
          title: text(input.title, "项目名称", 120),
          brief: input.brief === undefined ? undefined : String(input.brief),
          styleGoal: input.styleGoal === undefined ? undefined : String(input.styleGoal),
          aspectRatio: input.aspectRatio === undefined ? undefined : String(input.aspectRatio),
          skillId: input.skillId === undefined ? undefined : String(input.skillId),
          automationPolicy: input.automationPolicy,
          workflow: input.workflow, initialSetup:input.initialSetup, initialScriptName:input.initialScriptName,
          frameConfig: input.frameConfig,
        }, {
          scriptMode: projectScriptMode(input.script),
          sourcePath: input.sourcePath === undefined ? undefined : String(input.sourcePath),
        });
        return {...result.project, creation: {scriptPrepared: result.scriptPrepared, scriptIssue: result.scriptIssue}};
      }
      case "projects.update": {
        const project = getProject(input.id);
        ensure(!project.archivedAt, "项目已在回收站，请先恢复");
        const patch = record(input.patch);
        ensure(patch.createFormatVersion===undefined||typeof patch.createFormatVersion==='boolean','新画幅版本选项无效');
        if(patch.createFormatVersion===true)ensure(patch.aspectRatio!==undefined&&patch.aspectRatio!==projectAspectRatio(project),'请选择不同的目标画幅');
        if(patch.setupFormat!==undefined){
          ensure(project.frame&&project.initialSetup,'这个项目已完成首次设置');
          const format=record(patch.setupFormat), size={width:format.width,height:format.height};
          ensure(validCanvasSize(size),'画幅长短边须为不同的 64–8192 之间的偶数像素');
          const policy=automationPolicy(format.policy);
          project.canvasSize=size;project.frameProductionPolicy=policy;
          project.aspectRatio=size.width>size.height?'16:9':'9:16';
          project.exportPreset=projectFormats[project.aspectRatio].exportPreset;
        }
        if(patch.finishSetup===true){ensure(project.initialSetup&&project.canvasSize,'请先设置项目画幅');delete project.initialSetup;delete project.initialScriptName;}
        if (patch.automationPolicy !== undefined) {const policy = automationPolicy(patch.automationPolicy); ensure(!project.frame || policy.mode === "manual", "FRAME 流程按段手动提交，请使用手动模式"); project.automationPolicy = policy;}
        if (patch.title !== undefined)
          project.title = text(patch.title, "项目名称", 120);
        if (patch.brief !== undefined) {
          ensure(typeof patch.brief==='string'&&[...patch.brief].length<=FRAME_SCRIPT_MAX_CHARS,`故事方向最多 ${FRAME_SCRIPT_MAX_CHARS} 字；原内容未修改`);
          project.brief = patch.brief;
        }
        if (patch.styleGoal !== undefined) {
          ensure(typeof patch.styleGoal==='string'&&[...patch.styleGoal].length<=10000,'风格要求最多 10000 字；原内容未修改');
          project.styleGoal = patch.styleGoal;
        }
        if (patch.aspectRatio !== undefined && patch.aspectRatio !== projectAspectRatio(project)) {
          ensure(projectAspectRatios.some((ratio) => ratio === patch.aspectRatio), "项目画幅仅支持 16:9 或 9:16");
          const ids = groupProjectIds(store, project.id);
          const group = ids.map(id => getProject(id));
          const tasks=ids.flatMap(id=>projectTasks(id));
          ensureFormatIdle(project);
          const owner = getProject(ownerProjectId(store, project.id));
          const material = projectAspectMaterial(owner);
          const locked = projectFormatLocked({
            material,
            hasTasks: tasks.some(formatTaskRequiresVersion),
            hasVideos: group.some(item => item.shots.some(shot => shot.videoPath)),
          });
          ensure(!locked||patch.createFormatVersion===true, aspectLockedMessage);
          const previous=projectFormat(project),at=timestamp();
          const history=[...(project.formatVersions||[])];
          if(!project.formatVersionId)history.push({id:uid(),aspectRatio:previous.aspectRatio,width:previous.width,height:previous.height,createdAt:project.createdAt});
          const width=Math.max(previous.width,previous.height),height=Math.min(previous.width,previous.height);
          const target=projectFormats[patch.aspectRatio as ProjectAspectRatio];
          project.canvasSize=width===height?{width:target.width,height:target.height}:patch.aspectRatio==='9:16'?{width:height,height:width}:{width,height};
          project.formatVersionId=uid();
          history.push({id:project.formatVersionId,aspectRatio:patch.aspectRatio as ProjectAspectRatio,...project.canvasSize,createdAt:at});
          project.formatVersions=history;
          project.aspectRatio = patch.aspectRatio as ProjectAspectRatio;
          project.exportPreset = projectFormats[project.aspectRatio].exportPreset;
        }
        return saveProject(project);
      }
      case "projects.archive": {
        const project = getProject(ownerProjectId(store, String(input.id)));
        if (project.archivedAt) return project;
        const ids = groupProjectIds(store, project.id);
        for (const id of ids) await ensureIdle(getProject(id));
        ensure(sameGroup(ids, groupProjectIds(store, project.id)), '分集列表已变化，请重新检查后再删除');
        for (const id of ids) ensureLocallyIdle(getProject(id));
        const at = timestamp();
        store.transaction(() => {for (const id of ids) {const raw = store.get<ProductionProject>('project', id)!; raw.archivedAt = raw.updatedAt = at; store.put('project', id, raw);}});
        emit();
        return getProject(project.id);
      }
      case "projects.restore": {
        const project = getProject(ownerProjectId(store, String(input.id)));
        const ids = groupProjectIds(store, project.id);
        ensure(ids.every(id => !busyProjects.has(id) && !hasScopedWork(id)), '项目正在清理，请稍后再操作');
        if (!project.archivedAt) return project;
        store.transaction(() => {for (const id of ids) {const raw = store.get<ProductionProject>('project', id)!; delete raw.archivedAt; raw.updatedAt = timestamp(); store.put('project', id, raw);}});
        emit();
        return getProject(project.id);
      }
      case 'projects.purge': {
        const project = getProject(ownerProjectId(store, String(input.id)));
        ensure(project.archivedAt, '只能永久删除回收站中的项目，请先移入回收站');
        ensure(input.confirmation === project.title, '请确认永久删除的项目名称；此操作无法恢复');
        const ids = groupProjectIds(store, project.id);
        for (const id of ids) await ensureIdle(getProject(id));
        const fresh = getProject(project.id);
        ensure(fresh.archivedAt === project.archivedAt && fresh.updatedAt === project.updatedAt, '项目状态已变化，请重新确认后再清理');
        ensure(sameGroup(ids, groupProjectIds(store, project.id)), '分集列表已变化，请重新检查后再清理');
        for (const id of ids) ensureLocallyIdle(getProject(id));
        ids.forEach(id => busyProjects.add(id));
        try { return await runtime.purge(fresh); }
        finally {ids.forEach(id => busyProjects.delete(id)); closeStoreWhenIdle();}
      }
      case "projects.snapshots": {
        const project = getProject(input.projectId);
        return (project.versionSnapshots || []).map((snapshot) => ({
          ...snapshot,
          diff: snapshotDiff(project, snapshot),
        }));
      }
      case "projects.snapshot.page": {
        const projectId=String(input.projectId||'');
        const stored=await runtime.store.getAsync<ProductionProject>('project',projectId);
        ensure(stored,'找不到项目');
        const owner=stored.parentProjectId?await runtime.store.getAsync<ProductionProject>('project',stored.parentProjectId):stored;
        ensure(owner,'找不到项目');
        const project=mergeEpisodeProject(stored,owner,runtime.normalizeProject,runtime.root).project;
        const offset=input.offset===undefined?0:Number(input.offset);
        const limit=input.limit===undefined?20:Number(input.limit);
        ensure(Number.isSafeInteger(offset)&&offset>=0,'恢复点起始位置无效');
        ensure(Number.isSafeInteger(limit)&&limit>=1&&limit<=50,'每页恢复点数量须为 1–50');
        const all=[...(project.versionSnapshots||[])].reverse();
        const items=all.slice(offset,offset+limit).map((snapshot)=>({
          id:snapshot.id,label:snapshot.label,reason:snapshot.reason,createdAt:snapshot.createdAt,
          skillHash:snapshot.skillHash,timelineSignature:snapshot.timelineSignature,summary:snapshot.summary,
          diff:snapshotDiff(project,snapshot),
        }));
        return {items,total:all.length,offset,hasMore:offset+items.length<all.length} satisfies ProductionVersionSnapshotPage;
      }
      case "projects.snapshot.create":
      case "projects.versionSnapshot": {
        const project = getProject(input.projectId);
        const expected = JSON.stringify(project);
        const label = String(input.label || "手动版本").trim().slice(0, 120) || "手动版本";
        const reason = String(input.reason || "用户保存恢复点").trim().slice(0, 500);
        const snapshot = await snapshotOf(project, label, reason);
        ensure(JSON.stringify(getProject(project.id)) === expected, '保存恢复点期间项目或共享资料已变化，请重新读取后保存；现有内容已保留');
        project.versionSnapshots = [...(project.versionSnapshots || []), snapshot].slice(-100);
        saveProject(project);
        return snapshot;
      }
      case "projects.snapshot.restore":
      case "projects.versionSnapshot.restore": {
        const project = getProject(input.projectId);
        const expected = JSON.stringify(project);
        const target = project.versionSnapshots?.find((snapshot) => snapshot.id === input.snapshotId);
        ensure(target, "找不到版本恢复点");
        const formatChanged=projectAspectRatio(target)!==projectAspectRatio(project)||target.formatVersionId!==project.formatVersionId||JSON.stringify(target.canvasSize)!==JSON.stringify(project.canvasSize);
        const validateRestore = () => {
          ensure(JSON.stringify(getProject(project.id)) === expected, '恢复期间当前集或项目共享资料已变化，请重新读取后恢复；现有内容已保留');
          if(formatChanged)ensureFormatIdle(project);
        };
        validateRestore();
        if (groupProjectIds(store, project.id).length > 1) ensure(JSON.stringify(target.assets) === JSON.stringify(project.assets) && JSON.stringify(target.assetLibrary) === JSON.stringify(project.assetLibrary) && JSON.stringify(target.projectFramework) === JSON.stringify(project.projectFramework) && target.skillHash === project.skillHash && projectAspectRatio(target) === projectAspectRatio(project) && target.formatVersionId===project.formatVersionId && JSON.stringify(target.canvasSize)===JSON.stringify(project.canvasSize), '此恢复点包含不同的项目共享资产、框架、风格或画幅版本，不能通过单集恢复覆盖其他集；请先在共享资料中核对版本');
        const backup = await snapshotOf(project, "恢复前自动备份", `恢复到版本「${target.label}」`,true);
        validateRestore();
        ensure(!target.openFilm || target.openFilmDocument, "旧版本未包含剪辑正文，不能完整恢复；请使用剪辑恢复点或完整项目备份");
        const exportTask = target.lastExportTaskId ? store.get<ProductionTask>("task", target.lastExportTaskId) : undefined;
        const commit = () => {
          project.projectFramework = clone(target.projectFramework);
          project.script = target.script;
          project.scriptRevisions = clone(target.scriptRevisions);
          project.assets = clone(target.assets);
          project.assetLibrary = clone(target.assetLibrary);
          project.shots = clone(target.shots);
          project.timeline = clone(target.timeline);
          for (const shot of project.shots) store.delete('assistant-draft-video-check', `${project.id}:${shot.id}`);
          project.musicPath = target.musicPath;
          project.musicVolume = target.musicVolume;
          project.aspectRatio = target.aspectRatio;
          project.canvasSize = clone(target.canvasSize);
          project.formatVersionId = target.formatVersionId;
          project.formatVersions = [...new Map([...(project.formatVersions||[]),...(target.formatVersions||[])].map(version=>[version.id,version])).values()];
          project.exportPreset = target.exportPreset;
          project.openFilm = clone(target.openFilm);
          project.openFilmBrief = clone(target.openFilmBrief);
          project.skillId = target.skillId;
          project.skillName = target.skillName;
          project.skillVersion = target.skillVersion;
          project.skillSnapshotPath = target.skillSnapshotPath;
          project.skillBindings = clone(target.skillBindings);
          project.skillHash = target.skillHash;
          restoreWorkflowCompatibility(project,target,exportTask);
          project.versionSnapshots = [...(project.versionSnapshots || []), backup].slice(-100);
          return saveProject(project);
        };
        return restoreOpenFilmDocument(runtime, project, target.openFilmDocument, backup.openFilmDocument, {validate: validateRestore, commit});
      }
      case "scripts.save": {
        if(getProject(input.projectId).frame)return runtime.frameScript('frame.script.save',input);
        return runtime.saveScript(input);
      }
      case "scripts.import": {
        if(getProject(input.projectId).frame)return runtime.frameScript('frame.script.import',input);
        return runtime.initialization.importScript(input);
      }
      case "scripts.generate": {
        ensure(!getProject(input.projectId).frame,'FRAME 只保存当前剧本正文，请填写或导入剧本');
        return runtime.initialization.generateScript(input);
      }
    default:
      return UNHANDLED;
  }
}
