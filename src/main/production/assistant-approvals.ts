import {createHash, randomUUID} from 'node:crypto';
import {promises as fs} from 'node:fs';
import {ensure} from '../core/files';
import type {ProductionSettings, WechatReply} from '../../shared/production-types';
import type {AssistantTools, HistoryEntry, PendingApproval, Session, ToolCall} from './assistant-types';
import type {AssistantToolResult} from './assistant-tools';
import {assetCandidate, draftExportReady, draftMode, type DraftExportReadPort} from './automation';
import {projectContents} from './assistant-results';
import {compact} from './assistant-prompt';
import {readableSkillReview} from './assistant-skill-review';
import {pendingRequestGuardIssue, resolveCurrentControlRequest} from './assistant-pending-requests';
import {failureMessage, signature} from './assistant-protocol';
import {frameSegmentSignature, frameSegmentSubmissionReady, frameVideoTaskMatches, getFrameProgram} from './frame/state';
import {frameStages} from '../../shared/frame-types';
import type {FramePrevisTask} from '../../shared/frame-previs';
import {framePrevisBindingCurrent} from './frame/previs-state';
import {promptHash} from './prompt-compilation';

const previsApprovalSignature = (task: FramePrevisTask) => promptHash(JSON.stringify({id: task.id, revision: task.revision,
  sourceSignature: task.sourceSignature, prompt: task.prompt, videoPath: task.videoPath, videoHash: task.videoHash}));

export type AssistantApprovalPort = DraftExportReadPort & {
  settings: {video: Pick<ProductionSettings['video'], 'model'>};
  options: {core: {call(action: 'skills.get', input: {id: unknown}): Promise<unknown>}};
};

interface ApprovalDependencies {
  runtime: AssistantApprovalPort;
  tools: AssistantTools;
  get: (senderId: string) => Session | undefined;
  current: (senderId: string, epoch: number) => Session | undefined;
  save: (session: Session, touch?: boolean) => Session;
  history: (session: Session, role: HistoryEntry['role'], text: string) => void;
  reply: (session: Session, message: string, extra?: Partial<WechatReply>) => WechatReply;
  flush: (senderId: string) => Promise<void>;
  invoke: (session: Session, call: ToolCall, approved?: boolean, audit?: boolean) => Promise<AssistantToolResult>;
  /** Legacy injection point kept for older assistant fixtures; approval cards no longer use it. */
  rememberPresentation?: (session: Session, call: ToolCall, result: AssistantToolResult) => Promise<void>;
}

/**
 * 各类待确认对象的**短标题**。
 *
 * 确认卡第一行必须是手机上一眼能扫懂的东西：
 * 「这是什么」+「哪一版」+「怎么指认它」。
 * 工具目录里的 description 是给模型看的长句，放在卡片第一行只会挤掉真正的标识。
 */
const approvalLabels: Record<string, string> = {
  "assets.adopt": "采用资产版本",
  "assets.adoptAll": "采用全部资产版本",
  "assets.upload": "用新图片替换资产",
  "videos.adopt": "采用镜头视频",
  "frame.video.generate": "生成一个视频片段",
  "automation.accept": "整份草稿验收",
  "skills.review": "Skill 人工复核",
  "skills.bind": "把 Skill 应用到项目",
  "library.publish": "发布到素材库",
  "library.initialize": "初始化素材库",
  "references.confirm": "参考影片确认",
  "evidence.review": "参考帧确认",
  "analysis.review": "分析卡确认",
  "projects.archive": "归档项目",
  "projects.restore": "恢复项目",
  "projects.update": "修改项目设置",
  "jobs.update": "更新研究任务",
};

/** 过期检测的节流间隔：后台每 10 秒轮询一次，版本重算不必每次都做。 */
const staleCheckInterval = 60_000;

/** 确认码：由随机审批标识派生，只用于人可读地指认一张卡，不参与任何校验。 */
export function approvalConfirmCode(approvalId: string): string {
  return createHash("sha256").update(`confirm-code:${approvalId}`).digest("hex").slice(0, 8).toUpperCase();
}

/** 确认卡的短标题；阶段类确认带上具体阶段名。 */
export function approvalTitle(call: ToolCall): string {
  return approvalLabels[call.action] || call.action;
}

/**
 * 待确认对象的**人可读版本号**。
 *
 * `approvalVersion` 是一串哈希，手机上完全看不出「哪一版」。
 * 这里从版本串里提取出真正像版本号的部分：
 * - 语义化版本（v1.2.3 / 1.2.3）原样保留；
 * - 哈希类版本取前 8 位短码，并明确标成「内容标识」而不是「版本号」，
 *   免得用户以为它就是版本递增号。
 */
export function approvalVersionLabel(version: string): {label: string; kind: "版本号" | "内容标识"} {
  const text = String(version || "");
  const semantic = text.match(/v?\d+\.\d+(?:\.\d+)?/);
  if (semantic) return {label: `v${semantic[0].replace(/^v/, "")}`, kind: "版本号"};
  const short = text.replace(/[^0-9a-f]/gi, "").slice(0, 8).toUpperCase();
  return {label: short || "暂不可读", kind: "内容标识"};
}
/**
 * 组装手机端确认卡的正文。
 *
 * 手机上只有这一段文字可用，所以它必须自成一体地回答三件事：
 *   1. 这是什么确认（短标题）；
 *   2. 我确认的是哪一版（人可读的版本号 / 内容标识）；
 *   3. 我怎么指认它（确认码）。
 *
 * 机器标识（approvalId、fingerprint）**不写进微信消息**：
 * 它们是校验用的，不是给人看的，写出来只会让用户误以为自己需要复制这些串，
 * 而且消息长度有限，正文被无意义的标识挤掉反而更糟。
 * 校验用的凭据由宿主在提示里逐字交给模型，不经过用户的眼睛。
 */
function approvalCardText(
  pending: PendingApproval,
  call: ToolCall,
  headline: string,
  detail: string,
  closing: string,
): string {
  const title = approvalTitle(call);
  const version = approvalVersionLabel(pending.version);
  const lines = [
    `【待确认】${title}`,
    `确认码：${pending.confirmCode || "（不可用）"}`,
    `${version.kind}：${version.label}`,
  ];  // 模型给的说明只作为副标题，不覆盖标题行。
  const sub = headline.trim();
  if (sub && !sub.startsWith(`【待确认】`)) lines.push(sub);
  if (detail.trim()) lines.push(detail.trim());
  lines.push(closing);
  lines.push(`（确认码 ${pending.confirmCode || ""} 只用于让你指认这一张卡；回复「确认」即可。）`);
  return lines.join("\n");
}

export function createAssistantApprovals(dependencies: ApprovalDependencies) {
  const {runtime, tools, get, current, save, history, reply, flush, invoke} = dependencies;
  const projectFor = (id?: string) => {try {return id ? runtime.getProject(id) : undefined;} catch {return undefined;}};
  const pinsVideoVersion=(action:string)=>action==='frame.video.generate'||action==='frame.video.adopt';
  async function approvalPrompt(session: Session, call: ToolCall, message: string, refresh = false): Promise<PendingApproval> {
    const targetId = typeof call.input.projectId === "string" ? call.input.projectId : call.action.startsWith("projects.") && typeof call.input.id === "string" ? call.input.id : pinsVideoVersion(call.action) ? session.projectId : undefined;
    const project = targetId ? runtime.getProject(targetId) : undefined;
    const videoProgram=project?.frame&&pinsVideoVersion(call.action)?getFrameProgram(project):undefined;
    if(pinsVideoVersion(call.action)){
      ensure(project&&videoProgram,'请先打开需要处理的制作方案');
      if(!refresh)ensure((call.input.programId===undefined||call.input.programId===videoProgram.id)&&(call.input.expectedRevision===undefined||call.input.expectedRevision===videoProgram.revision),'当前制作方案已变化，请重新核对本段');
      call={...call,input:{...call.input,projectId:project.id,programId:videoProgram.id,expectedRevision:videoProgram.revision}};
    }
    const approvalId = randomUUID();
    const pending: PendingApproval = { ...call, approvalId, fingerprint: signature(call), humanTurn: session.humanTurn || 0, requestRevision: session.requestState?.revision, version: await tools.approvalVersion(call.action, call.input), message, projectId: session.projectId };
    // 确认码：用户在手机上唯一能指认「就是这张卡」的短标识。
    pending.confirmCode = approvalConfirmCode(approvalId);
    let detail = "";
    const proposedPolicy = call.action === "projects.create" ? call.input.automationPolicy : (call.input.patch as Record<string, unknown> | undefined)?.automationPolicy;
    if (proposedPolicy) detail = `项目：${project?.title || String(call.input.title)}\n制作策略：${JSON.stringify(proposedPolicy)}\n开启后会自动生成资产、镜头视频并组接草稿，失败会有限重试；结果不明先查询原任务。最终采用和发布仍由你验收。`;
    if (project) {
      pending.requestedAssetNames = session.execution?.targetScope?.assetIds?.flatMap(id => project.assets.find(asset => asset.id === id)?.name || []);
      detail ||= `项目：${project.title}`;
      if (call.action === "projects.archive") detail += "\n将移入回收站，目录和制作产物会保留，可在项目列表恢复。有活动任务时不会移除。";
      if (call.action === "automation.accept") {
        detail = `${projectContents(runtime, project)}\n本次将集中采用当前草稿资产、镜头视频和时间线，完成阶段验收。`;
        pending.exportTaskId = project.draftExportTaskId;
        const task = project.draftExportTaskId ? runtime.getTask(project.draftExportTaskId) : undefined;
        if (task?.filePath) pending.files = [(await runtime.resolveAsset(project.id, task.filePath)).filename];
      }
      if (call.action === 'frame.script.breakdown.select') {
        const candidate = project.frame?.breakdownCandidates?.find(item => item.id === call.input.candidateId);
        ensure(candidate,'需要采用的镜头候选已不存在');
        detail = `项目：${project.title}\n采用拆解：${candidate.title}\n${JSON.stringify(candidate.output)}\n采用后直接按当前分场制作。`;
      }
      if(call.action==='frame.previs.adopt'){
        const task=runtime.store.get<import('../../shared/frame-previs').FramePrevisTask>('frame-previs-task',String(call.input.id));
        ensure(task&&task.projectId===project.id&&['review','completed'].includes(task.status)&&task.videoPath&&task.prompt,'需要采用的白模尚未完成或归属不符');
        detail=`项目：${project.title}\n白模版本 ${task.revision}\n${task.prompt}\n${(task.warnings||[]).join('；')}\n同时采用本版白模与匹配提示词；不提交正式视频。`;
        pending.files=[(await runtime.resolveAsset(project.id,task.videoPath)).filename];
        pending.frameSignature=previsApprovalSignature(task);
      }
      if(call.action==='frame.video.generate'){
        const program=videoProgram,segment=program?.segments.find(item=>item.id===call.input.segmentId);
        ensure(program&&segment,'需要生成的视频片段已不存在');
        ensure(frameSegmentSubmissionReady(project,segment,runtime.settings.video.model),'请核对本段提示词、参考素材和模型支持的片段时长');
        pending.frameSignature=frameSegmentSignature(project,program,segment);
        detail=`项目：${project.title}\n方案版本 ${program.revision} · 片段 ${segment.order+1} · ${segment.title} · ${segment.duration} 秒\n当前已保存提示词：\n${segment.prompt}\n固定图片版本：${JSON.stringify(segment.referenceBindings||[])}\n本次只生成这一个片段，可能产生外部费用；按本版提示词和素材直接提交。`;
        pending.files=await Promise.all((segment.referenceBindings||[]).map(async binding=>(await runtime.resolveAsset(project.id,binding.imagePath)).filename));
        pending.images=pending.files;
      }
      if (call.action === 'frame.video.adopt') {
        const program=videoProgram,segment=program?.segments.find(item=>item.id===call.input.segmentId);
        ensure(program&&segment,'需要处理的视频片段已不存在');
        detail = `项目：${project.title}\n方案版本 ${program.revision} · 片段 ${segment.order + 1} · ${segment.title} · ${segment.duration} 秒`;
        {
          const task = runtime.getTask(call.input.taskId);
          ensure(task.projectId === project.id && task.kind==='video' && task.targetType==='segment' && task.targetId === segment.id && task.status === 'completed' && task.filePath,'需要采用的片段视频尚未完成或归属不符');
          const historical=!frameVideoTaskMatches(project,program,segment,task);
          ensure(!historical||call.input.acceptHistorical===true,'此视频来自历史输入；需明确选择采用历史结果');
          pending.files = [(await runtime.resolveAsset(project.id,task.filePath)).filename];
          detail += `\n${historical?'作为历史结果采用本次展示的视频。':'只采用本次展示的视频版本。'}`;
        }
      }
      if (call.action === "references.confirm") {
        const reference = project.references.find((item) => item.id === call.input.referenceId);
        ensure(reference, "所选参考影片已不存在");
        detail += `\n影片资料：${reference.name}\n来源：${reference.kind === "file" ? "已导入本地素材" : reference.value}\n片段：${reference.startSeconds} 秒至 ${reference.endSeconds ?? "素材结尾"}。`;
      }
      if (call.action === "evidence.review" || call.action === "analysis.review") {
        const card = project.analysisCards?.find((item) => item.id === call.input.cardId);
        const frame = project.referenceFrames?.find((item) => item.id === (card?.frameId || call.input.frameId));
        ensure(frame, "当前参考帧已不存在");
        if (frame.imagePath) pending.files = [(await runtime.resolveAsset(project.id, frame.imagePath)).filename];
        detail += `\n参考帧：${frame.id} · ${frame.timecode}\n${card ? compact(card, 5000) : compact(frame, 3000)}`;
      }
      if (call.action === "assets.adoptAll") {
        // 采用全部资产时，用户必须能从卡面看出「具体采用哪几版」。
        // 只给一个整体内容标识是不够的：用户无法判断是不是自己刚看过的那几版。
        const adopted = project.assets.map((asset) => {
          // 采用全部时实际落地的是每个资产的**最新**版本（见 tools.assets.adoptAll），
          // 所以卡面必须写最新版本的序号，否则用户会以为确认的是当前已采用的那一版。
          const revision = asset.revisions.at(-1);
          return `${asset.name} · 第 ${revision?.number ?? "—"} 版`;
        });
        detail += adopted.length
          ? `\n共 ${project.assets.length} 项资产，本次将采用：${adopted.join("、")}。`
          : `\n当前没有可采用的资产版本。`;
      }
      if (call.action === "assets.adopt") {
        const asset = project.assets.find((item) => item.id === call.input.assetId);
        const revision = asset?.revisions.find((item) => item.id === call.input.revisionId);
        ensure(asset && revision, "需要确认的资产版本已不存在");
        const file = await runtime.resolveAsset(project.id, revision.imagePath);
        pending.files = [file.filename];
        pending.assetId = asset.id;
        pending.revisionId = revision.id;
        detail += `\n资产：${asset.name} · 第 ${revision.number} 版`;
      } else if (call.action === "assets.upload") {
        const asset = project.assets.find((item) => item.id === call.input.assetId);
        ensure(asset, "要替换的资产已不存在");
        pending.assetId = asset.id;
        pending.files = [String(call.input.path)];
        detail += `\n将使用本轮图片替换资产：${asset.name}。其他项目资产不会改变。`;
      } else if (call.action === "videos.adopt") {
        const task = runtime.getTask(call.input.taskId);
        if (task.filePath) pending.files = [(await runtime.resolveAsset(project.id, task.filePath)).filename];
        detail += `\n视频任务：${task.id}，状态：${task.status}`;
      }
    }
    if (call.action === "skills.review" || call.action === "library.publish" || call.action === "skills.bind") {
      const skillId = String(call.input.id || call.input.skillId || "");
      // 读取 Skill 快照失败不能让整个审批流程崩掉：确认页只是补充信息，
      // 真正的版本与 hash 校验仍然由 skills.bind 后端执行。
      let inspection: {value: unknown; images?: string[]} | undefined;
      try {inspection = await tools.execute("skills.inspect", { id: skillId }, { senderId: session.senderId });} catch {inspection = undefined;}
      if (inspection) {
        pending.files = inspection.images?.slice(0, 4);
        detail += `\n${readableSkillReview(inspection.value, pending.files?.length || 0)}`;
      }
      const inspected = inspection?.value as {version?: string; contentHash?: string; quality?: {human?: string}; reviewInvalidated?: {reason?: string}} | undefined;
      if (inspected?.version && inspected.contentHash) pending.skillSnapshot = {version: inspected.version, hash: inspected.contentHash};
      if (call.action === 'skills.review' && call.input.approved === true && session.projectId && inspected?.version && inspected.contentHash) {
        pending.binding = {projectId: session.projectId, skillId: String(call.input.id), expectedVersion: inspected.version, expectedHash: inspected.contentHash};
        detail += `\n应用目标：${runtime.getProject(session.projectId).title}。确认后保存该版本的独立快照；已有镜头视频可能需要重新检查。`;
      }
      if (call.action === 'skills.bind') {
        // 「应用」的目标项目以调用参数为准，缺省时退回当前对话项目。
        const targetProjectId = String(call.input.projectId || session.projectId || "");
        const target = targetProjectId ? projectFor(targetProjectId) : undefined;
        // 用户确认时看到的版本必须就是要写入的版本：
        // 这里把展示用的版本号与内容 hash 固定下来，确认后按这一份写入。
        if (targetProjectId && inspected?.version && inspected.contentHash) {
          pending.binding = {projectId: targetProjectId, skillId, expectedVersion: inspected.version, expectedHash: inspected.contentHash};
        }
        const reviewed = inspected?.quality?.human === 'approved';
        if (target) detail += `\n应用目标：${target.title}。`;
        detail += `\n本次应用的是上面这个版本（v${(inspected?.version || "").replace(/^v/, "")}）。`;
        if (reviewed) {
          detail += `该版本已通过人工复核且此后没有变化，这次确认即可写入项目；写入会用这一版替换项目现有风格快照，属于不可逆的替换操作，已有镜头视频可能需要重新检查。`;
        } else {
          // 未复核的 Skill 不能靠一次确认就进项目。
          // 这次确认只完成人工复核，应用需要用户再确认一次。
          pending.reviewOnly = true;
          const invalidated = inspected?.reviewInvalidated?.reason;
          detail += `该版本尚未通过人工复核${invalidated ? `（${invalidated}）` : ""}：这次确认只完成人工复核，查看内容后若要应用还需要再确认一次。`;
        }
        detail += `\n请确认是否把上面这个版本应用到项目。`;
      }
    }
    const label = tools.catalogue.find((item) => item.name === call.action)?.description || call.action;
    // 应用类确认页的结尾语必须与真实流程一致：
    // 对 skills.bind 来说，这一次确认本身就是「应用」，
    // 不需要再让用户回答「是否应用」。
    const closing = call.action === 'skills.bind'
      ? '请查看上面的版本与内容后，直接说明是否确认应用；需要调整也可以直接告诉我。'
      : '请查看当前产物后直接说明是否同意，以及是否应用或继续；需要调整也可以直接告诉我。';
    pending.message = approvalCardText(pending, call, message || label, detail, closing);
    return pending;
  }

  async function reconcileApproval(session: Session, notify: boolean): Promise<boolean> {
    const pending = session.pending;
    if (!pending || !session.projectId) return false;
    const project = projectFor(session.projectId);
    if (!project) {
      session.status = "blocked";
      delete session.pending;
      const message = "当前会话关联的项目已不存在，未执行新的操作。请在工作台选择现有项目，或从微信明确指定项目后再继续。";
      if (notify) {
        reply(session, message);
        void flush(session.senderId);
      } else save(session);
      return false;
    }
    if (project.archivedAt || pending.input.projectId && pending.input.projectId !== project.id) return false;
    let completed = false;
    let label = '';
    let stage: number | undefined;
    if (pending.action === 'automation.accept') {
      completed = Boolean(project.draftExportTaskId && project.lastExportTaskId === project.draftExportTaskId
        && (!pending.exportTaskId || pending.exportTaskId === project.lastExportTaskId)
        && project.assets.every((asset) => asset.adoptedRevisionId && asset.adoptedRevisionId === assetCandidate(asset, project)?.id)
        && project.shots.every((shot) => shot.adoptedTaskId && shot.adoptedTaskId === shot.draftTaskId && !shot.stale)
        && await draftExportReady(runtime, project));
      label = '整份草稿验收';
      stage = 4;
    } else if(project.frame&&pending.action==='frame.video.generate'){
      completed=false;
      label='视频片段';stage=frameStages.indexOf('video');
    } else if (pending.action === 'frame.previs.adopt') {
      const task = runtime.store.get<FramePrevisTask>('frame-previs-task', String(pending.input.id));
      const program = getFrameProgram(project);
      const segment = program?.segments.find(item => item.id === task?.segmentId);
      const binding = segment?.previs;
      completed = Boolean(task && task.projectId === project.id && task.status === 'completed'
        && pending.frameSignature === previsApprovalSignature(task)
        && program && segment?.route === 'previs'
        && binding?.taskId === task.id && binding.revision === task.revision && binding.videoHash === task.videoHash
        && binding.videoPath === task.videoPath && segment.prompt === task.prompt
        && framePrevisBindingCurrent(project, program, segment));
      if (completed && binding) {
        try {
          const file = await runtime.resolveAsset(project.id, binding.videoPath);
          const actualHash=promptHash(await fs.readFile(file.filename));
          const fresh=projectFor(project.id),freshProgram=fresh&&getFrameProgram(fresh);
          const current=freshProgram?.segments.find(item=>item.id===segment?.id);
          completed = actualHash===binding.videoHash&&!!fresh&&!fresh.archivedAt&&!!freshProgram&&!!current
            && current.previs?.taskId===binding.taskId&&current.previs.videoHash===binding.videoHash
            &&current.previs.videoPath===binding.videoPath&&current.prompt===task?.prompt&&framePrevisBindingCurrent(fresh,freshProgram,current);
        } catch { completed = false; }
      }
      label = `白模版本 ${task?.revision || ''} 与匹配提示词`;
      stage = frameStages.indexOf('prompts');
    } else if (pending.action === 'assets.adopt') {
      const asset = project.assets.find(item => item.id === pending.input.assetId);
      completed = Boolean(asset && asset.adoptedRevisionId === pending.input.revisionId);
      label = `资产“${asset?.name || ''}”的当前版本`;
      stage = 1;
    } else if (pending.action === 'videos.adopt') {
      const shot = project.shots.find(item => item.id === pending.input.shotId);
      completed = Boolean(shot && shot.adoptedTaskId === pending.input.taskId && !shot.stale);
      label = `镜头 ${shot?.order || ''} 的视频版本`;
      stage = 3;
    } else if (pending.action === 'skills.review' && pending.input.approved === true) {
      try {
        const result = await runtime.options.core.call('skills.get', {id: pending.input.id}) as {skill: {quality: {human: string}}};
        completed = result.skill.quality.human === 'approved';
        if (completed) {
          const inspected = (await tools.execute('skills.inspect', {id: pending.input.id}, {senderId: session.senderId})).value as {version?: string; contentHash?: string};
          completed = Boolean(pending.skillSnapshot && inspected.version === pending.skillSnapshot.version && inspected.contentHash === pending.skillSnapshot.hash);
        }
        label = 'Skill 人工复核';
      } catch { return false; }
    } else if (pending.action === 'skills.bind') {
      // 工作台已经把这个 Skill 的这一版应用好了，手机上的待确认就该作废，
      // 但只有版本与内容 hash 都对得上才算完成。
      const binding = pending.binding;
      if (!binding) return false;
      const bound = projectFor(binding.projectId);
      completed = Boolean(bound && bound.skillId === binding.skillId && bound.skillVersion === binding.expectedVersion && bound.skillHash === binding.expectedHash);
      label = 'Skill 应用';
    }
    const fresh = current(session.senderId, session.epoch);
    if (!completed) {
      // 工作台那边还没确认完成，但待确认对象可能已经过期（产物变了）。
      // 这一支必须主动处理：否则用户手里那张卡名不副实，
      // 他回一句「确认」只会收到「版本不匹配」，既不知道发生了什么，
      // 也不知道那张卡已经作废。
      // 放在「已完成」判断之后：工作台那边真的确认完了的，优先按已完成同步。
      return expireStaleApproval(session, notify);
    }
    if (!fresh || fresh.pending?.version !== pending.version || signature(fresh.pending) !== signature(pending)) return false;
    delete fresh.pending;
    const terminal = pending.action === 'automation.accept';
    const message = `项目：${project.title}\n${label}已在工作台完成确认，微信审核状态已同步。\n${terminal ? '项目已完成。你可以让我把成片取出来看看，或者直接说要改什么。' : `${fresh.status === 'paused' ? '自动制作仍保持暂停。' : ''}下一步：直接说要继续，我就接着完成原目标；也可以直接说需要改什么。`}`;
    history(fresh, 'system', `后端已确认 ${pending.action} 的当前对象，清除重复审核；不重复执行确认。`);
    if (notify) {
      fresh.handoff = {message, stage};
      fresh.status = terminal ? 'complete' : fresh.status === 'paused' ? 'paused' : 'idle';
      fresh.notifyReplies = true;
      reply(fresh, message, {deliveryId: `handoff-${createHash('sha256').update(`${fresh.id}:${pending.version}:${signature(pending)}`).digest('hex')}`});
      void flush(fresh.senderId);
    } else {
      if (terminal) { fresh.status = 'complete'; fresh.userSteering = false; }
      else if (fresh.status === 'review') fresh.status = 'idle';
      // 静默同步（notify=false）时也要把说明交付给手机，
      // 否则待确认事项会「自己消失」，用户既没确认过也收不到任何解释。
      // 这里走与 notify 相同的 deliveryId，进入 outbox 后由下一次轮询投递。
      fresh.handoff = {message, stage};
      fresh.notifyReplies = true;
      reply(fresh, message, {deliveryId: `handoff-${createHash('sha256').update(`${fresh.id}:${pending.version}:${signature(pending)}`).digest('hex')}`});
    }
    return true;
  }

  /**
   * 检测待确认对象是否已经过期，并明确告知用户。
   *
   * 「过期」指确认卡上展示的那份产物已经不是当前产物了
   * （重新计算出的版本与展示时不同）。
   * 这时用户手里那张卡已经名不副实，再回一句「确认」只会得到一句
   * 「版本不匹配」——那句话既没告诉他发生了什么，也没告诉他该怎么做。
   *
   * 处理方式：撤掉旧卡、**换成一张指向当前产物的新卡**，
   * 并明确说明旧卡作废、因为什么作废、现在这一版是哪一版。
   *
   * 注意这**不放宽**任何校验：
   * - 旧卡被撤掉，它的凭据不再有效；
   * - 新卡按当前产物重新计算版本号；
   * - 新卡绑定的是**当前**这一人类回合，因此用户必须在新卡展示之后
   *   再回一句才可能确认它 —— 这与 `respond` 里「产物变化后展示新审批，
   *   当前答复不能接着批准新版本」的既有语义完全一致。
   *
   * 返回 true 表示已经处理完（旧卡已撤掉并已通知）。
   */
  async function expireStaleApproval(session: Session, notify: boolean): Promise<boolean> {
    const pending = session.pending;
    if (!pending) return false;
    // 只在后台轮询（notify=true）时做这件事。
    // 用户正在对话时（notify=false）由 `respond` 自己处理版本变化，
    // 那里能拿到用户这一轮的原话，能给出更贴切的说明。
    if (!notify) return false;
    // 节流：版本重算要读项目与文件，后台每 10 秒轮询一次，不能每次都算。
    const now = Date.now();
    const last = pending.staleCheckedAt || 0;
    if (last && now - last < staleCheckInterval) return false;
    pending.staleCheckedAt = now;
    let version: string;
    try {
      version = await tools.approvalVersion(pending.action, pending.input);
    } catch {
      // 读不到版本不等于卡片作废：可能是临时 IO 问题，不能据此撤掉用户的卡片。
      return false;
    }
    if (version === pending.version) return false;
    const fresh = current(session.senderId, session.epoch);
    if (!fresh || fresh.pending?.approvalId !== pending.approvalId) return false;
    const title = approvalTitle(pending);
    // 用同一份操作参数重新生成一张指向当前产物的卡。
    // 这里刻意**不**复用旧卡：旧卡的凭据必须彻底失效。
    const replacement = await approvalPrompt(fresh, pending, `产物已变化，旧确认未执行。下面是当前这一版，请重新确认。`, true);
    const latest = current(session.senderId, session.epoch);
    if (!latest) return false;
    latest.pending = replacement;
    latest.status = 'review';
    const message = `【已作废】${title}（确认码 ${pending.confirmCode || "—"}）\n` +
      `你之前要确认的这一版已经不再是当前产物，刚才那次确认没有执行，也没有改动物品。\n` +
      `原因：确认卡展示之后产物发生了变化，旧卡对不上现在的版本。\n` +
      `下面是当前这一版（确认码 ${replacement.confirmCode || "—"}），请重新看一遍再确认。`;
    history(latest, 'system', `待确认对象 ${pending.action} 的产物版本已从 ${pending.version} 变为 ${version}，旧确认卡作废并已明确通知用户；没有执行任何确认，并已按当前产物重新展示一张新卡。`);
    save(latest);
    latest.notifyReplies = true;
    reply(latest, `${message}\n${replacement.message}`, {
      files: replacement.files, assetId: replacement.assetId, revisionId: replacement.revisionId,
      deliveryId: `stale-${createHash('sha256').update(`${latest.id}:${pending.approvalId}:${version}`).digest('hex')}`,
    });
    void flush(latest.senderId);
    return true;
  }

  function prepare(session: Session, boot = false): void {
    const pending = session.pending;
    if (!pending) return;
    if (!session.requestState || pending.requestRevision !== session.requestState.revision || !pending.approvalId || !pending.fingerprint || pending.humanTurn === undefined) {
      delete session.pending;
      session.status = boot ? 'interrupted' : 'ready';
      delete session.handoff;
      if (boot) session.lastReply = {text: '旧待确认已失效，原进度已保留。继续时会先核对完整要求与当前产物。', projectId: session.projectId};
      history(session, 'system', '旧待审批缺少当前要求与展示回合的有效绑定，已失效且没有执行。先核对完整要求及当前产物，再展示匹配的新版本；当前用户回复不能批准之后才创建的新审批。');
      save(session);
      return;
    }
    // 绑定仍然有效：这张待确认卡在重启后**继续有效**，用户仍然可以确认它。
    //
    // 过去这条路径完全静默：卡片还在，用户却不知道它还在，
    // 于是他要么重发一遍「确认」（模型看到凭据仍在，能放行），
    // 要么以为整件事丢了。
    // 这里明确告诉他「你之前要确认的那件事还在等回复」，并把卡重新说一遍。
    if (!boot) return;
    // 重启后立刻重新检查一次过期：重启前留下的时间戳不该继续节流。
    delete pending.staleCheckedAt;
    const title = approvalTitle(pending);
    const version = approvalVersionLabel(pending.version);
    const message = `【仍在等待确认】${title}（确认码 ${pending.confirmCode || "—"}）\n` +
      `你之前要确认的这一版还在等你回复，没有被执行，也没有被作废。\n` +
      `${version.kind}：${version.label}\n` +
      `要确认就直接回复「确认」；要改什么就直接说，我会改好后重新给你看。`;
    history(session, 'system', `重启后待确认卡 ${pending.action}（确认码 ${pending.confirmCode || "—"}）的绑定仍然有效，继续等待用户答复，并已明确告知用户卡片仍在。`);
    session.notifyReplies = true;
    reply(session, message, {
      files: pending.files, assetId: pending.assetId, revisionId: pending.revisionId,
      deliveryId: `resume-${createHash('sha256').update(`${session.id}:${pending.approvalId}:${pending.version}`).digest('hex')}`,
    });
  }

  async function respond(session: Session, input: Record<string, unknown>): Promise<WechatReply | undefined> {
    const pending = session.pending;
    // 手机端的「确认」要跨「候选请求→execution.plan→approval.respond→后端校验」四步。
    // 任何一步失败如果只给一句笼统中文，用户无法判断自己缺什么，
    // 因此这里把缺失的标识逐项列出来，让模型能一次性修正并回传给用户。
    const missing: string[] = [];
    if (!pending || !pending.approvalId || !pending.fingerprint) missing.push("尚未展示可确认的产物");
    if (pending && (session.humanTurn || 0) <= (pending.humanTurn || 0)) missing.push("必须取得本次审批展示后的新用户答复，不能用旧消息自行批准");
    if (pending && (session.projectId !== pending.projectId || session.requestState?.revision !== pending.requestRevision)) missing.push("项目或本轮要求已变化，旧审批已失效");
    if (pending) {
      const mismatched: string[] = [];
      if (input.approvalId !== pending.approvalId) mismatched.push("approvalId");
      if (input.version !== pending.version) mismatched.push("version");
      if (input.fingerprint !== pending.fingerprint) mismatched.push("fingerprint");
      if (input.requestRevision !== pending.requestRevision) mismatched.push("requestRevision");
      if (mismatched.length) missing.push(`审批标识、版本或操作参数不匹配（${mismatched.join("、")}），未执行`);
      // 指纹必须与当前待审对象本身一致，防止参数被替换后仍然放行。
      if (input.fingerprint === pending.fingerprint && input.fingerprint !== signature(pending)) missing.push("fingerprint 与当前待确认对象不一致");
    }
    ensure(!missing.length, `本次确认未执行，缺少：${missing.join("；")}`);
    const approved = pending!;
    const decision = input.decision;
    if (input.evidence !== undefined) ensure(typeof input.evidence === 'string' && input.evidence.trim().length > 0 && String(session.input?.text || '').includes(input.evidence), '审批语义依据必须逐字引用本轮用户答复');
    if (decision === 'revise') {
      session.status = 'running';
      history(session, 'system', '用户要求修改后再审，本次未执行当前审批。保留修改要求；完成新版后重新展示，不能沿用本轮答复批准新版。');
      save(session);
      return;
    }
    const shouldContinue = input.continue === true || input.followUp === true;
    const resolveAnswer = (target: Session) => { if (input.followUp !== true) resolveCurrentControlRequest(target); };
    const epoch = session.epoch;
    if (decision === 'reject') {
      delete session.pending;
      resolveAnswer(session);
      session.status = shouldContinue ? 'running' : session.waits?.length ? 'waiting' : 'idle';
      history(session, 'system', `用户已拒绝当前 ${approved.action}，本次未执行；按新要求处理，不得重提相同确认。`);
      save(session);
      if (!shouldContinue) return reply(session, '已取消本次确认，现有产物已保留。可以直接说明需要怎样调整。');
      return;
    }
    ensure(decision === 'approve', '审批决定无效');
    ensure(input.apply !== true || Boolean(approved.binding), '此审批没有可应用的技能版本');
    ensure(!pendingRequestGuardIssue(session, 'approval'), pendingRequestGuardIssue(session, 'approval') || '');
    const version = await tools.approvalVersion(approved.action, approved.input);
    const fresh = current(session.senderId, epoch);
    ensure(fresh && fresh.pending?.approvalId === approved.approvalId && fresh.pending?.fingerprint === approved.fingerprint, '用户要求已更新，本次审批未执行');
    if (version !== approved.version || pinsVideoVersion(approved.action)&&(approved.input.programId===undefined||approved.input.expectedRevision===undefined)) {
      const project = projectFor(fresh.projectId);
      if (approved.action === 'automation.accept' && project && draftMode(project) && !await draftExportReady(runtime, project)) {
        const latest = current(session.senderId, epoch);
        ensure(latest, '用户要求已更新，本次审批未执行');
        delete latest.pending;
        resolveAnswer(latest);
        latest.status = 'running';
        history(latest, 'system', '草稿在展示后已变化，旧确认未执行。继续检查当前产物并重新导出，不能沿用当前答复验收后续新版。');
        save(latest);
        return;
      }
      resolveAnswer(fresh);
      save(fresh);
      const replacement = await approvalPrompt(fresh, approved, '产物已变化，本次未确认旧版本。请查看更新后的产物。', true);
      const latest = current(session.senderId, epoch);
      ensure(latest, '用户要求已更新，本次审批未执行');
      latest.pending = replacement;
      latest.status = 'review';
      return reply(latest, replacement.message, {files: replacement.files, assetId: replacement.assetId, revisionId: replacement.revisionId});
    }
    delete fresh.pending;
    resolveAnswer(fresh);
    save(fresh);
    if (approved.action === 'skills.bind') {
      // 应用类审批单独处理：写入的必须是用户在确认页上看到的那一版。
      const binding = approved.binding;
      if (!binding) {
        // 没有读到要展示的版本与内容，就既不能做人工复核，也不能应用。
        // 这里明确告诉用户没有执行，而不是在没有内容的情况下替他复核。
        const latest = current(session.senderId, epoch);
        if (!latest) return get(session.senderId)?.lastReply || {text: '已收到新的要求，确认结果已保留。'};
        latest.status = 'blocked';
        history(latest, 'system', '未能读取要应用的 Skill 版本与内容，本次确认未执行、未做人工复核、未写入项目。');
        return reply(latest, '未能读取要应用的 Skill 版本与内容，本次确认没有执行：既没有记录人工复核，也没有修改项目风格。请先让我把这个 Skill 的内容展示出来，再决定是否应用。');
      }
      if (approved.reviewOnly) {
        // 未通过人工复核（或此前复核已作废）：这一次确认只完成人工复核，
        // 应用仍需要用户再确认一次。
        // 未复核的 Skill 不会因为一次确认就进项目。
        const skillId = binding.skillId;
        let alreadyReviewed = false;
        try {
          const detail = await runtime.options.core.call('skills.get', {id: skillId}) as {skill?: {quality?: {human?: string}}};
          alreadyReviewed = detail?.skill?.quality?.human === 'approved';
        } catch { alreadyReviewed = false; }
        if (!alreadyReviewed) {
          try {
            await invoke(fresh, {action: 'skills.review', input: {id: skillId, approved: true}}, true);
          } catch (error) {
            const blocked = current(session.senderId, epoch);
            if (!blocked) return get(session.senderId)?.lastReply || {text: '已收到新的要求，复核结果已保留。'};
            blocked.status = 'blocked';
            return reply(blocked, `人工复核未完成：${failureMessage(error)}。项目原风格保留，可检查原因后重试。`);
          }
        }
        const reviewed = current(session.senderId, epoch);
        if (!reviewed) return get(session.senderId)?.lastReply || {text: '已收到新的要求，复核结果已保留。'};
        const replacement = await approvalPrompt(reviewed, {action: 'skills.bind', input: {
          projectId: binding.projectId,
          skillId,
        }}, '人工复核已记录。下面是要应用到项目的版本与内容，确认后才会写入。');
        const latest = current(session.senderId, epoch);
        if (!latest) return get(session.senderId)?.lastReply || {text: '已收到新的要求，复核结果已保留。'};
        latest.pending = replacement;
        latest.status = 'review';
        history(latest, 'system', `已记录 ${skillId} 的人工复核；应用需要用户对这一版再确认一次，本次尚未写入项目。`);
        return reply(latest, replacement.message, {files: replacement.files, assetId: replacement.assetId, revisionId: replacement.revisionId});
      }
      // 已通过人工复核且此后没有变化：一次确认即可应用，
      // 写入的是确认页上展示的那一版（版本号与内容 hash 一起固定）。
      try {
        await invoke(fresh, {action: 'skills.bind', input: binding}, true);
      } catch (error) {
        // 后端的版本与内容 hash 校验失败：说明这一版在确认期间变了。
        // 项目原风格保留，明确告诉用户没有写入。
        const blocked = current(session.senderId, epoch);
        if (!blocked) return get(session.senderId)?.lastReply || {text: '已收到新的要求，应用结果已保留。'};
        blocked.status = 'blocked';
        history(blocked, 'system', `应用未完成：${failureMessage(error)}。项目原风格保留，未写入任何新版本。`);
        return reply(blocked, `应用未完成：${failureMessage(error)}。项目原有风格保留，未写入任何新版本；请重新查看当前版本后再决定是否应用。`);
      }
      const applied = current(session.senderId, epoch);
      if (!applied) return get(session.senderId)?.lastReply || {text: '已收到新的要求，应用结果已保留。'};
      const target = projectFor(binding.projectId);
      history(applied, 'system', `用户确认后已把 Skill ${binding.skillId} 的版本 ${binding.expectedVersion} 应用到项目 ${binding.projectId}；写入的是确认页展示的那一版，内容 hash 已由后端再次核对。`);
      applied.userSteering = false;
      applied.status = shouldContinue ? 'running' : applied.waits?.length ? 'waiting' : 'idle';
      save(applied);
      const appliedText = `本次确认已完成，已把${target ? `「${target.title}」` : '当前项目'}的风格更新为上面确认的这一版（v${binding.expectedVersion.replace(/^v/, '')}）。`;
      if (shouldContinue) {
        reply(applied, `${appliedText}正在继续检查并完成原目标。`);
        void flush(applied.senderId);
        return;
      }
      return reply(applied, appliedText);
    }
    await invoke(fresh, approved, true);
    let latest = current(session.senderId, epoch);
    if (!latest) return get(session.senderId)?.lastReply || {text: '已收到新的要求，确认结果已保留。'};
    if (input.apply === true && approved.binding) {
      try {
        // 应用 Skill 已有用户在同一轮审批里的明确确认（apply=true），
        // 因此这里带上 approved=true，让 skills.bind 自己的审批闸门不再二次拦截。
        await invoke(latest, {action: 'skills.bind', input: approved.binding}, true);
      } catch (error) {
        const fresh = current(session.senderId, epoch);
        if (!fresh) return get(session.senderId)?.lastReply || {text: '已收到新的要求，复核结果已保留。'};
        fresh.status = 'blocked';
        return reply(fresh, `人工复核已记录，但应用未完成：${failureMessage(error)}。项目原风格保留，可检查原因后重试应用。`);
      }
      latest = current(session.senderId, epoch);
      if (!latest) return get(session.senderId)?.lastReply || {text: '已收到新的要求，应用结果已保留。'};
    }
    history(latest, 'system', `本次用户答复已绑定当前版本且实际完成 ${approved.action}。${shouldContinue ? '继续已保存目标；仍须逐项核对交付物。' : '本次审批结束，保留原制作目标。'}`);
    latest.userSteering = false;
    const terminal = input.followUp !== true && approved.action === 'automation.accept';
    latest.status = terminal ? 'complete' : shouldContinue ? 'running' : latest.waits?.length ? 'waiting' : 'idle';
    save(latest);
    if (terminal) return reply(latest, '已验收当前版本，项目已完成。');
    if (!shouldContinue) return reply(latest, `本次确认已完成${input.apply === true ? '，已应用到当前项目' : ''}。`);
    reply(latest, `本次确认已完成${input.apply === true ? '，已应用到当前项目' : ''}，正在继续检查并完成原目标。`);
    void flush(latest.senderId);
  }

  return {prompt: approvalPrompt, prepare, respond, reconcile: reconcileApproval};
}
