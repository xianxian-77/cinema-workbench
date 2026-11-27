import { test } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Bootstrap, SkillRecord, TrainingJob } from "../src/shared/types";
import type { ProductionProject, ProductionState, ProductionTask } from "../src/shared/production-types";
import { ResourceCache, type AssistantOverview } from "../src/renderer/app/task-cache";
import { canClearCenterTask, collectCenterTasks, filterCenterTasks, paginateCenterTasks, partitionCenterTasks, TASKS_PER_PAGE } from "../src/renderer/app/task-center-state";
import { CenterTaskRow, TaskCenterList as RemoteTaskCenterList, UnifiedTaskCenter } from "../src/renderer/pages/UnifiedTaskCenter";
import { productionErrorMessage } from "../src/renderer/app/production-errors";
import { TaskPageCache } from '../src/renderer/app/task-page-cache';
function TaskCenterList({ state, sessions, ...props }: React.ComponentProps<typeof RemoteTaskCenterList> & {
    state: ProductionState;
    sessions: AssistantOverview[];
}) {
    const tasks = collectCenterTasks(state, props.data.jobs, sessions, props.data.skills);
    const { current, cleared } = partitionCenterTasks(tasks, []);
    const items = filterCenterTasks(current, 'active', '');
    const pagination = paginateCenterTasks(items, 1);
    const value = { ...pagination, total: items.length, projects: [...state.projects, ...(state.archivedProjects || [])], counts: { all: current.length, active: items.length, attention: current.filter(task => task.group === 'attention').length, done: current.filter(task => task.group === 'done').length }, clearableKeys: current.filter(canClearCenterTask).map(task => task.key), clearedKeys: cleared.map(task => task.key) };
    const resource = new TaskPageCache(async () => value);
    resource.prime({ filter: 'active', scopeProjectId: '', page: 1, cleared: false }, value);
    return React.createElement(RemoteTaskCenterList, { ...props, resource });
}
const at = "2026-10-29T00:00:00Z";
const project = (id: string, title: string): ProductionProject => ({ id, title, brief: "", styleGoal: "", script: "", scriptRevisions: [], references: [], assets: [{ id: "asset", kind: "character", name: "女主", description: "", prompt: "", revisions: [] }], shots: [{ id: "shot", order: 2, title: "雨中回眸", scriptSegment: "", duration: 4, prompt: "", assetIds: [], stale: false }], timeline: [], musicVolume: 0.2, createdAt: at, updatedAt: at });
const media = (id: string, status: ProductionTask["status"], patch: Partial<ProductionTask> = {}): ProductionTask => ({ id, projectId: "first", targetId: "shot", kind: "video", status, prompt: "", inputRevisionIds: [], createdAt: at, updatedAt: at, ...patch });
const training = (id: string, status: TrainingJob["status"]): TrainingJob => ({ id, title: "摄影风格研究", status, stage: "分析画面", round: 1, maxRounds: 3, logs: [], reports: [], sources: [], request: { title: "", slug: "", goal: "", template: "film", sources: [], tests: [], maxRounds: 3, videoOptions: { startSeconds: 0, intervalSeconds: 20, maxFrames: 12, continuous: false } }, createdAt: at, updatedAt: at });
function fixture() {
    const first = project("first", "暴躁厨房");
    const second = project("second", "夏日来信");
    first.trainingJobId = second.trainingJobId = "research";
    const state: ProductionState = { projects: [first, second], tasks: [], settings: { image: { baseUrl: "", model: "", hasKey: false, quality: "", size: "" }, video: { model: "", resolution: "", ratio: "16:9", cliPath: "" }, wechat: { enabled: false, baseUrl: "", connected: false }, movieSearchUrl: "" } };
    return { state, first, second };
}
function renderAssistantRow(session: AssistantOverview) {
    const { state } = fixture();
    const [task] = collectCenterTasks(state, [], [session]);
    return renderToStaticMarkup(React.createElement(CenterTaskRow, { task, projectOptions: state.projects, busy: false, act: async () => undefined, onOpenJob() { }, onOpenProject() { } }));
}
test('task center exposes an accessible conversation view while keeping production tasks selected by default', () => {
    const markup = renderToStaticMarkup(React.createElement(UnifiedTaskCenter, { active: false, data: { jobs: [], skills: [] } as unknown as Bootstrap, busy: '', run: async (_name, operation) => operation(), onOpenJob() { }, onOpenProject() { } }));
    assert.match(markup, /role="tablist" aria-label="工作区视图"/);
    assert.match(markup, /role="tab"[^>]*aria-selected="true"[^>]*tabindex="0"[^>]*>制作任务/);
    assert.match(markup, /role="tab"[^>]*aria-selected="false"[^>]*tabindex="-1"[^>]*>对话助手/);
    assert.equal((markup.match(/role="tabpanel"/g) || []).length, 2);
    assert.match(markup, /role="tabpanel"[^>]*hidden=""/);
});
test("限流冷却仍归入进行中并显示自动恢复时间和暂停入口", () => {
    const { state } = fixture();
    const sessions: AssistantOverview[] = [{ id: "cooldown", projectId: "second", status: "waiting", goal: "完成短片", retryAt: "2026-10-29T00:01:00Z", waiting: [], updatedAt: at }];
    const tasks = collectCenterTasks(state, [], sessions);
    assert.equal(tasks[0].group, "active");
    assert.equal(tasks[0].status, "限流等待");
    assert.match(tasks[0].next, /后自动继续/);
    const markup = renderToStaticMarkup(React.createElement(TaskCenterList, { data: { jobs: [] } as unknown as Bootstrap, state, sessions, busy: "", run: async (_name, operation) => operation(), onOpenJob() { }, onOpenProject() { } }));
    assert.match(markup, /暂停自动制作/);
    assert.doesNotMatch(markup, /继续自动制作/);
});
test('微信与工作台交接后保留原目标，任务中心显示下一步而非等待新目标', () => {
    const { state } = fixture();
    const message = '剧本已在工作台完成确认。回复“继续制作”完成原目标。';
    const session: AssistantOverview = { id: 'handoff', projectId: 'first', status: 'idle', goal: '完成暴躁厨房', waiting: [], handoff: { message, stage: 0 }, updatedAt: at };
    const [task] = collectCenterTasks(state, [], [session]);
    assert.equal(task.status, '等待下一步');
    assert.equal(task.next, message);
    assert.equal(task.title, '完成暴躁厨房');
    assert.equal(task.projectName, '暴躁厨房');
    assert.equal(task.group, 'attention');
});
test("网络和服务等待与限流分开显示，均保留自动恢复时间", () => {
    const { state } = fixture();
    for (const [retryReason, expected] of [["network", "网络重连"], ["server", "服务恢复等待"]] as const) {
        const tasks = collectCenterTasks(state, [], [{ id: "retry", status: "waiting", goal: "完成短片", retryReason, retryAt: "2026-10-29T00:01:00Z", waiting: [], updatedAt: at }]);
        assert.equal(tasks[0].status, expected);
        assert.equal(tasks[0].group, "active");
        assert.match(tasks[0].next, /后自动继续/);
    }
});
test("风格研究恢复等待留在进行中，显示原因和时间，提供暂停而非审核", () => {
    const { state } = fixture();
    const job = training("retry-research", "queued");
    job.retry = { attempts: 2, retryAt: "2026-10-29T00:01:00Z", reason: "server", lastError: "HTTP 503 model temporarily unavailable" };
    const tasks = collectCenterTasks(state, [job], []);
    assert.equal(tasks[0].status, "服务恢复等待");
    assert.equal(tasks[0].group, "active");
    assert.match(tasks[0].next, /暂时不可用.*自动继续原研究.*2 次/);
    const markup = renderToStaticMarkup(React.createElement(TaskCenterList, { data: { jobs: [job] } as unknown as Bootstrap, state, sessions: [], busy: "", run: async (_name, operation) => operation(), onOpenJob() { }, onOpenProject() { } }));
    assert.match(markup, /暂停研究/);
    assert.match(markup, /本次连接错误/);
    assert.match(markup, /HTTP 503/);
    assert.doesNotMatch(markup, /继续研究|待人工复核|研究失败/);
    assert.doesNotMatch(markup, /<details[^>]*\bopen/);
});
test('修改后的Skill回到待处理，重新验证任务保留项目归属，旧研究归入历史', () => {
    const { state } = fixture();
    const old = { ...training('research', 'completed'), skillId: 'style', reports: [{ round: 1, skillVersion: '0.1.0', structure: 'passed' as const, behavior: 'passed' as const, cases: [], summary: '', createdAt: at }] };
    const skill = { id: 'style', version: '0.1.1', sourceJobId: old.id, quality: { structure: 'passed', behavior: 'unverified', human: 'pending', coverage: 'partial' } } as SkillRecord;
    const changed = collectCenterTasks(state, [old], [], [skill])[0];
    assert.equal(changed.group, 'attention');
    assert.equal(changed.status, '产物已更新 · 待重新验证');
    assert.match(changed.next, /验证当前版本/);
    const validation = { ...training('validation', 'review'), skillId: skill.id, reports: [{ ...old.reports[0], skillVersion: skill.version }] };
    skill.sourceJobId = validation.id;
    skill.quality.behavior = 'passed';
    const tasks = collectCenterTasks(state, [old, validation], [], [skill]);
    const current = tasks.find(task => task.source.id === validation.id)!;
    assert.equal(current.status, '自动检查通过 · 待复核');
    assert.deepEqual(current.projectIds, ['first', 'second']);
    assert.equal(tasks.find(task => task.source.id === old.id)!.group, 'done');
    assert.equal(tasks.find(task => task.source.id === old.id)!.status, '历史研究记录');
});
test("统一队列区分真实处理中、暂停、失败、待核对与完成，项目筛选包含关联的研究", () => {
    const { state } = fixture();
    state.tasks = [media("queued", "queued"), media("done", "completed"), media("uncertain", "cancelled", { submissionState: "submitted", remoteId: "remote" }), media("paused", "pending", { queuePaused: true }), media("failed", "failed"), media("export", "completed", { projectId: "second", kind: "export" })];
    const sessions: AssistantOverview[] = [{ id: "session", projectId: "second", status: "review", goal: "完成短片", approval: { action: "assets.adopt", message: "请采用资产版本" }, waiting: [], updatedAt: at }];
    const tasks = collectCenterTasks(state, [training("research", "running"), training("independent", "review")], sessions);
    assert.deepEqual(filterCenterTasks(tasks, "active", "first").map(task => task.key).sort(), ["media:queued", "training:research"]);
    assert.equal(filterCenterTasks(tasks, "attention", "").length, 5);
    assert.equal(filterCenterTasks(tasks, "done", "").length, 2);
    assert.equal(filterCenterTasks(tasks, "all", "second").length, 3);
    assert.equal(filterCenterTasks(tasks, "all", "unassigned").length, 1);
    assert.match(tasks.find(task => task.key === "media:uncertain")!.next, /查询原任务/);
    assert.equal(tasks.find(task => task.key === "media:uncertain")!.status, "待核对");
    assert.equal(tasks.find(task => task.key === "assistant:session")!.next, "请采用资产版本");
});
test("任务中心用项目和镜头名称展示，保留单项目控制入口，日志默认折叠", () => {
    const { state } = fixture();
    const internal = "cce9e68c-7ac2-427c-aa66-19c4b9698673";
    state.tasks = [media(internal, "pending", { remoteId: "remote", events: [{ id: "log", type: "query", status: "pending", message: "正在查询 " + internal, createdAt: at }] })];
    const data = { jobs: [training("research", "running")] } as Bootstrap;
    const sessions: AssistantOverview[] = [{ id: internal, projectId: "second", status: "running", goal: "完成夏日短片", currentRequest: "重新生成白饭米粒和漂浮菜叶", currentAction: "生成资产", waiting: [], updatedAt: at }];
    const markup = renderToStaticMarkup(React.createElement(TaskCenterList, { data, state, sessions, busy: "", run: async (_name, operation) => operation(), onOpenJob() { }, onOpenProject() { } }));
    for (const label of ["暴躁厨房", "夏日来信", "重新生成白饭米粒和漂浮菜叶", "长期目标：完成夏日短片", "任务详情", "更多操作", "镜头 2", "雨中回眸", "暂停自动制作", "调整要求", "暂停研究", "查询原任务", "打开关联项目", "查看项目", "aria-live=\"polite\""])
        assert.ok(markup.includes(label), label);
    assert.doesNotMatch(markup, new RegExp(internal));
    assert.doesNotMatch(markup, /<details[^>]*\bopen(?:=|\s|>)/);
    assert.doesNotMatch(markup, /全部暂停|全局停止|筛选项目|task-project-filter/);
});
test('task center shows a saved execution plan and revised requirements without pretending human review passed', () => {
    const { state } = fixture();
    const sessions: AssistantOverview[] = [{ id: 'plan', projectId: 'first', status: 'running', goal: '制作角色', waiting: [], execution: { objective: '制作角色', revision: 2, needsReplan: true, steps: [{ title: '读取实际剧本', status: 'completed' }, { title: '补充角色表情', status: 'in_progress' }], operations: [] }, updatedAt: at }];
    const markup = renderToStaticMarkup(React.createElement(TaskCenterList, { data: { jobs: [] } as unknown as Bootstrap, state, sessions, busy: '', run: async (_name, operation) => operation(), onOpenJob() { }, onOpenProject() { } }));
    assert.match(markup, /新要求已保存，正在调整计划/);
    assert.match(markup, /读取实际剧本/);
    assert.match(markup, /补充角色表情/);
    assert.match(markup, /aria-expanded="false"/);
    assert.doesNotMatch(markup, /人工复核通过|<textarea|<details[^>]*\bopen/);
});
test('blocked assistant cards show one complete error when the summary repeats a truncated last reply', () => {
    const reply = `模型未能整理本次操作。\n${'详细诊断。'.repeat(120)}\n请调整要求后继续。`;
    const markup = renderAssistantRow({ id: 'blocked', projectId: 'first', status: 'blocked', goal: '制作资产', blockedReason: reply.slice(0, 500), lastReply: ` ${reply}\n`, currentAction: 'planner', waiting: [], updatedAt: at });
    assert.equal(markup.split(reply).length - 1, 1);
    assert.equal((markup.match(/class="task-center-error"/g) || []).length, 1);
    assert.doesNotMatch(markup, /正在分析下一步操作|最近回复正文|最近进展/);
    assert.match(markup, /继续自动制作/);
    assert.doesNotMatch(markup, /<details[^>]*\bopen/);
});
test('inactive assistant cards suppress stale activity and describe saved plans without claiming to run', () => {
    for (const status of ['blocked', 'paused', 'interrupted', 'review', 'idle', 'complete', 'completed']) {
        const markup = renderAssistantRow({ id: `inactive-${status}`, projectId: 'first', status, goal: '制作资产', currentAction: 'planner', lastReply: '角色方案已保存，请核对。', execution: { objective: '制作资产', revision: 2, needsReplan: true, steps: [{ title: '补充角色表情', status: 'in_progress' }], operations: [] }, waiting: [], updatedAt: at });
        assert.doesNotMatch(markup, /正在分析下一步操作|正在调整计划|>进行中</, status);
        assert.match(markup, /新要求已保存，待调整计划/, status);
        assert.match(markup, ['complete', 'completed'].includes(status) ? /未完成/ : /待继续/, status);
        assert.equal(markup.split('角色方案已保存，请核对。').length - 1, 1, status);
        assert.match(markup, /复制回复/, status);
        if (['complete', 'completed'].includes(status))
            assert.match(markup, /查看项目产物/, status);
    }
});
test('running assistant cards retain live progress and a distinct copyable reply', () => {
    const markup = renderAssistantRow({ id: 'running-planner', projectId: 'first', status: 'running', goal: '制作资产', currentAction: 'planner', lastReply: '人物参考图已保存。', waiting: [], updatedAt: at });
    assert.equal(markup.split('正在分析下一步操作').length - 1, 1);
    assert.equal(markup.split('人物参考图已保存。').length - 1, 1);
    assert.match(markup, /复制回复|暂停自动制作/);
});
test('assistant cards scope quick reads to their project and expose copyable replies with business operation records', () => {
    const { state } = fixture();
    const session: AssistantOverview = { id: 'assistant', projectId: 'first', status: 'running', goal: '制作资产', lastReply: '角色方案已保存。\n请核对发型与服装。', waiting: [], execution: { objective: '制作资产', revision: 1, needsReplan: false, steps: [], operations: [{ action: 'assets.generate', at, targetId: 'private-target-id' }, { action: 'products.inspect', at }, { action: 'internal.tool.code', at }] }, updatedAt: at };
    const markup = renderToStaticMarkup(React.createElement(TaskCenterList, { data: { jobs: [] } as unknown as Bootstrap, state, sessions: [session], busy: '', run: async (_name, operation) => operation(), onOpenJob() { }, onOpenProject() { } }));
    for (const text of ['查看进度', '查看结果', '暂停自动制作', '处理范围：当前项目「暴躁厨房」及其关联资料和产物', '复制回复', '最近回复正文', '角色方案已保存。\n请核对发型与服装。', '实际操作记录 · 3 项', '提交素材生成', '检查当前制作产物', '执行当前制作步骤'])
        assert.ok(markup.includes(text), text);
    assert.match(markup, /<time dateTime="2026-10-29T00:00:00Z"/);
    assert.match(markup, /tabindex="0" aria-label="最近回复正文"/);
    assert.match(markup, /tabindex="0" aria-label="实际操作记录"/);
    assert.doesNotMatch(markup, /private-target-id|internal\.tool\.code|assets\.generate|模型推理|<details[^>]*\bopen/);
});
test('assistant result summaries display real attachment counts and asset versions without inventing downloads', () => {
    const { state, first } = fixture();
    first.assets[0].revisions = [{ id: 'asset-revision', number: 3, imagePath: 'actual-image.png', prompt: '', changeRequest: '', createdAt: at }];
    const session: AssistantOverview = { id: 'assistant-result', projectId: 'first', status: 'running', goal: '制作角色', waiting: [], result: { assetId: 'asset', revisionId: 'asset-revision', filesCount: 2, fileLabels: ['角色参考.png', '服装说明.md'] }, updatedAt: at };
    const render = () => renderToStaticMarkup(React.createElement(TaskCenterList, { data: { jobs: [] } as unknown as Bootstrap, state, sessions: [session], busy: '', run: async (_name, operation) => operation(), onOpenJob() { }, onOpenProject() { } }));
    let markup = render();
    for (const text of ['附带 2 个结果文件', '女主 · 版本 v3', '角色参考.png', '服装说明.md', '查看关联资产'])
        assert.ok(markup.includes(text), text);
    assert.doesNotMatch(markup, /asset-revision|actual-image\.png|下载|href=/);
    session.result = { assetId: 'asset', filesCount: 0 };
    markup = render();
    assert.match(markup, /本次回复没有附带文件/);
    assert.match(markup, /查看关联资产/);
    assert.doesNotMatch(markup, /版本 v3|下载/);
});
test('unassigned assistant conversations declare their scope and keep quick reads disabled during another action', () => {
    const { state } = fixture();
    const sessions: AssistantOverview[] = [{ id: 'unassigned', status: 'running', goal: '准备新项目', waiting: [], updatedAt: at }];
    const markup = renderToStaticMarkup(React.createElement(TaskCenterList, { data: { jobs: [] } as unknown as Bootstrap, state, sessions, busy: '当前操作', run: async (_name, operation) => operation(), onOpenJob() { }, onOpenProject() { } }));
    assert.match(markup, /处理范围：当前会话，尚未关联项目/);
    assert.match(markup, /<button[^>]*disabled=""[^>]*>查看进度<\/button>/);
    assert.match(markup, /<button[^>]*disabled=""[^>]*>查看结果<\/button>/);
});
test("共享缓存合并并发读取，离开页面后的事件不发请求，重新打开读取最新状态", async () => {
    let requests = 0;
    let finish: ((value: number) => void) | undefined;
    const cache = new ResourceCache(() => { requests++; return new Promise<number>(resolve => { finish = resolve; }); });
    const first = cache.refresh();
    const second = cache.refresh();
    assert.equal(first, second);
    assert.equal(requests, 1);
    finish!(1);
    await first;
    assert.equal(cache.getSnapshot().value, 1);
    assert.equal(await cache.ensure(), 1);
    assert.equal(requests, 1);
    let changes = 0;
    const unsubscribe = cache.subscribe(() => { changes++; });
    cache.invalidate();
    unsubscribe();
    await new Promise(resolve => setTimeout(resolve, 220));
    assert.equal(requests, 1);
    assert.equal(changes, 0);
    const reopened = cache.ensure();
    assert.equal(requests, 2);
    finish!(2);
    await reopened;
    assert.equal(cache.getSnapshot().value, 2);
});
test("后台刷新已有数据时不先触发加载态，相同结果也不通知订阅者", async () => {
    let value = 1, resolveRequest: (next: number) => void = () => { };
    const cache = new ResourceCache(() => new Promise<number>(resolve => { resolveRequest = resolve; }));
    const initial = cache.refresh();
    resolveRequest(value);
    await initial;
    let changes = 0;
    const unsubscribe = cache.subscribe(() => changes++);
    const same = cache.refresh();
    assert.equal(changes, 0);
    resolveRequest(value);
    await same;
    assert.equal(changes, 0);
    const changed = cache.refresh();
    resolveRequest(2);
    await changed;
    assert.equal(changes, 1);
    assert.equal(cache.getSnapshot().value, 2);
    unsubscribe();
});
test("共享缓存错误保留上次数据并允许恢复，而不触发无限重试", async () => {
    let shouldFail = false;
    const cache = new ResourceCache(async () => { if (shouldFail)
        throw new Error("temporarily offline"); return "fresh"; });
    await cache.refresh();
    shouldFail = true;
    await assert.rejects(cache.refresh(), /temporarily offline/);
    assert.equal(cache.getSnapshot().value, "fresh");
    assert.match(cache.getSnapshot().error, /temporarily offline/);
    shouldFail = false;
    await cache.ensure();
    assert.equal(cache.getSnapshot().error, "");
});
test("任务分页每页20项，记录减少后自动回到有效页", () => {
    const { state } = fixture();
    state.tasks = Array.from({ length: 43 }, (_, index) => media(`page-${index}`, "queued"));
    const tasks = collectCenterTasks(state, [], []);
    assert.equal(TASKS_PER_PAGE, 20);
    assert.equal(paginateCenterTasks(tasks, 1).items.length, 20);
    assert.deepEqual(paginateCenterTasks(tasks, 2).items.map(task => task.key), tasks.slice(20, 40).map(task => task.key));
    const last = paginateCenterTasks(tasks, 10);
    assert.equal(last.page, 3);
    assert.equal(last.items.length, 3);
    assert.equal(paginateCenterTasks(tasks.slice(0, 2), last.page).page, 1);
    assert.deepEqual(paginateCenterTasks([], 2), { page: 1, pageCount: 1, offset: 0, items: [] });
});
test("清理只收起真正结束的任务，复核、结果待核对和重新激活任务保留", () => {
    const { state } = fixture();
    state.tasks = [media("finished", "completed"), media("cancelled", "cancelled", { submissionState: "not-submitted" }), media("uncertain", "cancelled", { submissionState: "submitted", remoteId: "remote" }), media("running", "running")];
    const sessions: AssistantOverview[] = [
        { id: "finished", status: "completed", goal: "制作完成", waiting: [], updatedAt: at },
        { id: "review", status: "completed", goal: "仍待确认", waiting: [], approval: { action: "assets.adopt", message: "请核对" }, updatedAt: at },
        { id: "waiting", status: "completed", goal: "等待产物", waiting: [{ kind: "image", id: "pending" }], updatedAt: at },
        { id: "in-flight", status: "complete", goal: "尚有未结束操作", waiting: [], hasPendingWork: true, updatedAt: at },
    ];
    const jobs = [training("finished", "completed"), training("review", "review")];
    const tasks = collectCenterTasks(state, jobs, sessions);
    assert.deepEqual(tasks.filter(canClearCenterTask).map(task => task.key).sort(), ["assistant:finished", "media:cancelled", "media:finished", "training:finished"]);
    assert.equal(tasks.find(task => task.key === "assistant:in-flight")!.status, "待核对");
    assert.equal(tasks.find(task => task.key === "assistant:review")!.status, "待确认");
    assert.ok(filterCenterTasks(tasks, "done", "").every(canClearCenterTask));
    const partition = partitionCenterTasks(tasks, tasks.map(task => task.key));
    assert.deepEqual(partition.cleared.map(task => task.key).sort(), ["assistant:finished", "media:cancelled", "media:finished", "training:finished"]);
    for (const key of ["assistant:review", "assistant:waiting", "assistant:in-flight", "training:review", "media:uncertain", "media:running"])
        assert.ok(partition.current.some(task => task.key === key), key);
    assert.equal(state.tasks.length, 4);
    assert.equal(jobs.length, 2);
});
test("待重新验证的已完成研究不清理，旧review记录也不会被当作完成", () => {
    const { state } = fixture();
    const report = { round: 1, skillVersion: "0.1.0", structure: "passed" as const, behavior: "passed" as const, cases: [], summary: "", createdAt: at };
    const current = { ...training("current", "completed"), skillId: "style", reports: [report] };
    const historicalReview = { ...training("old-review", "review"), skillId: "style", reports: [report] };
    const skill = { id: "style", version: "0.1.1", sourceJobId: current.id, quality: { structure: "passed", behavior: "unverified", human: "pending", coverage: "partial" } } as SkillRecord;
    const tasks = collectCenterTasks(state, [current, historicalReview], [], [skill]);
    assert.equal(tasks.find(task => task.source.id === current.id)!.group, "attention");
    assert.equal(tasks.find(task => task.source.id === historicalReview.id)!.group, "attention");
    assert.ok(tasks.every(task => !canClearCenterTask(task)));
});
test("任务中心只渲染当前页，参数与次要操作默认折叠", () => {
    const { state } = fixture();
    state.tasks = Array.from({ length: 21 }, (_, index) => media(`visible-${index}`, "queued"));
    const markup = renderToStaticMarkup(React.createElement(TaskCenterList, { data: { jobs: [] } as unknown as Bootstrap, state, sessions: [], busy: "", run: async (_name, operation) => operation(), onOpenJob() { }, onOpenProject() { } }));
    assert.equal((markup.match(/<article class="task-center-row /g) || []).length, 20);
    assert.match(markup, /aria-label="任务分页"/);
    assert.match(markup, /第 1 \/ 2 页 · 每页 20 项/);
    assert.match(markup, /<details class="task-center-more"><summary>更多操作/);
    assert.match(markup, /<details class="task-center-details"><summary>任务详情/);
    assert.doesNotMatch(markup, /<details[^>]*\bopen/);
});
test("新版对话或历史调用遇旧后台时提示完整重启，其他错误原样保留", () => {
    for (const action of ["conversations.list", "conversations.create", "taskHistory.list", "taskHistory.archive"]) {
        const message = productionErrorMessage(new Error(`Error invoking remote method 'studio:call': Error: 不支持的制作操作：${action}`));
        assert.equal(message, "工作台已更新，请保存修改后完全退出并重新打开，让对话和历史功能生效。");
    }
    for (const message of ["网络连接已断开", "不支持的制作操作：assets.create", "项目不存在"])
        assert.equal(productionErrorMessage(new Error(message)), message);
});
test('白模任务中心展示制作状态和恢复入口，不把渲染预览称为已生成视频', async () => {
    const { framePrevisCenterTasks } = await import('../src/shared/task-center-state');
    const { state } = fixture();
    const task = { id: 'white', projectId: 'first', programId: 'program', segmentId: 'segment', revision: 2, status: 'rendering' as const, phase: '正在渲染第 12 帧', createdAt: at, updatedAt: at };
    const render = (patch: Partial<import('../src/shared/task-center-state').PrevisCenterSource> = {}) => renderToStaticMarkup(React.createElement(CenterTaskRow, { task: framePrevisCenterTasks([{ ...task, ...patch }], state.projects)[0], projectOptions: state.projects, busy: false, act: async () => undefined, onOpenJob() { }, onOpenProject() { } }));
    const running = render();
    assert.match(running, /制作方案 · 白模/);
    assert.match(running, /渲染白模中/);
    assert.match(running, /正在渲染第 12 帧/);
    assert.match(running, /停止白模制作/);
    assert.doesNotMatch(running, /生成本段视频|查询原任务|按当前风格重试/);
    const review = render({ status: 'review' });
    assert.match(review, /待核对与采用/);
    assert.match(review, /查看白模/);
    assert.doesNotMatch(review, /已采用|继续白模任务|停止白模制作/);
    const failed = render({ status: 'failed', error: '模型编制失败，已保留工程' });
    assert.match(failed, /模型编制失败，已保留工程/);
    assert.match(failed, /继续白模任务/);
    const completed = framePrevisCenterTasks([{ ...task, status: 'completed', adoptedProgramId: 'adopted' }], state.projects)[0];
    assert.equal(completed.group, 'done');
    assert.equal(canClearCenterTask(completed), true);
});
