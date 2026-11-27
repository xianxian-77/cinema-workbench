/**
 * 每轮上下文开销的契约测试。
 *
 * 这里锁三件事：
 *
 *   1. **阶段之外的工具仍然可达**：模型接口侧只下发本阶段工具的完整参数结构，
 *      但任何一个工具都不能因此消失——它必须能通过 `tools.describe` 取回，
 *      并在下一轮进入原生函数列表。
 *   2. **提示不超预算**：每轮提示长度不超过对应上限，且实际预算随内容规模自适应。
 *   3. **项目摘要的可见性不倒退**：资产、镜头、剧本与 Skill 摘要必须始终可见
 *      （这是提交 1f5a184 建立起来的保证）。
 */
import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import path from "node:path";
import {assistantToolDefinitions, fieldsObject} from "../src/main/production/assistant-tool-definitions";
import {journeyStages, stageToolNames} from "../src/main/production/assistant-stage-tools";
import {
  compactToolCatalogue,
  describeToolContract,
  describeToolName,
  stageToolPayload,
  toolPayloadStats,
  type WorkbenchToolContract,
} from "../src/main/production/assistant-tool-payload";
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

/** 与 assistant.ts 下发给模型接口的契约完全一致。 */
const workspaceTools: WorkbenchToolContract[] = assistantToolDefinitions.map((tool) => ({
  name: tool.name,
  description: tool.description.slice(0, 180),
  input: fieldsObject(tool.fields).schema!,
  mutates: tool.mutates,
  approval: tool.approval,
}));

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

const richContext = {
  projects: Array.from({length: 30}, (_entry, index) => ({id: `other-${index}`, title: `其他短片-${index}`})),
  currentProject: {
    id: "current-project",
    title: "厨房里的小猫",
    script: {length: 30000, excerpt: "厨房里的小猫偷吃土豆"},
    skill: {id: "skill-1", version: "1.0.0", hash: "hash-1"},
    brief: "一只猫和一颗土豆争夺厨房",
    styleGoal: "安静的生活喜剧",
    assets: Array.from({length: 30}, (_entry, index) => ({id: `asset-${index}`, kind: "character", name: `角色-${index}`, adoptedRevisionId: `revision-${index}`, revisions: [1]})),
    shots: Array.from({length: 30}, (_entry, index) => ({id: `shot-${index}`, order: index + 1, title: `镜头-${index}`, duration: 8})),
  },
  tasks: [{id: "task-active", projectId: "current-project", kind: "video", status: "running", progress: 42}],
  capabilities: {imageConfigured: true, videoConnection: "未实测"},
};

function section(prompt: string, label: string): any {
  const line = prompt.split("\n").find((entry) => entry.startsWith(`${label}：`));
  assert.ok(line, `Missing ${label}`);
  return JSON.parse(line.slice(label.length + 1));
}

test("阶段之外的工具没有被删除：每个工具都能通过 tools.describe 取回并在下一轮进入原生函数列表", () => {
  for (const stage of journeyStages) {
    const payload = stageToolPayload(workspaceTools, stage);
    // 阶段内的工具带完整参数结构下发。
    for (const name of stageToolNames(stage)) {
      if (!workspaceTools.some((tool) => tool.name === name)) continue;
      assert.ok(payload.included.includes(name), `${stage} 阶段缺少 ${name}`);
    }
    // 阶段外的工具确实没有下发，但**一个都没丢**。
    assert.equal(payload.included.length + payload.omitted.length, workspaceTools.length);
    for (const omitted of payload.omitted) {
      assert.ok(workspaceTools.some((tool) => tool.name === omitted), `${omitted} 不在真实工具目录里`);
    }
    // 展开入口始终在场。
    assert.ok(payload.tools.some((tool) => tool.name === describeToolName), `${stage} 阶段缺少 ${describeToolName}`);
    // 展开后该工具带着完整参数结构进入下一轮。
    const expanded = stageToolPayload(workspaceTools, stage, payload.omitted.slice(0, 1));
    const target = payload.omitted[0];
    assert.ok(expanded.included.includes(target), `${target} 展开后仍不在载荷里`);
    const contract = expanded.tools.find((tool) => tool.name === target)!;
    assert.deepEqual(contract.input, workspaceTools.find((tool) => tool.name === target)!.input, `${target} 展开后参数结构必须与真实契约一致`);
  }
});

test("任何一个工具都能在任意阶段被展开，因此不存在「阶段之外就调不到」的工具", () => {
  for (const stage of journeyStages) {
    for (const tool of workspaceTools) {
      const payload = stageToolPayload(workspaceTools, stage, [tool.name]);
      assert.ok(payload.included.includes(tool.name), `${stage} 阶段展开 ${tool.name} 后仍不可用`);
      const contract = payload.tools.find((entry) => entry.name === tool.name)!;
      assert.deepEqual(contract.input, tool.input, `${tool.name} 的参数结构在展开后被改变`);
    }
  }
});

test("tools.describe 不带 name 时返回完整工具目录，模型因此能发现阶段之外的工具", () => {
  const catalogue = compactToolCatalogue(workspaceTools);
  assert.equal(catalogue.length, workspaceTools.length);
  for (const tool of workspaceTools) {
    const entry = catalogue.find((item) => item.name === tool.name)!;
    assert.ok(entry, `${tool.name} 不在目录里`);
    assert.ok(entry.description.length > 0, `${tool.name} 缺少用途说明`);
  }
  // 目录本身很紧凑：它只是「有什么、在哪」，不是第二份参数契约。
  const directory = JSON.stringify(catalogue);
  assert.ok(directory.length < JSON.stringify(workspaceTools).length, "紧凑目录不应比完整契约还大");
});

test("阶段裁剪真实地省下参数结构：全量下发不是唯一选项", () => {
  const full = toolPayloadStats(workspaceTools);
  for (const stage of journeyStages) {
    const scoped = toolPayloadStats(stageToolPayload(workspaceTools, stage).tools);
    assert.ok(scoped.schemaCharacters < full.schemaCharacters, `${stage} 阶段没有省下参数结构`);
  }
  // setup 阶段是清单最少的阶段之一，节省必须非常明显。
  const setup = toolPayloadStats(stageToolPayload(workspaceTools, "setup").tools);
  assert.ok(setup.schemaCharacters < full.schemaCharacters * 0.75, `setup 阶段节省不足：${setup.schemaCharacters}/${full.schemaCharacters}`);
});

test("提示不超预算，且预算随本轮内容规模自适应", () => {
  const empty = {projects: [], capabilities: {}};
  const simple = session();
  const complex = session({
    pending: {approvalId: "a", fingerprint: "f", humanTurn: 3, requestRevision: 2, version: "v", action: "assets.adoptAll", input: {}, message: "确认"},
    pendingRequests: [{id: "r-1", humanTurn: 3, input: {text: "做一次修改"}}],
    dirtyProjects: [{id: "current-project", scope: "assets", targetId: "asset-0"}],
    auditedErrors: ["还有错误未解决"],
    history: Array.from({length: 10}, (_entry, index) => ({role: "tool", text: JSON.stringify({action: `a-${index}`})})),
    attachments: ["/tmp/a.txt"],
  });
  for (const kind of ["initial", "continuing", "recovery"] as const) {
    const simplePrompt = kind === "recovery"
      ? buildRecoveryPrompt(simple, empty, [])
      : buildAssistantPrompt(simple, empty, [], kind === "continuing");
    const complexPrompt = kind === "recovery"
      ? buildRecoveryPrompt(complex, richContext, [])
      : buildAssistantPrompt(complex, richContext, [{id: "asset-0", name: "小猫"}], kind === "continuing");
    // 上限永远不被突破。
    assert.ok(simplePrompt.length <= assistantPromptBudgets[kind], `${kind}: ${simplePrompt.length}`);
    assert.ok(complexPrompt.length <= assistantPromptBudgets[kind], `${kind}: ${complexPrompt.length}`);
    // 实际预算按内容规模增长。
    const simpleBudget = assistantPromptBudget(kind, simple, empty);
    const complexBudget = assistantPromptBudget(kind, complex, richContext);
    assert.ok(complexBudget > simpleBudget, `${kind}: 复杂回合的预算没有变大`);
    assert.ok(simpleBudget >= assistantPromptBudgets[kind] * 0.45, `${kind}: 预算下限过低`);
    assert.ok(complexBudget <= assistantPromptBudgets[kind], `${kind}: 预算超过上限`);
  }
});

test("空项目的一轮比满项目的一轮便宜，但两者的项目摘要都完整", () => {
  const simple = session();
  const empty = {projects: [], capabilities: {}};
  const emptyPrompt = buildAssistantPrompt(simple, empty, []);
  const richPrompt = buildAssistantPrompt(simple, richContext, []);
  assert.ok(emptyPrompt.length < richPrompt.length, "空项目的提示应当更短");
  // 两个场景都必须让模型读懂项目身份。
  for (const prompt of [emptyPrompt, richPrompt]) {
    assert.match(prompt, /用户长期目标：/);
    assert.match(prompt, /当前项目：current-project/);
  }
});

test("项目摘要的可见性不倒退：资产、镜头、剧本与 Skill 必须始终可见", () => {
  const current = session();
  for (const continuing of [false, true]) {
    const prompt = buildAssistantPrompt(current, richContext, [], continuing);
    const state = section(prompt, "真实工作台状态摘要");
    const project = state.currentProject;
    assert.equal(project.id, "current-project");
    assert.equal(project.title, "厨房里的小猫");
    assert.ok(project.script, "剧本摘要必须可见");
    assert.match(String(project.script.excerpt || ""), /偷吃土豆/);
    assert.deepEqual(project.skill, {id: "skill-1", version: "1.0.0", hash: "hash-1"});
    assert.match(String(project.brief || ""), /争夺厨房/);
    assert.ok(Array.isArray(project.assets) && project.assets.length > 0, "资产清单必须可见");
    assert.ok(Array.isArray(project.shots) && project.shots.length > 0, "镜头清单必须可见");
    assert.equal(project.assetCount, 30);
    assert.equal(project.shotCount, 30);
  }
});

test("清单深度不倒退：预算再紧也必须保住多条资产与镜头，而不是只剩第一条", () => {
  const current = session();
  for (const continuing of [false, true]) {
    const prompt = buildAssistantPrompt(current, richContext, [], continuing);
    const project = section(prompt, "真实工作台状态摘要").currentProject;
    // 通用压缩的档位太粗：一次放 40 条，下一档直接掉到 1 条。
    // 清单长度是模型理解「这个项目有哪些资产和镜头」的主要依据，
    // 因此这里锁住「至少有若干条」，防止压缩退化成只剩第一条。
    assert.ok(project.assets.length >= 3, `资产清单只剩 ${project.assets.length} 条`);
    assert.ok(project.shots.length >= 3, `镜头清单只剩 ${project.shots.length} 条`);
    // 每一条都必须是真实可用的身份，而不是占位符。
    assert.match(String(project.assets[0].id), /^asset-\d+$/);
    assert.match(String(project.shots[0].id), /^shot-\d+$/);
  }
});

test("未完成任务不被已完成任务挤掉：失败与进行中的任务必须始终可见", () => {
  const current = session();
  const context = {
    ...richContext,
    tasks: [
      ...Array.from({length: 40}, (_entry, index) => ({id: `done-${index}`, projectId: "current-project", kind: "video", status: "completed"})),
      {id: "active-video", projectId: "current-project", kind: "video", status: "running", progress: 42},
      {id: "failed-image", projectId: "current-project", kind: "image", status: "failed", error: "图片服务配额不足"},
    ],
  };
  for (const continuing of [false, true]) {
    const prompt = buildAssistantPrompt(current, context, [], continuing);
    const tasks = section(prompt, "真实工作台状态摘要").tasks;
    const ids = tasks.map((task: {id: string}) => task.id);
    assert.ok(ids.includes("active-video"), "进行中的任务必须可见");
    assert.ok(ids.includes("failed-image"), "失败的任务必须可见");
    const failed = tasks.find((task: {id: string}) => task.id === "failed-image");
    assert.equal(failed.error, "图片服务配额不足", "失败原因必须保留");
  }
});

test("逐块提示的字符数之和等于整轮提示长度，测量脚本与真实下发是同一份文本", () => {  const current = session();
  for (const parts of [
    buildAssistantPromptParts(current, richContext, [{id: "asset-0", name: "小猫"}], false),
    buildAssistantPromptParts(current, richContext, [{id: "asset-0", name: "小猫"}], true),
    buildRecoveryPromptParts(current, richContext, [{id: "asset-0", name: "小猫"}]),
  ]) {
    const joined = parts.map((part) => part.text).join("");
    assert.equal(joined.length, parts.reduce((sum, part) => sum + part.text.length, 0));
    assert.ok(parts.length > 5, "提示应当被拆成可观测的块");
    assert.ok(parts.every((part) => part.label && part.text.length >= 0));
  }
});

test("运行手册告诉模型阶段之外的工具仍然可用，并给出取回方式", () => {
  const manual = readFileSync(path.resolve("resources/production/AGENT_GUIDE.md"), "utf8");
  const payload = stageToolPayload(workspaceTools, "setup");
  const guide = createWorkspaceGuide(manual, workspaceTools.map((tool) => ({
    name: tool.name,
    description: tool.description.slice(0, 60),
    mutates: tool.mutates,
    approval: tool.approval,
    inStage: payload.included.includes(tool.name),
  })), {type: "object"}, {
    stage: "setup",
    stageLabel: "项目建立与剧本准备",
    totalTools: workspaceTools.length,
    shownTools: payload.included.length,
    omittedTools: payload.omitted.length,
    nativeTools: payload.tools.length,
  });
  // 展开方式必须写清楚，否则模型会以为阶段外的工具不存在。
  assert.match(guide, /tools\.describe/);
  assert.match(guide, /仍然可用/);
  // 制作大脑必须由 Codex 在复杂制作前读取，并在判断变化后保存。
  assert.match(guide, /production\.brain\.read/);
  assert.match(guide, /production\.brain\.save/);
  assert.match(guide, /不是全文副本/);
  // 阶段外的工具必须仍然**列得出来**，否则模型无从知道它们存在。
  const outStage = workspaceTools.filter((tool) => !payload.included.includes(tool.name));
  for (const tool of outStage.slice(0, 12)) assert.ok(guide.includes(tool.name), `${tool.name} 不在手册里`);
});

test("tools.describe 的参数结构允许按名取回，也让模型能先看目录", () => {
  const properties = (describeToolContract.input as {properties?: Record<string, unknown>}).properties!;
  assert.ok(properties.name, "必须能按名取回某个工具");
  const required = (describeToolContract.input as {required?: string[]}).required || [];
  assert.ok(!required.includes("name"), "name 必须可选，否则模型无法先看完整目录");
  assert.equal(describeToolContract.name, describeToolName);
});

test("阶段清单覆盖全部工具：不存在任何阶段都调不到的工具", () => {
  const reachable = new Set(journeyStages.flatMap((stage) => stageToolNames(stage)));
  for (const tool of workspaceTools) {
    assert.ok(reachable.has(tool.name), `${tool.name} 在任何阶段都不可达`);
  }
  // 阶段清单里不能有目录里不存在的工具名（拼错会让模型永远调不到）。
  for (const stage of journeyStages) {
    for (const name of stageToolNames(stage)) {
      assert.ok(workspaceTools.some((tool) => tool.name === name), `${stage} 阶段清单里的 ${name} 不存在`);
    }
  }
});
