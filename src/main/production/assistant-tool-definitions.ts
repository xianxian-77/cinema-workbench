import type {JourneyStage} from '../../shared/production-tool-policy';
import {productionCommandFields,validateProductionCommandField} from '../../shared/production-command-validation';
import type {ProductionAction} from '../../shared/production-commands';
import { ensure } from "../core/files";
import { automationPolicy } from "./draft-core";
import {assistantLimits} from '../../shared/assistant-limits';
import {FRAME_PRODUCT_CAPACITY, FRAME_SCRIPT_MAX_CHARS} from '../../shared/frame-production';
import {OPENFILM_SPEED_MAX,OPENFILM_SPEED_MIN} from '../../shared/openfilm-types';
import {AUTOMATION_SUBMISSION_LIMIT,AUTOMATION_RETRY_LIMIT} from '../../shared/frame-automation-budget';

type InputSchema = Record<string, unknown>;
type Validator = ((value: unknown) => unknown) & {schema?: InputSchema};
interface Field {
  validate: Validator;
  optional?: boolean;
  description: string;
}
export interface AssistantToolDefinition {
  name: string;
  description: string;
  fields: Record<string, Field>;
  mutates: boolean;
  approval?: boolean;
  core?: boolean;
  stages: readonly JourneyStage[];
  target?: 'asset'|'shot'|'task';
}

const described = (validate: Validator, schema: InputSchema): Validator => Object.assign(validate, {schema});
const string = (maximum = 100000, empty = false): Validator => described((value) => {
  ensure(typeof value === "string" && value.length <= maximum && (empty || value.trim()), "文字字段无效、为空或过长");
  return value;
}, {type: 'string', maxLength: maximum, ...(empty ? {} : {minLength: 1})});
const choice = (...values: string[]): Validator => described((value) => {
  ensure(typeof value === "string" && values.includes(value), `字段仅支持 ${values.join(" / ")}`);
  return value;
}, {type: 'string', enum: values});
const numeric = (minimum: number, maximum: number, integer = false): Validator => described((value) => {
  ensure(typeof value === "number" && Number.isFinite(value) && value >= minimum && value <= maximum && (!integer || Number.isInteger(value)), "数字字段超出允许范围");
  return value;
}, {type: integer ? 'integer' : 'number', minimum, maximum});
const bool: Validator = described((value) => {
  ensure(typeof value === "boolean", "需要布尔值");
  return value;
}, {type: 'boolean'});
const field = (validate: Validator, description: string, optional = false): Field => ({ validate, description, optional });
const id = (description = "已有对象 ID", optional = false) => field(string(1000), description, optional);
const optional = (validate: Validator, description: string) => field(validate, description, true);
const array = (validate: Validator, maximum = 200, minimum = 0): Validator => described((value) => {
  ensure(Array.isArray(value) && value.length <= maximum && value.length >= minimum, minimum ? `列表至少需要 ${minimum} 项，且不能超过 ${maximum} 项` : "列表格式无效或过长");
  return value.map(validate);
}, {type: 'array', items: validate.schema || {}, minItems: minimum, maxItems: maximum});
const stringMap = (maximum = 20): Validator => described((value) => {
  ensure(value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length <= maximum, "对象字段格式无效或过长");
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    ensure(key.length > 0 && key.length <= 100 && typeof item === "string" && item.length > 0 && item.length <= 1000, "对象字段必须是字符串键值");
  }
  return value;
}, {type: 'object', additionalProperties: {type: 'string'}, maxProperties: maximum});
export const fieldsObject = (fields: Record<string, Field>): Validator => described((value) => {
  ensure(value && typeof value === "object" && !Array.isArray(value), "操作参数必须是对象");
  const input = value as Record<string, unknown>;
  for (const key of Object.keys(input)) ensure(Object.hasOwn(fields, key), `此操作不接受字段 ${key}`);
  const result: Record<string, unknown> = {};
  for (const [key, specification] of Object.entries(fields)) {
    if (input[key] === undefined) {
      ensure(specification.optional, `缺少字段 ${key}`);
      continue;
    }
    result[key] = specification.validate(input[key]);
  }
  return result;
}, {
  type: 'object',
  properties: Object.fromEntries(Object.entries(fields).map(([key, specification]) => [key, {...specification.validate.schema, description: specification.description}])),
  required: Object.entries(fields).filter(([, specification]) => !specification.optional).map(([key]) => key),
  additionalProperties: false,
});
const patch = (fields: Record<string, Field>) => field(fieldsObject(fields), `允许修改：${Object.keys(fields).join("、")}`);
const projectId = optional(string(100), "项目 ID；可省略以使用当前对话项目");
const videoProgramVersion = {programId:id('已查看的制作方案 ID',true),expectedRevision:optional(numeric(1,Number.MAX_SAFE_INTEGER,true),'已查看的制作方案版本')};
const policyField = optional((value) => automationPolicy(value), `制作策略 {mode:manual|draft-auto,maxSubmissions:1-${AUTOMATION_SUBMISSION_LIMIT},maxRetries:0-${AUTOMATION_RETRY_LIMIT}}；默认仍为500次，开启自动或修改限制须用户确认`);
const strings = array(string(1000));
const source = fieldsObject({
  kind: field(choice("text", "url", "file"), "来源类型"),
  value: field(string(2000000), "文字、公开网址或本次附件路径"),
  name: optional(string(200), "来源名称"),
  startSeconds: optional(numeric(0, 86400), "起点秒数"),
  endSeconds: optional(numeric(0, 86400), "终点秒数"),
});
const videoOptions = fieldsObject({
  startSeconds: field(numeric(0, 86400), "起点秒数"),
  endSeconds: optional(numeric(0, 86400), "终点秒数"),
  intervalSeconds: field(numeric(0.25, 3600), "采样间隔"),
  maxFrames: field(numeric(1, 300, true), "最多采样帧数"),
  continuous: field(bool, "局部固定间隔采样；不代表连续动态已核验"),
  samplingMode: optional(choice("interval", "distributed"), "固定间隔（默认）或全区间均匀采样"),
});
const frameSettings = {
  count: optional(numeric(1, FRAME_PRODUCT_CAPACITY.candidateCount, true), `分场方案数 1–${FRAME_PRODUCT_CAPACITY.candidateCount}`),
  targetDurationSec: optional(numeric(1, FRAME_PRODUCT_CAPACITY.targetDurationSec, true), `完整制作目标时长，1–${FRAME_PRODUCT_CAPACITY.targetDurationSec} 秒；省略继承当前设置`),
  density: optional(choice("relaxed", "balanced", "brisk"), "舒缓、均衡、紧凑"),
  pacing: optional(fieldsObject({stage_weights: field(array(numeric(0, 100, true), FRAME_PRODUCT_CAPACITY.narrativeItems, 1), "各叙事阶段的百分比；总和须为 100，允许零占比阶段")}), "叙事阶段节奏"),
};
const assetPatch = {
  name: optional(string(150), "名称"),
  description: optional(string(), "描述"),
  prompt: optional(string(), "生图提示词"),
  sourceFrameIds: optional(strings, "真实参考帧 ID"),
};
const shotPatch = {
  title: optional(string(1000), "镜头标题"),
  scriptSegment: optional(string(), "对应原文"),
  prompt: optional(string(), "视频提示词"),
  scene: optional(string(10000, true), "场景"),
  timeOfDay: optional(string(100, true), "时段"),
  dialogue: optional(string(10000, true), "台词"),
  action: optional(string(10000, true), "动作"),
  cameraMovement: optional(string(10000, true), "摄影运动"),
  continuity: optional(string(10000, true), "动作前后变化的自然因果说明；不必逐字复述状态字段"),
  duration: optional(numeric(4, 30), "镜头秒数"),
  assetIds: optional(strings, "引用资产 ID"),
  sourceFrameIds: optional(strings, "来源帧 ID"),
  reviewState: optional(choice("pending", "reviewed"), "人工复核状态"),
};
const referencePatch = {
  name: optional(string(200), "名称"),
  value: optional(string(), "来源内容"),
  startSeconds: optional(numeric(0, 86400), "起点"),
  endSeconds: optional(numeric(0, 86400), "终点"),
};
const editOperation = fieldsObject({
  type: field(choice("trim", "speed", "volume", "fade", "transition", "order", "music-volume", "sync-sources", "restore"), "编辑操作类型；speed 调整视频或音频播放倍速；transition 支持叠化、音频交叉淡化、黑场、白场和单向淡入淡出；同步采用素材保留裁切和覆盖项；恢复需要读取到的恢复点 ID"),
  kind: optional(choice("dissolve", "crossfade", "dip-black", "dip-white", "fade-in", "fade-out"), "转场类型"),
  fromClipId: optional(string(1000), "转场前片段"),
  toClipId: optional(string(1000), "转场后片段"),
  durationSeconds: optional(numeric(.05, 10), "转场时长"),
  recoveryId: optional(string(100), "edits.read 返回的恢复点 ID"),
  clipId: optional(string(1000), "片段 ID"),
  inSeconds: optional(numeric(0, 86400), "入点"),
  outSeconds: optional(numeric(0, 86400), "出点"),
  speed: optional(numeric(OPENFILM_SPEED_MIN, OPENFILM_SPEED_MAX), "播放倍速"),
  volume: optional(numeric(0, 2), "音量"),
  fadeInSeconds: optional(numeric(0, 30), "淡入时长"),
  fadeOutSeconds: optional(numeric(0, 30), "淡出时长"),
  clipIds: optional(strings, "片段顺序"),
});

const definitions: AssistantToolDefinition[] = [];
function add(name: string, description: string, fields: Record<string, Field>, mutates = false, approval = false, core = false, policy:{stages:readonly JourneyStage[];target?:AssistantToolDefinition['target']}) {
  definitions.push({ name, description, fields, mutates, approval, core, ...policy });
}

add('execution.plan', '记录或更新当前目标的执行计划；先明确交付物，再分步骤执行。计划不代表产物已通过检查或人工审核', {
  revision: field(numeric(1, Number.MAX_SAFE_INTEGER, true), '当前执行目标的 revision，必须与实时状态一致'),
  steps: field(array(fieldsObject({title: field(string(200), '具体步骤'), status: field(choice('pending', 'in_progress', 'completed'), '计划进度，不代表人审通过')}), 12), '最多12个步骤；执行中最多一项，保留已完成步骤与未完成交付物'),
  requests: optional(fieldsObject({ids: field(strings, '本轮执行的真实用户消息ID'), supersedes: optional(strings, '被最新明确更正替代的旧要求ID')}), '多条未核对消息时必须显式选择、合并或替代，保留完整用户原文'),
  targetScope: optional(fieldsObject({assetIds: optional(strings, '本轮明确目标资产ID'), shotIds: optional(strings, '本轮明确目标镜头ID'), baseRevisionId: id('本轮使用的确切资产版本', true), baseTaskId: id('本轮使用的确切视频任务', true)}), '本轮已明确的目标范围；修改引用对象或版本时先记录，所有ID由宿主核验'),
  requirements: optional(array(fieldsObject({
    title: field(string(300), '用户本轮明确要求的独立交付项，逐项保留不能遗漏'),
    kind: field(choice('result', 'source-analysis'), '影片研究必须 source-analysis；写入片名不等于研究完成'),
    status: field(choice('pending', 'completed'), '缺来源或缺实际结果必须 pending'),
    evidenceIds: field(array(string(100), assistantLimits.requestEvidenceIds), '本轮请求核对中后端返回的实际操作依据ID；待办可为空'),
    sourceName: optional(string(300), 'source-analysis所选真实来源名称，必须与实际研究来源一致'),
  }), assistantLimits.requestRequirements), '本轮交付清单；修改旧目标时必须提供，完成项须引用本轮真实依据'),
}, false, false, false, {stages:["setup","reference","training","production","review"]});
add('execution.control', '依据用户最新实际消息暂停或恢复当前执行目标；恢复保留待审批，不代表批准', {mode: field(choice('pause', 'resume'), '控制方式')}, false, false, false, {stages:["setup","reference","training","production","review"]});
add('approval.respond', '解释用户对当前已展示审批对象的最新实际答复；不能用旧消息或助手自己的提议批准，须完整引用当前绑定', {
  approvalId: id('当前待审批的随机标识'),
  version: field(string(200), '当前待审批内容版本'),
  fingerprint: field(string(200), '当前待审批操作参数指纹'),
  requestRevision: field(numeric(1, Number.MAX_SAFE_INTEGER, true), '待审批绑定的本轮要求版本'),
  decision: field(choice('approve', 'reject', 'revise'), '按当前确认卡与本轮原话理解：同意当前操作 approve，拒绝 reject，先修改当前内容再审 revise；继续本身不代表同意'),
  evidence: optional(string(2000, true), '逐字引用本轮表达此决定的原话，不能引用助手或历史消息'),
  followUp: optional(bool, '本轮还包含独立后续要求时为 true，保留整条用户要求供 execution.plan 处理；先改当前内容再确认必须用 revise'),
  continue: optional(bool, '用户要求处理本次答复后继续原目标'),
  apply: optional(bool, '用户同时要求把复核后的技能应用到当前项目；复核与应用是同一次确认，写入的就是复核页展示的那一版'),
}, false, false, false, {stages:["setup","reference","training","production","review"]});
add("execution.objective", "更新当前会话要持续完成的长期目标；普通查看、问答和临时确认不要调用", {objective: field(string(100000), "完整长期目标")}, false, false, false, {stages:["setup","reference","training","production","review"]});
add("production.brain.read", "读取当前项目由 Codex 维护的制作大脑：长期目标、当前意图、相关与排除产物、制作决定、未决问题和下一步。", {projectId,episodeId:id("指定分集；省略表示项目根范围",true)}, false, false, false, {stages:["setup","reference","training","production","review"]});
add("production.brain.save", "保存 Codex 对当前制作目标的语义判断和下一步。它不生成媒体、不采用版本；先读取 revision 再整体更新。", {
  projectId,episodeId:id("指定分集；省略表示项目根范围",true),
  expectedRevision:field(numeric(0,Number.MAX_SAFE_INTEGER,true),'刚读取的制作大脑 revision'),
  goal:field(string(100000),'当前完整制作目标'),
  activeIntent:field(string(100000),'本轮要完成的语义意图'),
  decisions:optional(array(fieldsObject({id:id('稳定决定 ID'),summary:field(string(3000),'决定及原因'),evidenceIds:optional(strings,'实际依据 ID'),createdAt:optional(string(100),'创建时间')}),40),'已作出的制作决定'),
  relevantArtifactIds:optional(strings,'本轮真正相关的项目、资产、镜头或片段 ID'),
  excludedArtifactIds:optional(strings,'已判断与本轮无关的对象 ID'),
  nextActions:optional(array(fieldsObject({id:id('稳定动作 ID'),label:field(string(500),'下一步动作'),artifactKind:field(choice('framework','story','shots','asset','program','video','edit'),'目标产物类型'),artifactId:id('目标对象 ID',true),status:field(choice('pending','in_progress','blocked','completed'),'动作状态')}),20),'下一阶段动作'),
  unresolved:optional(strings,'仍需由 Codex 继续判断或等待用户取舍的问题'),
}, true, false, false, {stages:["setup","reference","training","production","review"]});
add("projects.list", "列出项目及制作进度，无项目时也可调用", {}, false, false, false, {stages:["setup","reference","training","production","review"]});
add("projects.get", "读取项目完整制作内容与真实对象 ID；需要查看资产、镜头视频或成片时可一并取得当前真实文件", {
  projectId,
  scope: optional(choice("all", "progress", "script", "assets", "shots", "prompts", "video", "edit"), "读取的呈现范围；assets/video/edit 会返回最多 12 个当前真实媒体"),
  assetIds: optional(strings, "assets 范围可只读取指定资产；用户点名若干资产时填写，顺序即展示顺序"),
  document: optional(bool, "用户明确需要可下载全文时生成 TXT 附件"),
}, false, false, false, {stages:["setup","reference","training","production","review"]});
add("projects.select", "切换对话当前项目，不修改制作内容", { projectId: id("目标项目 ID") }, false, false, false, {stages:["setup","reference","training","production","review"]});
add("episodes.list", "读取指定项目的各集摘要与稳定执行 ID；不读取其他集的剧本或历史全文", {projectId}, false, false, false, {stages:["setup","reference","training","production","review"]});
add("episodes.create", "用户明确要求新增一集时创建独立执行集，复用项目共享资产与风格；已有第几集须先查询，不得用创建项目或覆盖第一集代替", {projectId, title: optional(string(120), "新集名称；集号自动递增")}, true, false, false, {stages:["setup","reference","training","production","review"]});
add("episodes.update", "修改指定集的编号或集名，保留原执行 ID、任务与素材；改编号不会新建分集，且不能与同系列其他集重号", {id: id("目标集执行 ID"), number: optional(numeric(1, Number.MAX_SAFE_INTEGER, true), "新的分集编号，正安全整数"), title: optional(string(120, true), "集名；省略时保留剧情集名或同步默认集名，空字符串恢复默认")}, true, false, false, {stages:["setup","reference","training","production","review"]});
add("projects.create", "创建 Codex 主导的新项目；可同时准备剧本正文（导入或创作）；自动草稿须确认具体外部提交/重试上限", { title: field(string(120), "项目名称"), brief: optional(string(FRAME_SCRIPT_MAX_CHARS, true), "创作目标"), styleGoal: optional(string(10000, true), "风格要求"), aspectRatio: optional(choice("16:9", "9:16"), "默认 16:9"), skillId: id("已人工复核的风格 ID", true), frameConfig: optional(fieldsObject({settings: optional(fieldsObject(frameSettings), "创建时一次设定完整参数"), notes: optional(string(FRAME_PRODUCT_CAPACITY.instructionChars, true), "剧本额外备注；风格和表演规则沿用项目绑定 Skill")}), "创作参数"), automationPolicy: policyField, script: optional(choice("import", "create", "analyze"), "剧本准备方式；按当前参数生成或忠实导入，省略时只建项目"), sourcePath: optional(string(3000, true), "剧本附件路径或 attachment:0") }, true, false, false, {stages:["setup"]});
add("projects.update", "修改项目名称、创意、画幅或制作策略；已有素材时明确创建新画幅版本，保留历史并重新核对相关制作；策略变更须确认当前限额", { id: id("项目 ID", true), patch: patch({ title: optional(string(120), "名称"), brief: optional(string(FRAME_SCRIPT_MAX_CHARS, true), "创意"), styleGoal: optional(string(10000, true), "风格目标"), aspectRatio: optional(choice("16:9", "9:16"), "项目画幅"), createFormatVersion: optional(bool,"用户明确选择的新画幅版本；与不同的 aspectRatio 一起提供"), automationPolicy: policyField }) }, true, false, false, {stages:["setup","production"]});
add("automation.checkpoint", "自动草稿自检检查点：先products.inspect实际图片/视频再提交具体观察，后端复查文件结构及版本。只选草稿，不作人工采用", { projectId, stage: field(choice("script", "assets", "shots", "video"), "检查阶段"), targetId: id("被检查的资产 ID（stage=assets 必填）或镜头 ID（stage=video 必填）", true), revisionId: id("被检查的资产版本 ID（stage=assets 必填）", true), taskId: id("被检查的已完成视频任务 ID（stage=video 必填）", true), assessment: field(string(4000), "观察实际产物后的具体结论，不能只说通过；至少 8 个字符") }, true, false, false, {stages:["production","review"]});
add("automation.start", "开启当前项目的自动草稿流水线：按已确认的制作策略连续生成资产、镜头视频并组接草稿，直到可验收。会产生真实外部生成调用，必须由用户确认后才能开始", { projectId }, true, true, false, {stages:["production"]});
add("automation.accept", "用户集中验收当前完整草稿：后端重查全部实际产物后原子采用本次资产、视频和时间线，不能自动代替人审", { projectId }, true, true, false, {stages:["production","review"]});
add("projects.archived", "列出回收站项目，保留目录和制作内容，可恢复", {}, false, false, false, {stages:["setup","reference","training","production","review"]});
add("projects.archive", "把指定项目移入可恢复回收站，保留文件；有活动任务时后端拦截，需要确认具体项目", { id: id("要移入回收站的项目 ID") }, true, true, false, {stages:["setup","reference","training","production","review"]});
add("projects.restore", "从回收站恢复指定项目及原有制作内容", { id: id("回收站项目 ID") }, true, false, false, {stages:["setup","reference","training","production","review"]});
add("projects.snapshots", "读取版本差异与影响范围", { projectId }, false, false, false, {stages:["setup","reference","training","production","review"]});
add("projects.snapshot.create", "建立可恢复的制作版本", { projectId, label: optional(string(120), "版本名称"), reason: optional(string(500, true), "原因") }, true, false, false, {stages:["setup","reference","training","production","review"]});
add("projects.snapshot.restore", "恢复已有版本，自动保留恢复前备份，需要具体版本确认", { projectId, snapshotId: id() }, true, true, false, {stages:["setup","reference","training","production","review"]});
add("storage.verify", "核验当前本机项目文件、缺失引用、NAS 连接及已有备份；连接 NAS 不代表已备份", { projectId }, false, false, false, {stages:["setup","reference","training","production","review"]});
add("storage.backups", "列出指定项目在已配置 NAS 的完整备份；可查询本机不存在或已归档的项目", { projectId }, false, false, false, {stages:["setup","production"]});
add("storage.catalog", "列出已配置 NAS 中可恢复的完整项目备份，可在新电脑或未选择项目时调用", {}, false, false, false, {stages:["setup"]});
add("storage.backup", "把当前项目及已登记媒体备份到已配置 NAS，报告遗漏项；活动或提交不明任务会拦截，不迁移本机工程", { projectId }, true, false, false, {stages:["setup","production"]});
add("storage.restore", "校验指定 NAS 备份并恢复为本机新项目，保留原项目，不恢复远端执行；之后用 projects.select 明确切换", { sourceProjectId: id("storage.catalog/backups 返回的原项目 ID；无需本机存在"), backupId: id("完整备份 ID") }, true, false, false, {stages:["setup"]});
add('storage.releases','列出 NAS 中可导入的固定项目版本；包含全部分集，版本不等于成片人审通过',{}, false, false, false, {stages:["setup","production"]});
add('storage.publish','将当前整部作品发布为独立固定版本；要求所有依赖完整，保留每集内容，不覆盖旧版、不记录人审通过',{projectId,versionLabel:field(string(120),'固定版本名称')},true, false, false, {stages:["setup","production"]});
add('storage.import','把固定版本全部分集导入为独立本机项目；不自动采用或执行任务',{sourceProjectId:id('固定版本所属项目'),releaseId:id('固定版本标识')},true, false, false, {stages:["setup","production"]});
add("video.probe", "检查已配置视频程序、账号连接和模型命令兼容性，不提交生成、不登录；模型实际运行权限仍以提交结果为准", {}, false, false, false, {stages:["setup","reference","training","production","review"]});
add("scripts.save", "保存或修正剧本正文，自动标记受影响下游", { projectId, text: field(string(), "完整剧本") }, true, false, false, {stages:["setup","production"]});
add("scripts.import", "导入本次用户发送的剧本附件", { projectId, path: field(string(3000), "本次附件路径或 attachment:0") }, true, false, false, {stages:["setup"]});
add("scripts.generate", "仅原版项目使用：创作剧本或保持原文拆解；FRAME 必须使用 frame.script 工具", { projectId, text: optional(string(), "创意或原文"), mode: optional(choice("create", "analyze"), "analyze 保留原文；create 创作") }, true, false, false, {stages:["setup","production"]});
add("references.add", "保存参考影片、教程或文字；检索结果需真实来源，不推测地址", { projectId, kind: field(choice("url", "file", "text"), "来源类型"), value: field(string(), "公开网址、当前项目媒体或本次附件"), name: optional(string(200), "名称"), startSeconds: optional(numeric(0, 86400), "起点"), endSeconds: optional(numeric(0, 86400), "终点") }, true, false, false, {stages:["reference"]});
add("references.update", "修正片段范围或来源，修改后需重新确认", { projectId, referenceId: id(), patch: patch(referencePatch) }, true, false, false, {stages:["reference"]});
add("references.confirm", "人工确认所选影片和片段范围", { projectId, referenceId: id(), confirmed: field(bool, "是否确认") }, true, true, false, {stages:["reference","review"]});
add("training.start", "基于项目已确认对标片段训练风格 Skill，后台自动结构测试、行为评估和迭代修正；前提是项目中已有至少一项经人工确认的参考片段，否则会提示先去确认参考", { projectId }, true, false, false, {stages:["training"]});
add("skills.bindMany", "将用户明确选择的多个版本组合到项目；待复核版本只能在用户明确要求使用草稿时应用，保留原复核状态", {projectId, skills: field(array(fieldsObject({id: id(), version: field(string(100), "所选版本"), role: field(choice("project-style", "visual-reference", "asset-method"), "规则职责")}), 8), "一个项目主风格及补充参考/方法"), allowUnreviewed: optional(bool, "用户明确要求使用这些待复核版本")}, true, false, false, {stages:["setup","training","production"]});
add("skills.bind", "把已人工复核 Skill 的冻结版本应用到项目；应用是不可逆的替换动作，必须由用户确认后才能执行。确认页会展示要应用的版本与内容，写入的就是用户确认的那一版：若该版本已通过人工复核且此后没有变化，这一次确认即可写入；若尚未通过人工复核，这一次确认只完成人工复核，应用还需要用户再确认一次", { projectId, skillId: id(), expectedVersion: optional(string(100), "用户确认的版本"), expectedHash: optional(string(128), "用户确认的内容 hash") }, true, true, false, {stages:["setup","training"]});
add("evidence.sync", "同步真实训练采样批次、参考帧与分析卡", { projectId }, true, false, false, {stages:["reference","training"]});
add("evidence.review", "人工标注证据确定性，不允许模型伪造已核验结论；修改确定性会作废依赖该帧的四维分析人工复核", { projectId, frameId: id(), certainty: field(choice("verified", "inferred", "unverified"), "确定性"), detail: optional(string(10000, true), "核验依据") }, true, true, false, {stages:["reference","training","review"]});
add("analysis.save", "填写或修正四维分析卡，保留来源帧 ID；任何内容修改都会作废该卡此前的人工复核", { projectId, frameId: id(), patch: patch({ lighting: optional(string(), "光影"), composition: optional(string(), "构图"), atmosphere: optional(string(), "氛围"), performance: optional(string(), "表演") }) }, true, false, false, {stages:["reference","training"]});
add("analysis.review", "人工复核四维分析；复核通过前必须已核验画面并补全四维，改动画面确定性或分析内容都会让复核作废", { projectId, cardId: id(), reviewed: field(bool, "复核通过") }, true, true, false, {stages:["reference","training","review"]});
add("assets.list", "读取当前项目资产与所有版本", { projectId }, false, false, false, {stages:["setup","reference","training","production","review"]});
add("assets.get", "读取并预览指定资产的具体版本", { projectId, assetId: id(), revisionId: id("版本 ID；默认采用版本或最新版本", true) }, false, false, false, {stages:["setup","reference","training","production","review"]});
add("assets.update", "修改资产描述、生成提示词或证据引用，用于主动修正问题", { projectId, assetId: id(), patch: patch(assetPatch) }, true, false, false, {stages:["production"],target:'asset'});
add("assets.upload", "导入本次用户提供的图片并采用，需明确人审决定", { projectId, assetId: id(), path: field(string(3000), "本次附件路径或 attachment:0") }, true, true, false, {stages:["production"],target:'asset'});
add("assets.generate", "生成资产或基于已有版本改图；reroll 表示当前提示词和参考不变，只重新生成一版", { projectId, assetId: id(), changeRequest: optional(string(20000, true), "改图要求"), revisionId: id("原始图片版本 ID", true), reroll: optional(bool, "按当前提示词重新生成") }, true, false, false, {stages:["production"],target:'asset'});
add("assets.produce", "一次生成当前项目尚无图片的资产，或在用户明确要求重做时生成已有资产的新版本；返回真实批量任务", {
  projectId,
  assetIds: optional(strings, "仅处理指定资产；省略则按 regenerate 选择全部目标"),
  concurrency: optional(numeric(1, 3, true), "并发数"),
  regenerate: optional(bool, "用户明确要求重新生成已有资产时设为 true；会创建新版本并保留旧图"),
}, true, false, false, {stages:["production"]});
add("assets.adopt", "人工采用准确的资产图片版本", { projectId, assetId: id(), revisionId: id() }, true, true, false, {stages:["production","review"],target:'asset'});
add("assets.setReferenceRevision", "指定一个已核对版本作为下游图片和视频的正式单图参考；不影响当前采用的工作板版本", { projectId, assetId: id(), revisionId: id("要设为正式参考图的图片版本 ID") }, true, true, false, {stages:["production","review"],target:'asset'});
add("assets.adoptAll", "用户明确要求采用全部当前资产图时，逐项采用每个资产最新已完成版本；缺少图片时整体不执行", { projectId }, true, true, false, {stages:["production","review"]});
add("shots.list", "读取文本分镜脚本，包含时长、台词、动作与运镜", { projectId }, false, false, false, {stages:["setup","reference","training","production","review"]});
add("shots.get", "读取指定镜头与依赖", { projectId, shotId: id() }, false, false, false, {stages:["setup","reference","training","production","review"]});
add("shots.refine", "由制作助手补全或修正单镜头分镜脚本", { projectId, shotId: id(), instruction: optional(string(5000), "修正要求"), scope: optional(choice("action"), "新版镜头仅修改画面与动作，保留时长、原文与资产；须提供修正要求") }, true, false, false, {stages:["production"],target:'shot'});
add("shots.update", "保存镜头文本、提示词、资产关联或时长", { projectId, shotId: id(), patch: patch(shotPatch) }, true, false, false, {stages:["production"],target:'shot'});
add("frame.enable", "用户明确要求把旧项目切换为 FRAME 五节点流程时启用；保留正文与历史，不自动确认或生成", {projectId}, true, true, false, {stages:["setup","production"]});
add("frame.automation.resume", "用户确认授权后继续暂停的自动草稿。追加额度时传入当前轮次及全部新总额，只能提高；累计用量和任务保留，不得用新轮次清零。继续可能产生预算内外部生成调用", {projectId,budget:optional(fieldsObject({runId:id('当前暂停的自动制作轮次 ID'),maxSubmissions:field(numeric(1,AUTOMATION_SUBMISSION_LIMIT,true),'本轮生成提交的新总额度，含已用次数'),maxModelCalls:field(numeric(1,AUTOMATION_SUBMISSION_LIMIT,true),'本轮文字调用的新总额度，含已用次数'),maxRetries:field(numeric(0,AUTOMATION_RETRY_LIMIT,true),'每项重试与修复的新总额度，含已用次数'),projectMaxSubmissions:field(numeric(1,AUTOMATION_SUBMISSION_LIMIT,true),'项目累计外部提交的新总额度，含已用次数')}),'追加额度时提供；省略只使用原剩余额度')}, true, true, false, {stages:["production","review"]});
add("frame.script.settings", "保存当前集创作参数；不生成候选、不采用、不确认。沿用绑定 Skill 的完整规则", {projectId,scope:field(choice("script","breakdown"),"剧本或镜头拆解设置"),settings:field(fieldsObject(frameSettings),"需修改的设置"),notes:optional(string(FRAME_PRODUCT_CAPACITY.instructionChars,true),"剧本额外备注"),idea:optional(string(FRAME_SCRIPT_MAX_CHARS,true),"故事方向或完整剧本")}, true, false, false, {stages:["setup","production"]});
add("frame.script.save", "按用户要求保存唯一当前原稿；不影响已采用的分场、资产或制作方案，不调用模型，也不生成剧本版本", {projectId,text:field(string(FRAME_SCRIPT_MAX_CHARS),"完整原稿，1–100000 字"),expectedText:optional(string(FRAME_SCRIPT_MAX_CHARS,true),"此前读取的完整正文，防止覆盖并发修改"),title:optional(string(120),"原稿标题")}, true, false, false, {stages:["setup","production"]});
add("frame.script.import", "原样导入本次附件的 TXT、MD 或 DOCX 原稿；不自动重写或确认", {projectId,path:field(string(3000),"本次附件路径或 attachment:0")}, true, false, false, {stages:["setup","production"]});
add("frame.script.breakdown", "按当前正文及项目 Skill 生成故事分场和画面资料，默认一案；镜头与时长在制作方案阶段安排。生成不自动采用", {projectId,instructions:optional(string(FRAME_PRODUCT_CAPACITY.instructionChars,true),"补充分场要求"),...frameSettings}, true, false, false, {stages:["setup","production"]});
add("frame.script.breakdown.select", "用户审阅后采用指定分场版本", {projectId,candidateId:id("已读取的分场候选 ID")}, true, true, false, {stages:["setup","production","review"]});
add("frame.asset.create", "新建角色卡，不提交生图。同一角色的不同图片保存为该卡的版本；场景和道具保留在剧本、分场与镜头中", {projectId,kind:field(choice("character"),"资产类别"),name:field(string(120),"资产名称"),description:optional(string(FRAME_SCRIPT_MAX_CHARS,true),"资产说明"),prompt:optional(string(FRAME_PRODUCT_CAPACITY.promptChars,true),"图片提示词")}, true, false, false, {stages:["production"]});
add("frame.asset.plan", "以当前剧本、冻结 Skill 和资产引用编写一个资产的完整生图提示词；只保存文字，不提交图片或采用", {projectId,assetId:id("需编写方案的资产 ID"),notes:optional(string(FRAME_PRODUCT_CAPACITY.instructionChars,true),"本次设计要求")}, true, false, false, {stages:["production"],target:'asset'});
add("frame.asset.reference.upload", "把用户本次上传的图片登记为指定资产的独立参考图，供内置 Codex 实际读图；不替换目标资产、不提交生图", {projectId,assetId:id(),path:field(string(3000),"本次图片附件路径或 attachment:0"),name:optional(string(120,true),"参考图名称"),note:optional(string(1000,true),"参考用途和保留范围"),designMode:optional(choice("adapt","preserve"),"结合剧情重新设计或保持参考图原貌")}, true, false, false, {stages:["production"],target:'asset'});
add("frame.asset.updateReferences", "保存当前资产使用的已采用参考资产、固定版本、上传参考图和补充要求，不提交生图", {projectId,assetId:id(),referenceAssetIds:field(array(string(100),FRAME_PRODUCT_CAPACITY.referenceSelectionItems),"所选参考资产 ID"),assetRevisionIds:optional(stringMap(FRAME_PRODUCT_CAPACITY.referenceSelectionItems),"参考资产 ID 到固定图片版本 ID 的映射"),creativeReferenceIds:optional(array(string(100),FRAME_PRODUCT_CAPACITY.referenceSelectionItems),"当前资产关联的上传参考图 ID"),notes:optional(string(FRAME_PRODUCT_CAPACITY.instructionChars,true),"参考用途与设计要求")}, true, false, false, {stages:["production"],target:'asset'});
add("frame.state", "读取 FRAME 当前集真实依赖状态、制作方案、片段和任务；剧本、镜头与资产共同服务制作方案，按实际依赖判断影响范围", {projectId}, false, false, false, {stages:["setup","reference","training","production","review"]});
add("frame.route.set", "在用户选定后切换图片或白模制作路线；保留历史和规划设置，不提交视频", {projectId,route:field(choice("direct","previs"),"图片或白模路线"),segmentId:id("只切换当前片段时提供",true)}, true, false, false, {stages:["production"]});
add("frame.segment.continuity", "按用户要求将片段设为独立场景或接续上一段尾帧；保存承接设置并保留历史，不提交视频", {projectId,segmentId:id(),mode:field(choice("previous","independent"),"前段接续或独立片段")}, true, false, false, {stages:["production"]});
add("frame.segment.generate", "为图片路线的单个片段编写提示词，保留其他片段和白模，不提交视频", {projectId,segmentId:id(),programId:optional(string(100),"当前方案版本"),instructions:optional(string(FRAME_PRODUCT_CAPACITY.instructionChars,true),"本次修改要求")}, true, false, false, {stages:["production"]});
add("frame.previs.generate", "使用当前剧本、完整项目Skill及正式图片制作指定段白模；返回持久任务，实际渲染后待预览，不提交付费视频", {projectId,segmentId:id(),notes:optional(string(FRAME_PRODUCT_CAPACITY.instructionChars,true),"白模制作或按时间点修改的要求")}, true, false, false, {stages:["production"]});
add("frame.previs.resume", "继续已中断的白模任务，核对来源后复用已完成计划和渲染；不重交付费视频", {projectId,id:id("白模任务 ID")}, true, false, false, {stages:["production"]});
add("frame.previs.cancel", "停止本地白模制作，保留已完成计划与文件", {projectId,id:id("白模任务 ID")}, true, false, false, {stages:["production"]});
add("frame.previs.adopt", "人工预览后同时采用该白模与匹配提示词；必须核对准确白模版本，不提交视频", {projectId,id:id("已渲染白模任务 ID")}, true, true, false, {stages:["production","review"]});
add("frame.program.generate", "根据图片或白模路线规划当前集，生成候选，不替换已选方案；图片路线编写提示词，白模路线编制执行计划，不提交视频", {projectId,notes:optional(string(FRAME_PRODUCT_CAPACITY.instructionChars,true),"补充创作要求"),referenceAssetIds:optional(array(string(100),FRAME_PRODUCT_CAPACITY.referenceSelectionItems),"本次参与整集规划的已采用素材池；各段仍独立选择实际引用")}, true, false, false, {stages:["production"]});
add("frame.program.resume", "继续当前集已中断的提示词任务，复用保存的计划与片段，不重新提交已完成步骤", {projectId}, true, false, false, {stages:["production"]});
add("frame.program.cancel", "停止当前集提示词生成，保留已保存片段", {projectId}, true, false, false, {stages:["production"]});
add("frame.program.save", "保存规划要求和素材池；修改片段提示词或人工保留要求时生成新方案版本，不调用模型。保留要求清空或解锁必须来自用户明确要求", {projectId,programId:id(),segmentId:id("修改提示词时提供片段 ID",true),prompt:optional(string(FRAME_PRODUCT_CAPACITY.promptChars),"当前片段的完整提示词；仅保存规划设置时省略"),notes:optional(string(FRAME_PRODUCT_CAPACITY.instructionChars,true),"下次规划补充要求，空字符串清空"),planningReferenceAssetIds:optional(array(string(100),FRAME_PRODUCT_CAPACITY.referenceSelectionItems),"下次整集规划的素材池，空数组清空；不会成为每段实际引用"),expectedRevision:optional(numeric(1,Number.MAX_SAFE_INTEGER,true),"修改人工保留要求时必须提供当前方案 revision"),manualRequirements:optional(array(fieldsObject({id:id("人工要求标识"),text:field(string(FRAME_PRODUCT_CAPACITY.instructionChars),"用户明确要求保留的内容"),locked:field(bool,"是否必须保留，冲突时交人决定")})),"本方案的人工保留要求，省略保持原记录")}, true, false, false, {stages:["production"]});
add("frame.program.createDraft", "基于当前剧本和已有分场建立空白制作方案，允许暂缺图片，不调用模型或提交视频", {projectId,route:optional(choice("direct","previs"),"图片或白模路线"),expectedProgramId:id("预期当前选中方案，防止覆盖并发选择",true)}, true, false, false, {stages:["production"]});
add("frame.program.select", "选择已有制作方案作为当前工作版本，不等于人审通过，不提交视频", {projectId,programId:id()}, true, false, false, {stages:["production"]});
add("frame.program.workspace", "读取当前方案版本，以及各段的来源、输入缺项和就绪状态", {projectId,programId:id("当前选中方案",true)}, false, false, false, {stages:["production","review"]});
add("frame.program.referenceImpact", "读取固定图片版本与当前采用图片的差异，不替换素材或使人审通过", {projectId,programId:id("限定方案",true),assetId:id("限定资产",true)}, false, false, false, {stages:["production","review"]});
add("frame.segment.save", "新增或局部保存片段草稿，可缺素材；选择合并时只推进当前方案 revision 并归档旧片段，不调用模型、不确认或提交视频", {projectId,programId:id(),expectedRevision:field(numeric(1,Number.MAX_SAFE_INTEGER,true),"读取到的当前方案 revision"),segmentId:id("修改已有段时提供；新增省略",true),patch:patch({title:optional(string(FRAME_PRODUCT_CAPACITY.promptChars,true),"片段标题"),duration:optional(numeric(0.001,FRAME_PRODUCT_CAPACITY.targetDurationSec),"时长秒数"),prompt:optional(string(FRAME_PRODUCT_CAPACITY.promptChars,true),"完整手改提示词，可为空草稿"),sourceShotIds:optional(array(string(1000),FRAME_PRODUCT_CAPACITY.narrativeItems),"来源镜头"),referenceAssetIds:optional(array(string(1000),FRAME_PRODUCT_CAPACITY.referenceSelectionItems),"引用资产"),startState:optional(string(FRAME_PRODUCT_CAPACITY.promptChars,true),"开始状态"),endState:optional(string(FRAME_PRODUCT_CAPACITY.promptChars,true),"结束状态"),continuityMode:optional(choice("previous","independent"),"接续前段或独立")}),referenceRevisionIds:optional(stringMap(FRAME_PRODUCT_CAPACITY.referenceSelectionItems),"资产 ID 到明确图片版本 ID"),refreshReferences:optional(bool,"用户明确要求刷新到当前采用图片时为 true"),coalesce:optional(bool,"单段人工编辑是否并入当前方案 revision，仍归档旧片段")}, true, false, false, {stages:["production"]});
add("frame.segment.remove", "移除指定方案片段并保留旧方案历史，不删除媒体", {projectId,programId:id(),expectedRevision:field(numeric(1,Number.MAX_SAFE_INTEGER,true),"当前方案 revision"),segmentId:id()}, true, false, false, {stages:["production"]});
add("frame.program.reorderSegments", "按完整片段 ID 列表调整顺序并生成新方案版本", {projectId,programId:id(),expectedRevision:field(numeric(1,Number.MAX_SAFE_INTEGER,true),"当前方案 revision"),segmentIds:field(array(string(1000),FRAME_PRODUCT_CAPACITY.narrativeItems),"当前方案全部片段 ID，不能重复或遗漏")}, true, false, false, {stages:["production"]});
add("frame.program.rewritePrompts", "保留指定方案的片段数量、顺序、标题和时长，使用当前项目 Skill 与实际参考图，从指定片段起按顺序重写到结尾；每次生成新方案版本并保留旧提示词，不提交视频", {projectId,programId:field(string(100),"要重写的当前方案 ID；省略使用当前选中方案",true),fromSegmentId:field(string(100),"从哪个片段开始重写；省略从第一段开始",true),instructions:optional(string(FRAME_PRODUCT_CAPACITY.instructionChars,true),"本次修改要求")}, true, false, false, {stages:["production","review"]});
add("frame.program.addAudio", "保留当前方案全部画面、动作、表演、镜头和时间轴，只让 Codex 为每个镜头补具体音效和原创配乐；生成新的图片＋提示词方案，不提交视频", {projectId,programId:field(string(100),"当前方案 ID；省略使用当前选中方案",true)}, true, false, false, {stages:["production","review"]});
add("frame.video.revisePrompt", "按导演本轮自述的问题，对当前引用的已完成视频制作一份提示词局部修改稿，交给导演预览。原话和版本由对话提供。仅讨论、查询或观看时直接答复。", {projectId}, false, false, false, {stages:["production","review"]});
add("frame.video.generate", "用户明确要求并人工确认本次费用后，按确认卡上的方案版本、片段提示词和参考素材提交一个视频片段；不再次改写提示词，不能批量或自动接着提交下一段", {projectId,...videoProgramVersion,segmentId:id(),regenerate:optional(bool,"明确重做已有有效结果时为true")}, true, true, false, {stages:["production","review"]});
add("frame.video.adopt", "人工采用已完成的视频；输入不一致的历史结果须明确核对后采用。可指定 inSeconds/outSeconds，已使用冻结尾帧的后段继续沿用原尾帧。", {projectId,...videoProgramVersion,segmentId:id(),taskId:id(),acceptHistorical:optional(bool,'仅在用户明确同意采用已展示的历史视频时为 true'),inSeconds:optional(numeric(0,86400),'采用视频入点（秒）'),outSeconds:optional(numeric(0.001,86400),'采用视频出点（秒）')}, true, true, false, {stages:["production","review"]});
add("videos.generate", "按已确认分镜脚本与采用资产生成镜头视频", { projectId, shotId: id() }, true, false, false, {stages:["production"],target:'shot'});
add("videos.produce", "一次生成当前项目全部尚无有效视频的镜头；适合“生成视频”“把镜头都做出来”等明确意图，返回真实批量任务", { projectId, shotIds: optional(strings, "仅生成指定镜头；省略则选择全部尚无有效视频的镜头"), concurrency: optional(numeric(1, 3, true), "并发数") }, true, false, false, {stages:["production"]});
add("videos.adopt", "人工采用已完成的准确视频任务版本", { projectId, shotId: id(), taskId: id() }, true, true, false, {stages:["production","review"],target:'shot'});
add("tasks.list", "读取当前集生成、导出任务的真实状态与错误；根项目第1集须传 episodeId 精确限定", { projectId, episodeId: id("精确集执行 ID；本集查询须填写，避免根项目汇总所有集", true) }, false, false, false, {stages:["setup","reference","training","production","review"]});
add("tasks.get", "读取单个任务的真实状态", { id: id() }, false, false, false, {stages:["setup","reference","training","production","review"]});
for (const [suffix, description, mutates] of [
  ["events", "读取任务事件日志", false],
  ["query", "重新查询原远端任务，不重复提交", false],
  ["pause", "暂停本地任务调度", true],
  ["resume", "继续暂停的任务", true],
  ["cancel", "停止任务；已提交远端请求不保证撤销", true],
  ["retry", "使用原输入重试明确失败的任务，提交不明时会拦截", true],
] as const) {
  add(`tasks.${suffix}`, description, { id: id() }, mutates, false, false, {stages:["production"],target:'task'});
}
add("tasks.confirm", "人工核对远端提交结果；仅查到原任务 ID 才能恢复下载，不能猜测未提交", { id: id(), resolution: field(choice("not-submitted", "failed", "completed"), "人工核对结果"), remoteId: optional(string(200), "原远端任务 ID") }, true, true, false, {stages:["production"],target:'task'});
add("tasks.importVideo", "把用户从即梦下载到本地的成功视频导入当前片段，建立可预览、可采用的完成版本；不重新提交生成或扣费", {projectId,segmentId:id("当前视频片段 ID"),path:field(string(3000),"本地视频文件路径"),taskId:id("原失败任务 ID",true),remoteId:optional(string(200),"即梦新任务 ID；不知道可省略")}, true, false, false, {stages:["production","review"]});
add("tasks.batch", "建立后台批量资产或视频任务，自动保存进度", { projectId, kind: field(choice("image", "video"), "生成类型"), targetIds: optional(strings, "指定对象；省略则生成待处理对象"), concurrency: optional(numeric(1, 3, true), "并发数") }, true, false, false, {stages:["production"]});
add("batches.list", "读取项目批量任务", { projectId }, false, false, false, {stages:["setup","reference","training","production","review"]});
add("batches.get", "读取批次及每项真实结果", { id: id() }, false, false, false, {stages:["setup","reference","training","production","review"]});
for (const suffix of ["pause", "resume", "cancel", "retry"]) {
  add(`batches.${suffix}`, `批次${({pause: "暂停", resume: "继续", cancel: "停止", retry: "重试明确失败项"} as Record<string, string>)[suffix]}`, { id: id() }, true, false, false, {stages:["production"]});
}
add("timelines.assemble", "按镜头顺序组装当前有效已采用视频", { projectId }, true, false, false, {stages:["production"]});
add("timelines.save", "排序、裁切和调音；视频路径由已采用镜头自动解析", { projectId, clips: field(array(fieldsObject({ id: id("片段 ID", true), shotId: id(), inSeconds: field(numeric(0, 86400), "入点"), outSeconds: field(numeric(0, 86400), "出点"), volume: optional(numeric(0, 2), "音量"), videoPath: optional(string(3000), "只能使用当前采用视频，可省略") }), 1000), "镜头片段"), musicPath: optional(string(3000, true), "当前项目音频或本次附件；空串移除"), musicVolume: optional(numeric(0, 2), "配乐音量"), exportPreset: optional(choice("landscape", "portrait"), "与项目画幅一致的预设") }, true, false, false, {stages:["production"]});
add("timelines.validate", "检查缺失、过期、未采用视频、实际时长与音频轨道", { projectId }, false, false, false, {stages:["production","review"]});
add("timelines.export", "导出已通过质量门的实际成片", { projectId, exportPreset: optional(choice("landscape", "portrait"), "横屏或竖屏") }, true, false, false, {stages:["production","review"]});
add("edits.prepare", "从当前采用视频准备或读取 OpenFilm 剪辑工程，保留已有手动修改", { projectId }, true, false, false, {stages:["production"]});
add("edits.read", "读取当前 OpenFilm 工程、片段、依赖和过期状态", { projectId }, false, false, false, {stages:["production"]});
add("edits.brief", "根据当前剧本、项目框架、镜头连续性和真实片段生成可编辑的剪辑要求，不修改时间线", {projectId,instruction:optional(string(3500,true),"本次剪辑侧重点或保留要求"),regenerate:optional(bool,"忽略当前版本并重新生成")}, true, false, false, {stages:["production","review"]});
add("edits.brief.save", "保存人工修改后的剪辑要求，并绑定当前剧本与视频来源版本", {projectId,text:field(string(8000,true),"完整剪辑要求")}, true, false, false, {stages:["production","review"]});
add("edits.save", "按受限编辑操作保存 OpenFilm 工程，要求使用最新 expectedHash", { projectId, expectedHash: field(string(128), "当前工程 hash"), operations: field(array(editOperation, 100), "编辑操作") }, true, false, false, {stages:["production"]});
add("edits.autoEdit", "读取真实画面、原稿、镜头连续性与项目剪辑 Skill，完成有依据的第一版裁切、顺序和音量初剪；保留 OpenFilm 人工细调", {projectId,instruction:optional(string(3500,true),"本次初剪目标、节奏或保留要求"),musicMode:optional(choice("none","keep","generate"),"配乐方式，默认keep保留；none移除配乐保留其他声音；generate明确生成")}, true, false, false, {stages:["production","review"]});
add("edits.inspect", "检查 OpenFilm 工程结构、媒体依赖并返回真实采样图片", { projectId, expectedHash: optional(string(128), "预期工程 hash") }, false, false, false, {stages:["production","review"]});
add("edits.open", "打开当前项目的 OpenFilm 编辑器", { projectId }, false, false, false, {stages:["production"]});
add("edits.export", "使用 OpenFilm 当前工程导出成片并登记任务", { projectId, expectedHash: optional(string(128), "预期工程 hash"), fps: optional(numeric(1, 120), "导出帧率") }, true, false, false, {stages:["production"]});
add("products.inspect", "检查真实剧本、依赖、图片解码、视频时长/轨道/抽样帧与成片；需继续视觉检查并主动修正发现的问题", { projectId, scope: optional(choice("all", "script", "assets", "shots", "video", "edit"), "检查范围，默认 all"), targetId: id("可指定一个资产或镜头", true), revisionId: id("检查指定资产候选版本", true), taskId: id("检查尚未采用的已完成视频任务", true), expectedOutput: optional(bool, "此范围本次应已产出文件；缺失时作为错误而非待处理警告") }, false, false, false, {stages:["setup","reference","training","production","review"]});
add("jobs.list", "读取所有 Skill 训练任务及真实评估报告", {}, false, false, true, {stages:["setup","reference","training","production","review"]});
add("jobs.get", "读取训练进度、失败原因与自检报告", { id: id() }, false, false, true, {stages:["setup","reference","training","production","review"]});
add("jobs.create", "从用户目标、公开参考与附件训练新 Skill，支持自动规划、采样和最多 3 轮自检修正", { title: optional(string(120), "名称；自动规划时可省略"), slug: optional(string(64), "小写字母数字连字符标识；自动规划时可省略"), template: field(choice("auto", "general", "film"), "训练类型"), goal: optional(string(30000), "目标；自动规划时可省略"), sources: field(array(source, 100), "真实来源"), tests: optional(array(string(10000), 12), "行为测试要求"), maxRounds: optional(numeric(1, 3, true), "迭代轮数"), videoOptions: optional(videoOptions, "采样配置"), autoPlan: optional(bool, "自动规划"), autoPlanHint: optional(string(10000, true), "规划提示") }, true, false, true, {stages:["setup","training"]});
add("jobs.stop", "停止训练并保留检查点", { id: id() }, true, false, true, {stages:["setup","training"]});
add("jobs.resume", "从失败或中断检查点继续训练", { id: id() }, true, false, true, {stages:["setup","training"]});
add("jobs.update", "人工确认后替换训练输入并从新输入重训；旧产物会进入废纸篓", { id: id(), text: optional(string(), "新文字"), urls: optional(array(string(3000), 100), "公开网址"), maxFrames: optional(numeric(1, 300, true), "采样帧数"), template: optional(choice("general", "film"), "训练类型") }, true, true, true, {stages:["setup","training"]});
add("skills.list", "读取本地 Skill 库与人审状态", {}, false, false, true, {stages:["setup","reference","training","production","review"]});
add("skills.get", "读取 Skill 信息与文件清单，不暴露工作目录", { id: id() }, false, false, true, {stages:["setup","reference","training","production","review"]});
add("skills.read", "按库中相对路径读取 Skill 文字规则，禁止任意本机路径或脚本读取", { id: id(), path: field(string(2000), "md/txt/json/yaml/yml/toml 相对路径") }, false, false, true, {stages:["setup"]});
add("skills.write", "修正 Skill 文字规则并建立新版本，自动重置测试及人审状态；修订后必须重新验证并重新人工复核", { id: id(), path: field(string(2000), "安全文字文件相对路径"), content: field(string(2000000, true), "完整文件内容") }, true, false, true, {stages:["setup","training"]});
add("skills.validate", "验证当前 Skill 的实际文件与行为用例，保留内容和历史报告；返回后台任务，完成后仍需人工复核；重新验证会作废既有人工复核，必须重新人工复核", { id: id() }, true, false, true, {stages:["setup","training"]});
add("skills.inspect", "检查真实 SKILL.md、结构、已有行为报告和参考图；未做的测试不假报通过", { id: id() }, false, false, true, {stages:["setup","reference","training","production","review"]});
add("skills.try", "实际试用 Skill，并读取本次生成文字/JSON与图片视频抽样；自动带入当前项目的目标、剧本、资产和分镜上下文，也可补充本次项目说明；按 trialId 可再次检查产物", { id: id(), prompt: field(string(30000), "试用任务"), projectContext: optional(string(60000, true), "项目/剧本上下文；省略时自动读取当前项目") }, true, false, true, {stages:["setup","training"]});
add("trials.inspect", "重新检查已登记的 Skill 试用实际产物，返回 bounded 文字预览和图片/视频帧；skills.try 已经附带本次试用的检查结果， trials.inspect 只用于事后按 trialId 复查同一次试用，不要重复试跑", { id: id("skills.try 返回的 trialId") }, false, false, false, {stages:["setup","training"]});
add("skills.import", "导入本次用户提供的 Skill ZIP 附件", { path: field(string(3000), "本次附件路径或 attachment:0") }, true, false, true, {stages:["setup","training"]});
add("skills.export", "打包 Skill 并返回实际 ZIP", { id: id() }, false, false, true, {stages:["setup","training"]});
add("skills.review", "人工复核具体 Skill 版本；不能由模型自行通过。复核通过后，如果用户同时要求应用，可以在同一次确认里把这一版固定为项目风格快照（apply=true），不需要再确认一次", { id: id(), approved: field(bool, "人工通过"), expectedVersion: optional(string(100), "人工查看的版本"), acceptBehaviorFailures: optional(bool, "用户明确接受报告中的未通过项；保留失败记录") }, true, true, true, {stages:["setup","training","review"]});
add("skills.supplement", "保留旧库并增量学习真实来源，后台自检后形成待审新版本", { id: id(), sources: field(array(source, 100), "增量来源"), instruction: optional(string(assistantLimits.supplementInstruction), "本轮新增学习要求、借鉴范围和排除项；传给实际研究任务"), videoOptions: optional(videoOptions, "采样配置") }, true, false, true, {stages:["setup","training"]});
add("library.overview", "读取已配置 NAS 项目、资产、Skill 库是否可用", {}, false, false, true, {stages:["setup","reference","training","production","review"]});
add("library.refresh", "刷新已配置 NAS 的 Skill 发布版本", {}, false, false, true, {stages:["training"]});
add("library.initialize", "在已配置 NAS 创建标准库目录，不能更换共享路径", {}, true, true, true, {stages:["training"]});
add("library.download", "下载库中指定 Skill 发布版本", { releaseId: id() }, true, false, true, {stages:["training"]});
add("library.publish", "人工确认后发布已审核 Skill 到已配置 NAS", { id: id(), version: field(string(100), "发布版本"), notes: optional(string(10000, true), "发布说明") }, true, true, true, {stages:["training","review"]});
add("movies.search", "在已配置影片源检索真实对标影片，返回可追溯候选", { query: field(string(200), "影片名或关键词") }, false, false, false, {stages:["setup","reference"]});
add("movies.detail", "读取真实影片候选的详情和可用剧集来源，之后可添加项目参考", { sourceId: id("search 返回的源 ID"), id: id("影片 ID") }, false, false, false, {stages:["setup","reference"]});

const revisionTools:Array<{name:ProductionAction;description:string;mutates:boolean;approval?:boolean;target?:'asset'}>=[
  {name:'frame.library.read',description:'分页读取项目主体母图摘要、故事需求和匹配依据；旧状态变体只作为历史记录读取',mutates:false},
  {name:'frame.library.detail',description:'按真实资产 ID 读取主体母图详情及图片修订，供实际预览与匹配',mutates:false,target:'asset'},
  {name:'frame.library.saveSubject',description:'按明确身份依据创建或修改主体；人工设定与确认必须交人核对，不提交图片',mutates:true,approval:true},
  {name:'frame.asset.requirements.extract',description:'从当前剧本独立提取角色，不等待分场。新项目直接生成可制图的角色卡条目；旧资产库项目保留原有需求记录。此操作不提交生图',mutates:true},
  {name:'frame.library.requirements',description:'保存有真实故事和原文依据的资产需求；不能把改称呼直接当成新增主体',mutates:true},
  {name:'frame.library.match',description:'人工核对主体母图、具体图片与剧情依据后保存对应；歧义保留待确认',mutates:true,approval:true},
  {name:'frame.library.merge',description:'仅在用户明确确认是同一主体后归并，保留旧 ID、图片和方案引用',mutates:true,approval:true},
  {name:'frame.library.split',description:'仅在用户人工确认具体使用记录、旧变体历史和图片后拆分误合并主体，保留历史并提示受影响方案',mutates:true,approval:true},
  {name:'frame.story.read',description:'读取已固定故事、跨稿场次对应与当前分场是否待更新',mutates:false},
  {name:'frame.story.capture',description:'保存已采用分场及其原稿的来源快照；不切换分场或方案',mutates:true},
  {name:'frame.story.map',description:'人工核对跨稿场次和镜头的修改、移动、拆分、合并对应，保留证据',mutates:true,approval:true},
  {name:'frame.storyUpdate.start',description:'按指定完整故事启动可恢复的制作方案更新：查库、匹配和整体规划；只生成候选，不自动采用或付费生图',mutates:true},
  {name:'frame.storyUpdate.read',description:'读取改稿更新任务的检查点、需求、素材缺项、累计预算及候选结果',mutates:false},
  {name:'frame.storyUpdate.list',description:'分页查找本项目持久保存的改稿任务摘要，重启后可找回原任务；正文按 taskId 单独读取',mutates:false},
  {name:'frame.storyUpdate.resume',description:'继续原改稿任务，复用检查点和已确认素材；不清零预算，不自动采用候选',mutates:true},
  {name:'frame.storyUpdate.pause',description:'暂停指定改稿更新任务并保留检查点与晚到结果归属',mutates:true},
  {name:'frame.storyUpdate.attachMedia',description:'将本项目已有生成任务关联到明确需求，核对原请求状态；不重复提交媒体',mutates:true},
  {name:'frame.storyUpdate.generateMissing',description:'用户核对准确提示词并授权后，在本任务剩余预算内补一项缺图；结果不明先核对原请求，不能重复提交',mutates:true,approval:true},
];
for(const specification of revisionTools){
  const fields=Object.fromEntries(productionCommandFields(specification.name).map(item=>[item.name,item.name==='projectId'?projectId:field(described(value=>validateProductionCommandField(specification.name,item.name,value),item.schema),item.name,!item.required)]));
  add(specification.name,specification.description,fields,specification.mutates,!!specification.approval,false,{stages:['production','review'],target:specification.target});
}

export const assistantToolDefinitions = definitions;
export const assistantToolByName = new Map(definitions.map((tool) => [tool.name, tool]));
