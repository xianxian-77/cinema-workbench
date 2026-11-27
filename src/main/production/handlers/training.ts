import {bindProjectSkills} from '../skill-composition';
import {assertSkillApprovedContent,captureSkillContent} from '../../core/skill-approval';
import {skillMetrics} from '../skill-metrics';
import {skillImpact,checkAssetCompatibility} from '../skill-impact';
import path from "node:path";
import {promises as fs} from 'node:fs';
import { confined, copyTree, ensure } from "../../core/files";
import type { NewJob, SkillRecord, TrainingJob } from "../../../shared/types";
import { UNHANDLED } from "../contracts";
import type { ProductionOptions,ProductionRuntime } from "../contracts";
import { importSkillEvidence, mergeProjectEvidence, snapshotHash } from "../evidence";
import { workbenchProblem } from "../errors";
import {ownerProjectId, sharedProjectRoot} from '../episodes';
import {skillBindingReader, validateSkillBindingSources} from '../skill-binding-validation';
import type {Store} from '../../core/store';

export type SupplementTrainingPort = Pick<ProductionRuntime, 'getProject' | 'saveProject' | 'timestamp' | 'withSubmissionLock'> & {
  store: Pick<Store, 'get'>;
  options: {core: {call(action: 'jobs.get', input: {id: string}): Promise<unknown>}};
};
export type TrainingActionPort=Pick<ProductionRuntime,'root'|'uid'|'timestamp'|'getProject'|'saveProject'|'resetStages'|'withSubmissionLock'|'assetOf'|'resolveAsset'|'projectRoot'> & {
  store:Pick<Store,'get'|'list'|'query'|'put'>;
  options:Pick<ProductionOptions,'resourcesDir'> & {core:Pick<ProductionOptions['core'],'call'|'captureSkillIdentity'|'assertSkillIdentity'|'runFrame'|'runConversation'>};
};

export async function linkSupplementTraining(runtime: SupplementTrainingPort, projectId: string | undefined, skillId: string, job: TrainingJob): Promise<void> {
  if (!projectId || !job?.id || job.skillId !== skillId || job.request?.supplement !== true || job.request.baseSkillId !== skillId) return;
  const ownerId = ownerProjectId(runtime.store, projectId);
  await runtime.withSubmissionLock(`training:${ownerId}`, async () => {
    let project = runtime.getProject(ownerId);
    if (project.archivedAt || project.trainingJobId === job.id) return;
    const previousJobId = project.trainingJobId;
    const previousSkillId = project.skillId;
    if (project.skillId !== skillId) {
      if (!previousJobId) return;
      const previous = await runtime.options.core.call('jobs.get', {id: previousJobId}).catch(() => undefined) as TrainingJob | undefined;
      if (previous?.skillId !== skillId) return;
      project = runtime.getProject(ownerId);
      if (project.archivedAt || project.trainingJobId !== previousJobId || project.skillId !== previousSkillId) return;
    }
    project.trainingJobId = job.id;
    project.samplingBatches ||= [];
    for (const [index, source] of job.request.sources.entries()) {
      const reference = project.references.find(item => item.kind === source.kind && item.value === source.value && item.startSeconds === source.startSeconds && item.endSeconds === source.endSeconds);
      if (!reference) continue;
      const sourceId = `S${String(index + 1).padStart(3, '0')}`;
      const id = `${job.id}:${sourceId}`;
      if (!project.samplingBatches.some(batch => batch.id === id)) project.samplingBatches.push({id, referenceId: reference.id, jobId: job.id, sourceId, status: 'pending', detail: '等待补充研究任务读取来源；尚未取得画面', frameIds: [], createdAt: runtime.timestamp()});
    }
    runtime.saveProject(project);
  });
}

export async function handleTrainingAction(
  action: string,
  input: Record<string, unknown>,
  runtime: TrainingActionPort,
): Promise<unknown | typeof UNHANDLED> {
  const {
    getProject,
    saveProject,
    options,
    uid,
    resetStages,
  } = runtime;

  switch (action) {
      case "skills.bindMany": return bindProjectSkills({store:runtime.store,root:runtime.root,uid,timestamp:runtime.timestamp,
        getProject,saveProject,withSubmissionLock:runtime.withSubmissionLock,resetStages,options:{resourcesDir:options.resourcesDir},
        ...skillBindingReader(options.core)}, input);
      case "skills.metrics": return skillMetrics(runtime,String(input.projectId));
      case "skills.impact": return skillImpact(runtime,String(input.projectId));
      case "skills.checkAssetCompatibility": return checkAssetCompatibility(runtime,input);
      case "training.start": {
        return runtime.withSubmissionLock(`training:${ownerProjectId(runtime.store, String(input.projectId))}`, async () => {
        const project = getProject(input.projectId);
        const references = project.references.filter((item) => item.confirmed);
        if (!references.length) workbenchProblem(
          "TRAINING_REFERENCES_REQUIRED",
          "请先确认至少一项对标影片资料",
          {projectId: project.id},
        );
        const request: NewJob = {
          title: `${project.title} · 项目风格`,
          slug: `film-${project.id.slice(0, 8)}`,
          template: "film",
          goal: `根据真实对标片段学习项目风格：${project.styleGoal}。剧本目标：${project.script.slice(0, 20000)}。保留可追溯证据，仅对实际看过的范围作结论。`,
          sources: references.map((item) => ({
            kind: item.kind,
            value: item.value,
            name: item.name,
            startSeconds: item.startSeconds,
            endSeconds: item.endSeconds,
          })),
          tests: [],
          maxRounds: 3,
          videoOptions: {
            startSeconds: 0,
            intervalSeconds: 5,
            maxFrames: 60,
            continuous: false,
          },
        };
        if (project.trainingJobId) {
          const previous = await options.core.call("jobs.get", { id: project.trainingJobId }) as TrainingJob;
          const comparable = (value: NewJob) => JSON.stringify([value.title, value.slug, value.template, value.goal, value.sources, value.tests, value.maxRounds, value.videoOptions]);
          if (previous.request && comparable(previous.request) === comparable(request)) {
            ensure((previous.retry?.attempts || 0) < 5, "原研究任务已达到本轮模型故障恢复上限，请检查模型服务后在任务卡中手动继续");
            if (["failed", "stopped"].includes(previous.status)) await options.core.call("jobs.resume", { id: previous.id });
            return saveProject(project);
          }
          ensure(!["queued", "running"].includes(previous.status), "原研究任务仍在执行，请先停止后再更换研究资料");
        }
        const job = await options.core.call("jobs.create", request as unknown as Record<string, unknown>) as TrainingJob;
        project.trainingJobId = job.id;
        project.samplingBatches ||= [];
        references.forEach((reference, index) => {
          const sourceId = `S${String(index + 1).padStart(3, "0")}`;
          project.samplingBatches!.push({ id: `${job.id}:${sourceId}`, referenceId: reference.id, jobId: job.id, sourceId, status: "pending", detail: "等待研究任务读取来源；尚未取得画面", frameIds: [], createdAt: runtime.timestamp() });
        });
        return saveProject(project);
        });
      }
      case "skills.bind": {
        const project = getProject(input.projectId);
        const previousSnapshot = project.skillSnapshotPath;
        const previousHash = project.skillHash;
        const reader=skillBindingReader(options.core);
        const skill=structuredClone(await reader.getSkill(String(input.skillId)));
        if (skill.quality.human !== "approved") workbenchProblem(
          "SKILL_HUMAN_REVIEW_REQUIRED",
          "请先在风格资产中完成人工复核",
          {projectId: project.id, skillId: skill.id, skillVersion: skill.version},
        );
        const identity=reader.captureSkillIdentity(skill);
        const approved=await assertSkillApprovedContent(skill);
        if (input.expectedVersion !== undefined && input.expectedVersion !== skill.version) workbenchProblem(
          "SKILL_VERSION_CHANGED",
          "Skill 版本已变化，请重新查看当前版本后应用",
          {projectId: project.id, skillId: skill.id, expectedVersion: input.expectedVersion, currentVersion: skill.version},
        );
        const sourceHash = await snapshotHash(skill.root);
        if (input.expectedHash !== undefined && input.expectedHash !== sourceHash) workbenchProblem(
          "SKILL_CONTENT_CHANGED",
          "Skill 内容已变化，请重新查看并复核后应用",
          {projectId: project.id, skillId: skill.id, currentVersion: skill.version},
        );
        if (project.skillId === skill.id && project.skillVersion === skill.version && project.skillHash === sourceHash && project.skillSnapshotPath) {
          const frozenHash = await confined(sharedProjectRoot(runtime, project), project.skillSnapshotPath).then(snapshotHash).catch(() => undefined);
          if (frozenHash === sourceHash) {
            ensure((await captureSkillContent({root:path.join(sharedProjectRoot(runtime,project),project.skillSnapshotPath),version:skill.version})).hash===approved.hash,'已冻结 Skill 与已复核内容不一致，请重新复核');
            const fresh = getProject(project.id);
            ensure(fresh.skillId === project.skillId && fresh.skillVersion === project.skillVersion && fresh.skillSnapshotPath === previousSnapshot && fresh.skillHash === previousHash, "核验期间项目风格已切换，请重新核对并加载");
            reader.assertSkillIdentity([identity]);
            if (fresh.skillName !== skill.title) {fresh.skillName = skill.title; return saveProject(fresh);}
            return fresh;
          }
        }
        const relative = path.posix.join("skills", `${skill.id}-${uid()}`);
        const destination=path.join(sharedProjectRoot(runtime,project),relative);
        let saved=false;
        try{
        await copyTree(
          skill.root,
          destination,
        );
        ensure((await captureSkillContent({root:path.join(sharedProjectRoot(runtime,project),relative),version:skill.version})).hash===approved.hash,'复制后的 Skill 与人工复核内容不一致，未应用到项目');
        project.skillId = skill.id;
        project.skillName = skill.title;
        project.skillVersion = skill.version;
        project.skillSnapshotPath = relative;
        project.skillHash = await snapshotHash(path.join(sharedProjectRoot(runtime, project), relative));
        const currentSkill = (await options.core.call('skills.get', {id: skill.id}) as {skill: SkillRecord}).skill;
        ensure(currentSkill.root === skill.root && currentSkill.version === skill.version && currentSkill.quality.human === 'approved' && project.skillHash === sourceHash && await snapshotHash(currentSkill.root) === sourceHash, "复制期间 Skill 已变化，未应用到项目；请重新复核当前版本");
        ensure(currentSkill.review?.version===approved.version&&currentSkill.review.contentHash===approved.hash&&(await captureSkillContent(currentSkill)).hash===approved.hash,'复制期间 Skill 复核内容已变化，未应用到项目');
        await importSkillEvidence(runtime, project, { ...skill, root: path.join(sharedProjectRoot(runtime, project), relative) }, project.skillHash);
        await validateSkillBindingSources([skill],[approved]);
        const fresh = getProject(project.id);
        ensure(fresh.skillSnapshotPath === previousSnapshot && fresh.skillHash === previousHash, "复制期间项目风格已切换，请重新核对并加载");
        mergeProjectEvidence(fresh, project);
        fresh.skillId = project.skillId;
        fresh.skillName = project.skillName;
        fresh.skillVersion = project.skillVersion;
        fresh.skillSnapshotPath = project.skillSnapshotPath;
        fresh.skillHash = project.skillHash;
        fresh.skillBindings = undefined;
        fresh.shots.forEach((shot) => {
          if (shot.videoPath) shot.stale = true;
        });
        resetStages(fresh, "video");
        reader.assertSkillIdentity([identity]);
        const result=saveProject(fresh);saved=true;return result;
        }finally{if(!saved)await fs.rm(destination,{recursive:true,force:true});}
      }
    default:
      return UNHANDLED;
  }
}
