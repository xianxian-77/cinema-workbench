#!/usr/bin/env node
/**
 * 助手每轮上下文开销测量。
 *
 * 这个脚本回答一个问题：**一轮对话到底给模型发了多少东西**。
 * 它报三个数：
 *   1. 提示字符数（以及逐块构成）；
 *   2. 下发给模型的原生函数数量；
 *   3. 这些原生函数的参数结构字符数。
 *
 * 工具载荷与提示共用一个事实来源：
 *   - 工具目录：`src/main/production/assistant-tool-definitions.ts`
 *   - 阶段划分：`src/main/production/assistant-stage-tools.ts`
 *   - 载荷裁剪：`src/main/production/assistant-tool-payload.ts`
 *   - 提示构造：`src/main/production/assistant-prompt.ts`
 * 因此这个脚本报的数字与真实下发路径是同一份代码算出来的。
 *
 * 用法：
 *   node --import tsx scripts/measure-assistant-prompt.ts
 *   node --import tsx scripts/measure-assistant-prompt.ts --json
 */
import {readFileSync} from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {assistantToolDefinitions, fieldsObject} from "../src/main/production/assistant-tool-definitions";
import {journeyStages, stageToolNames, type JourneyStage} from "../src/main/production/assistant-stage-tools";
import {stageToolPayload, toolPayloadStats, type WorkbenchToolContract} from "../src/main/production/assistant-tool-payload";
import {
  assistantPromptBudget,
  assistantPromptBudgets,
  buildAssistantPrompt,
  buildAssistantPromptParts,
  buildRecoveryPrompt,
  buildRecoveryPromptParts,
  createWorkspaceGuide,
  type PromptSession,
} from "../src/main/production/assistant-prompt";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** 与 assistant.ts 的 workspaceTools 完全一致。 */
const workspaceTools: WorkbenchToolContract[] = assistantToolDefinitions.map((tool) => ({
  name: tool.name,
  description: tool.description.slice(0, 180),
  input: fieldsObject(tool.fields).schema!,
  mutates: tool.mutates,
  approval: tool.approval,
}));

const manual = readFileSync(path.join(root, "resources", "production", "AGENT_GUIDE.md"), "utf8");

function session(overrides: Partial<PromptSession> = {}): PromptSession {
  return {
    goal: "继续完成短片的影视资产与可验收草稿",
    projectId: "current-project",
    input: {text: "只修复小猫侧脸，保留已经完成的镜头"},
    history: [],
    dirtyProjects: [],
    dirtySkills: [],
    dirtyTrials: [],
    auditedErrors: [],
    images: [],
    ...overrides,
  };
}

/** 空项目：还没建任何东西。 */
const emptyContext = {
  projects: [],
  capabilities: {imageConfigured: false, videoConnection: "未实测；配置存在不代表服务可用"},
};

/** 有产物的项目：30 个资产、30 个镜头、若干项目与 Skill。 */
const richContext = {
  projects: Array.from({length: 30}, (_entry, index) => ({id: `other-${index}`, title: `其他短片-${index}`})),
  archivedProjects: [{id: "archived-1", title: "已归档短片", archivedAt: "2026-10-29"}],
  currentProject: {
    id: "current-project",
    title: "厨房里的小猫",
    aspectRatio: "16:9",
    script: {length: 30000, excerpt: "厨房里的小猫偷吃土豆".repeat(120)},
    skill: {id: "skill-1", version: "1.0.0", hash: "hash-1"},
    brief: "一只猫和一颗土豆争夺厨房",
    styleGoal: "安静的生活喜剧",
    assets: Array.from({length: 30}, (_entry, index) => ({
      id: `asset-${index}`, kind: "character", name: `角色-${index}`,
      description: "厨房里的猫，圆脸".repeat(6),
      adoptedRevisionId: `revision-${index}`, revisions: [1, 2, 3],
    })),
    shots: Array.from({length: 30}, (_entry, index) => ({
      id: `shot-${index}`, order: index + 1, title: `镜头-${index}`, duration: 8,
      scene: "厨房", timeOfDay: "白天", dialogue: "台词", action: "动作", cameraMovement: "固定",
    })),
  },
  tasks: [
    {id: "task-active", projectId: "current-project", kind: "video", status: "running", progress: 42},
    {id: "task-failed", projectId: "current-project", kind: "image", status: "failed", error: "图片服务配额不足"},
  ],
  skills: Array.from({length: 12}, (_entry, index) => ({id: `skill-${index}`, title: `风格-${index}`, version: "1.0.0"})),
  capabilities: {imageConfigured: true, videoConnection: "未实测；配置存在不代表服务可用", workflow: ["script", "assets", "shots", "video", "edit"]},
};

/** 在途审批：模型只需要答复一次确认。 */
const approvalSession = session({
  pending: {
    approvalId: "approval-current", fingerprint: "actual-fingerprint", humanTurn: 7,
    requestRevision: 4, version: "version-current", action: "assets.adoptAll",
    input: {projectId: "current-project"}, message: "请核验当前版本",
  },
  humanTurn: 8,
});

const namedAssets = [{id: "asset-0", name: "小猫"}];

interface Scenario {
  /** 场景标识。 */
  name: string;
  /** 该场景的制作阶段。 */
  stage: JourneyStage;
  /** 会话。 */
  session: PromptSession;
  /** 工作台状态。 */
  context: unknown;
  /** 本轮按需展开的工具（模拟模型先调 tools.describe）。 */
  expanded?: string[];
}

const scenarios: Scenario[] = [
  {name: "空项目 / 初次", stage: "setup", session: session(), context: emptyContext},
  {name: "有资产的项目 / 初次", stage: "production", session: session(), context: richContext},
  {name: "有资产的项目 / 继续", stage: "production", session: session(), context: richContext},
  {name: "在途审批 / 答复", stage: "review", session: approvalSession, context: richContext},
  {name: "阶段外工具已展开", stage: "setup", session: session(), context: richContext, expanded: ["shots.update"]},
];

function promptFor(scenario: Scenario, kind: "initial" | "continuing" | "recovery"): string {
  if (kind === "recovery") return buildRecoveryPrompt(scenario.session, scenario.context, namedAssets);
  return buildAssistantPrompt(scenario.session, scenario.context, namedAssets, kind === "continuing");
}

function partsFor(scenario: Scenario, kind: "initial" | "continuing" | "recovery") {
  if (kind === "recovery") return buildRecoveryPromptParts(scenario.session, scenario.context, namedAssets);
  return buildAssistantPromptParts(scenario.session, scenario.context, namedAssets, kind === "continuing");
}

interface Measurement {
  scenario: string;
  stage: JourneyStage;
  kind: string;
  promptCharacters: number;
  budgetCeiling: number;
  effectiveBudget: number;
  blocks: Array<{label: string; characters: number}>;
  tools: number;
  toolSchemaCharacters: number;
  toolDescriptionCharacters: number;
  omittedTools: number;
  guideCharacters: number;
  /** 提示 + 手册 + 工具参数结构 = 这一轮真正下发给模型的字符总量。 */
  totalContextCharacters: number;
}

/** 运行手册（开发者指令）的字符数：同样每轮下发。 */
function guideFor(stage: JourneyStage, expanded: string[] = []): string {
  const payload = stageToolPayload(workspaceTools, stage, expanded);
  const inStage = new Set(payload.included);
  return createWorkspaceGuide(manual, workspaceTools.map((tool) => ({
    name: tool.name,
    description: tool.description.slice(0, 60),
    mutates: tool.mutates,
    approval: tool.approval,
    inStage: inStage.has(tool.name),
  })), {type: "object"}, {
    stage,
    stageLabel: stage,
    totalTools: workspaceTools.length,
    shownTools: payload.included.length,
    omittedTools: payload.omitted.length,
    nativeTools: payload.tools.length,
  });
}

const measurements: Measurement[] = [];
for (const scenario of scenarios) {
  for (const kind of ["initial", "continuing", "recovery"] as const) {
    const prompt = promptFor(scenario, kind);
    const blocks = partsFor(scenario, kind).map((part) => ({label: part.label, characters: part.text.length}));
    const payload = stageToolPayload(workspaceTools, scenario.stage, scenario.expanded || []);
    const stats = toolPayloadStats(payload.tools);
    const guide = guideFor(scenario.stage, scenario.expanded || []);
    measurements.push({
      scenario: scenario.name,
      stage: scenario.stage,
      kind,
      promptCharacters: prompt.length,
      budgetCeiling: assistantPromptBudgets[kind],
      effectiveBudget: assistantPromptBudget(kind, scenario.session, scenario.context),
      blocks,
      tools: stats.count,
      toolSchemaCharacters: stats.schemaCharacters,
      toolDescriptionCharacters: stats.descriptionCharacters,
      omittedTools: payload.omitted.length,
      guideCharacters: guide.length,
      totalContextCharacters: prompt.length + guide.length + stats.schemaCharacters + stats.descriptionCharacters,
    });
  }
}

if (process.argv.includes("--json")) {
  console.log(JSON.stringify({
    toolCatalogue: {
      count: workspaceTools.length,
      schemaCharacters: toolPayloadStats(workspaceTools).schemaCharacters,
      descriptionCharacters: toolPayloadStats(workspaceTools).descriptionCharacters,
    },
    manualCharacters: manual.length,
    stageToolCounts: Object.fromEntries(journeyStages.map((stage) => [stage, stageToolNames(stage).length])),
    measurements,
  }, null, 2));
} else {
  console.log(`工作台工具目录：${workspaceTools.length} 个工具，参数结构合计 ${toolPayloadStats(workspaceTools).schemaCharacters} 字符`);
  console.log(`运行手册：${manual.length} 字符；提示预算上限：initial ${assistantPromptBudgets.initial} / continuing ${assistantPromptBudgets.continuing} / recovery ${assistantPromptBudgets.recovery}`);
  console.log("");
  const header = ["场景", "轮次", "提示字符", "实际预算", "上限", "工具数", "工具参数字符", "省略工具", "手册字符", "本轮总字符"];
  console.log(header.map((value, index) => value.padEnd(index === 0 ? 22 : 12)).join(""));
  for (const item of measurements) {
    console.log([
      item.scenario,
      item.kind,
      String(item.promptCharacters),
      String(item.effectiveBudget),
      String(item.budgetCeiling),
      String(item.tools),
      String(item.toolSchemaCharacters),
      String(item.omittedTools),
      String(item.guideCharacters),
      String(item.totalContextCharacters),
    ].map((value, index) => value.padEnd(index === 0 ? 22 : 12)).join(""));
  }
  console.log("");
  console.log("逐块构成（字符数）：");
  for (const item of measurements) {
    console.log(`  ${item.scenario} / ${item.kind}`);
    for (const block of item.blocks) console.log(`    ${block.label.padEnd(24)} ${String(block.characters).padStart(6)}`);
  }
}
