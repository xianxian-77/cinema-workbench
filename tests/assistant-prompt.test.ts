import { test } from "node:test";
import assert from "node:assert/strict";
import { assistantPromptBudgets, buildAssistantPrompt, buildRecoveryPrompt, type PromptSession } from "../src/main/production/assistant-prompt";
function session(): PromptSession {
    return {
        goal: "继续完成短片的影视资产与可验收草稿", projectId: "current-project",
        input: { text: "只修复小猫侧脸，保留已经完成的镜头" },
        history: [], dirtyProjects: [], dirtySkills: [], dirtyTrials: [], auditedErrors: [], images: [],
    };
}
function section(prompt: string, label: string): any {
    const line = prompt.split("\n").find((entry) => entry.startsWith(`${label}：`));
    assert.ok(line, `Missing ${label}`);
    return JSON.parse(line.slice(label.length + 1));
}
function largeContext() {
    const completed = Array.from({ length: 80 }, (_entry, index) => ({
        id: `completed-${index}`, projectId: "current-project", targetId: `shot-${index}`, kind: "video", status: "completed",
        error: "", prompt: "旧的完整提示词".repeat(1000),
    }));
    return {
        projects: Array.from({ length: 100 }, (_entry, index) => ({ id: `other-project-${index}`, title: `其他短片-${index}`, brief: "其他项目完整剧本".repeat(5000) })),
        skills: Array.from({ length: 50 }, (_entry, index) => ({ id: `skill-${index}`, title: `风格-${index}`, version: "1.0", description: "其他技能正文".repeat(5000) })),
        jobs: Array.from({ length: 50 }, (_entry, index) => ({ id: `job-${index}`, title: `研究-${index}`, status: "review", reports: ["完整研究报告".repeat(5000)] })),
        currentProject: {
            id: "current-project", title: "厨房里的小猫", aspectRatio: "16:9", script: { length: 30000, excerpt: "当前剧本".repeat(5000) },
            assets: Array.from({ length: 30 }, (_entry, index) => ({ id: `asset-${index}`, name: `角色-${index}`, prompt: "完整资产提示词".repeat(1000), adoptedRevisionId: `revision-${index}` })),
            shots: Array.from({ length: 30 }, (_entry, index) => ({ id: `shot-${index}`, order: index + 1, prompt: "完整镜头提示词".repeat(1000), stale: index === 0 })),
            tasks: completed.slice(0, 20),
        },
        tasks: [...completed, { id: "active-video", projectId: "current-project", targetId: "shot-new", kind: "video", status: "running", progress: 42 },
            { id: "failed-image", projectId: "current-project", targetId: "asset-0", kind: "image", status: "failed", error: "图片服务配额不足" }],
        capabilities: { imageConfigured: true, imageConnection: "未实测，不能用收费生成测试连接", videoConnection: "视频服务离线", workflow: ["script", "assets", "shots", "video", "edit"] },
    };
}
test("small project fixtures keep their existing project key and readable current content", () => {
    const current = session();
    const prompt = buildAssistantPrompt(current, {
        projects: [{ id: "current-project", title: "厨房短片" }, { id: "another-project", title: "另一部短片" }],
        project: { id: "current-project", title: "厨房短片", script: "小猫走进厨房，停下来望向窗外。" },
    }, []);
    const state = section(prompt, "真实工作台状态摘要");
    assert.equal(state.project.id, "current-project");
    assert.equal(state.project.script, "小猫走进厨房，停下来望向窗外。");
    assert.equal(state.currentProject, undefined);
    assert.deepEqual(state.projects.map((project: {
        id: string;
    }) => project.id), ["current-project", "another-project"]);
    assert.match(state.detailTools, /projects\.get/);
    assert.match(prompt, /用户长期目标：继续完成短片的影视资产与可验收草稿/);
    assert.match(prompt, /用户本轮最新要求：只修复小猫侧脸，保留已经完成的镜头/);
});
test("resume control is not requested again after the current user turn was handled", () => {
    const current = session();
    current.input = { text: "继续自动制作" };
    current.humanTurn = 3;
    current.handledControlTurn = 3;
    const prompt = buildAssistantPrompt(current, {}, []);
    assert.match(prompt, /继续指令已处理/);
    assert.doesNotMatch(prompt, /继续、暂停、停止、重试先用 execution\.control/);
    current.humanTurn = 4;
    assert.match(buildAssistantPrompt(current, {}, []), /继续、暂停、停止、重试先用 execution\.control/);
});
test("large workspace navigation cannot crowd current project active tasks failures or capabilities out of any planning prompt", () => {
    const current = session();
    const context = largeContext();
    for (const continuing of [false, true]) {
        const prompt = buildAssistantPrompt(current, context, [{ id: "asset-0", name: "小猫" }], continuing);
        const state = section(prompt, "真实工作台状态摘要");
        assert.equal(state.currentProject.id, "current-project");
        assert.equal(state.currentProject.title, "厨房里的小猫");
        assert.ok(state.tasks.some((task: {
            id: string;
            status: string;
        }) => task.id === "active-video" && task.status === "running"));
        assert.ok(state.tasks.some((task: {
            id: string;
            error: string;
        }) => task.id === "failed-image" && task.error === "图片服务配额不足"));
        assert.equal(state.capabilities.videoConnection, "视频服务离线");
        assert.equal(state.taskCounts.total, 82);
        assert.equal(state.taskCounts.byStatus.completed, 80);
        assert.equal(state.navigationCounts.projects, 100);
        assert.equal(state.projects[0].id, "other-project-0");
        assert.ok(!prompt.includes("其他项目完整剧本"));
        assert.ok(!prompt.includes("完整研究报告"));
        assert.ok(prompt.length <= assistantPromptBudgets[continuing ? "continuing" : "initial"] + current.goal.length + current.input!.text.length);
    }
});
test("current project digest keeps script skill and asset list so the model can understand the project in one read", () => {
    const current = session();
    const context = largeContext();
    context.currentProject = {
        ...context.currentProject,
        script: { length: 30000, excerpt: "厨房里的小猫偷吃土豆" },
        skill: { id: "skill-1", version: "1.0.0", hash: "hash-1" },
        brief: "一只猫和一颗土豆争夺厨房",
        styleGoal: "安静的生活喜剧",
    } as unknown as typeof context.currentProject;
    for (const continuing of [false, true]) {
        const prompt = buildAssistantPrompt(current, context, [], continuing);
        const state = section(prompt, "真实工作台状态摘要");
        const project = state.currentProject;
        // 项目身份字段不能因为预算紧张被整块丢掉。
        assert.equal(project.id, "current-project");
        assert.equal(project.title, "厨房里的小猫");
        assert.ok(project.script, "剧本摘要必须可见");
        assert.match(String(project.script.excerpt || ""), /偷吃土豆/);
        assert.deepEqual(project.skill, { id: "skill-1", version: "1.0.0", hash: "hash-1" });
        assert.match(String(project.brief || ""), /争夺厨房/);
        // 资产与镜头清单必须可见，并给出真实数量。
        assert.ok(Array.isArray(project.assets) && project.assets.length > 0, "资产清单必须可见");
        assert.ok(Array.isArray(project.shots) && project.shots.length > 0, "镜头清单必须可见");
        assert.equal(project.assetCount, 30);
        assert.equal(project.shotCount, 30);
        assert.equal(project.assets[0].id, "asset-0");
        assert.equal(project.shots[0].id, "shot-0");
        assert.ok(prompt.length <= assistantPromptBudgets[continuing ? "continuing" : "initial"] + current.goal.length + current.input!.text.length);
    }
});
test("execution carries only recent operations and the current plan while preserving the latest results", () => {
    const current = session();
    current.execution = {
        objective: current.goal, revision: 12, needsReplan: true,
        steps: [{ title: "修复小猫侧脸", status: "in_progress" }, { title: "核验当前候选图", status: "pending" }],
        operations: Array.from({ length: 100 }, (_entry, index) => ({ action: `operation-${index}`, at: "2026-10-30T00:00:00Z", targetId: "asset-0" })),
    };
    current.history = Array.from({ length: 50 }, (_entry, index) => ({ role: "tool", text: JSON.stringify({ action: `history-${index}`, result: "完整历史产物".repeat(5000) }) }));
    current.history.push({ role: "tool", text: JSON.stringify({ action: "assets.generate", result: { taskId: "new-image", status: "completed" } }) });
    const prompt = buildAssistantPrompt(current, { project: { id: current.projectId } }, [], true);
    const execution = section(prompt, "执行记录");
    assert.equal(execution.revision, 12);
    assert.equal(execution.needsReplan, true);
    assert.equal(execution.steps[0].title, "修复小猫侧脸");
    assert.equal(execution.operations.length, 6);
    assert.equal(execution.operations[0].action, "operation-94");
    assert.equal(execution.operations.at(-1).action, "operation-99");
    assert.equal(execution.earlierOperations, 94);
    const history = section(prompt, "最近对话及实际操作结果");
    assert.ok(!prompt.includes('"action":"history-0"'));
    assert.equal(history.at(-1).value.result.taskId, "new-image");
    assert.equal(history.at(-1).value.result.status, "completed");
});
test("recovery retains unresolved audit failures current task evidence and the latest user requirement within its budget", () => {
    const current = session();
    current.auditedErrors = ["小猫侧脸母图仍缺少实际输出", "第 3 镜依赖的采用版本已变化"];
    current.dirtyProjects = [{ id: "current-project", scope: "assets", targetId: "asset-0", expectedOutput: true }];
    const prompt = buildRecoveryPrompt(current, largeContext(), [{ id: "asset-0", name: "小猫" }]);
    assert.deepEqual(section(prompt, "自检尚未解决的错误"), current.auditedErrors);
    assert.equal(section(prompt, "尚需检查").projects[0].targetId, "asset-0");
    const state = section(prompt, "真实工作台状态");
    assert.equal(state.currentProject.id, "current-project");
    assert.equal(state.tasks[0].id, "active-video");
    assert.equal(state.capabilities.videoConnection, "视频服务离线");
    assert.match(prompt, /只修复小猫侧脸，保留已经完成的镜头/);
    assert.ok(prompt.length <= assistantPromptBudgets.recovery + current.goal.length + current.input!.text.length);
});
test("恢复与继续保留最新风格要求、精确引用版本和文档材料，摘要仍受预算限制", () => {
    const current = session();
    current.planningRequest = {
        text: "只修红虫，写实风格、巨物、巨构美学",
        workspaceReference: { kind: 'asset', id: 'red-bug', revisionId: 'requested-version', label: '红虫第2版' },
        attachmentNotes: "已读取剧本：巨物厨房中的一次追逐。".repeat(2000),
    };
    current.input = { text: "继续" };
    current.attachments = ['/local/project/剧本.docx'];
    for (const prompt of [buildAssistantPrompt(current, largeContext(), []), buildAssistantPrompt(current, largeContext(), [], true), buildRecoveryPrompt(current, largeContext(), [])]) {
        assert.match(prompt, /只修红虫，写实风格、巨物、巨构美学/);
        assert.match(prompt, /"revisionId":"requested-version"/);
        assert.match(prompt, /"ref":"attachment:0"/);
        assert.match(prompt, /已读取剧本：巨物厨房/);
        assert.ok(prompt.length < assistantPromptBudgets.initial + current.goal.length + current.planningRequest.text.length);
    }
    const recovery = buildRecoveryPrompt(current, largeContext(), []);
    assert.ok(recovery.length <= assistantPromptBudgets.recovery + current.goal.length + current.planningRequest.text.length);
    current.input = { text: '改成雨夜，只检查场景' };
    current.candidateRequest = current.input;
    assert.match(buildRecoveryPrompt(current, {}, []), /用户本轮最新要求：改成雨夜，只检查场景/);
});
test('新的自然语言回复与原制作要求同时保留，并暴露本次审核凭据', () => {
    const current = session();
    current.planningRequest = { text: '完成资产并进行当前版本核验' };
    current.input = { text: '我看过了，这个版本可以，随后把未完成的部分做完' };
    current.humanTurn = 8;
    current.pending = { approvalId: 'approval-current', fingerprint: 'actual-fingerprint', humanTurn: 7, requestRevision: 4, version: 'version-current', action: 'assets.adoptAll', input: { projectId: 'current-project' }, message: '请核验当前版本' };
    for (const prompt of [buildAssistantPrompt(current, {}, []), buildRecoveryPrompt(current, {}, [])]) {
        assert.match(prompt, /用户本轮最新要求：完成资产并进行当前版本核验/);
        assert.match(prompt, /我看过了，这个版本可以，随后把未完成的部分做完/);
        for (const value of ['approval-current', 'actual-fingerprint', 'version-current', 'execution.control', 'approval.respond'])
            assert.ok(prompt.includes(value));
        assert.match(prompt, /"humanTurn":8/);
        assert.match(prompt, /"humanTurn":7/);
        assert.match(prompt, /"requestRevision":4/);
    }
});
test('未分类消息的原文完整存储，提示只带有界预览且所有可选标识可见', () => {
    const current = session();
    current.pendingRequests = Array.from({ length: 12 }, (_entry, index) => ({ id: `request-${index}-${'a'.repeat(28)}`, humanTurn: index, input: { text: `完整要求 ${index} ` + '不可丢失的长文本'.repeat(10000) } }));
    current.candidateRequestIds = [current.pendingRequests.at(-1)!.id];
    for (const [prompt, budget] of [[buildAssistantPrompt(current, largeContext(), []), assistantPromptBudgets.initial], [buildAssistantPrompt(current, largeContext(), [], true), assistantPromptBudgets.continuing], [buildRecoveryPrompt(current, largeContext(), []), assistantPromptBudgets.recovery]] as const) {
        for (const request of current.pendingRequests)
            assert.ok(prompt.includes(request.id));
        assert.ok(prompt.length <= budget + current.goal.length + current.input!.text.length, `${prompt.length} exceeds ${budget}`);
        assert.ok(prompt.includes('other-project-0'));
        assert.match(prompt, /resolvedRequestIds/);
    }
    assert.ok(current.pendingRequests.every(request => request.input.text.length > 70000));
});
test("workspace with no selected project retains navigation and active tasks for choosing the correct project", () => {
    const current = session();
    delete current.projectId;
    const prompt = buildAssistantPrompt(current, {
        projects: [{ id: "project-a", title: "厨房短片" }, { id: "project-b", title: "雨夜追车" }],
        archivedProjects: [{ id: "archived", title: "已归档短片", archivedAt: "2026-10-29" }],
        tasks: [{ id: "pending-task", projectId: "project-b", kind: "video", status: "running" }],
        capabilities: { videoConnection: "可以查询原任务" },
    }, []);
    const state = section(prompt, "真实工作台状态摘要");
    assert.equal(state.tasks[0].projectId, "project-b");
    assert.equal(state.projects[1].title, "雨夜追车");
    assert.equal(state.archivedProjects[0].id, "archived");
    assert.match(state.detailTools, /projects\.list\/select/);
});
test("prompt budgets apply to generated context while explicit user goals and requests remain intact", () => {
    const current = session();
    current.goal = "不能丢失的用户长期目标".repeat(3000);
    current.input!.text = "不能丢失的最新修改要求".repeat(3000);
    for (const [kind, prompt] of [
        ["initial", buildAssistantPrompt(current, largeContext(), [])],
        ["continuing", buildAssistantPrompt(current, largeContext(), [], true)],
        ["recovery", buildRecoveryPrompt(current, largeContext(), [])],
    ] as const) {
        assert.ok(prompt.includes(current.goal));
        assert.ok(prompt.includes(current.input!.text));
        assert.ok(prompt.length - current.goal.length - current.input!.text.length <= assistantPromptBudgets[kind]);
    }
});
test("saturated prompt sections remain within each round budget and keep every current plan step", () => {
    const current = session();
    current.execution = {
        objective: "当前项目目标".repeat(5000), revision: 5, needsReplan: false,
        steps: Array.from({ length: 12 }, (_entry, index) => ({ title: `步骤-${index}：${"具体执行要求".repeat(30)}`, status: index === 11 ? "in_progress" : "completed" })),
        operations: Array.from({ length: 40 }, (_entry, index) => ({ action: "assets.generate", at: "2026-10-30T00:00:00Z", targetId: `asset-${index}` })),
    };
    current.history = Array.from({ length: 30 }, (_entry, index) => ({ role: "tool", text: JSON.stringify({ action: `tool-${index}`, result: "很长的操作结果".repeat(10000) }) }));
    current.auditedErrors = Array.from({ length: 80 }, (_entry, index) => `尚未解决的错误-${index}：${"实际原因".repeat(1000)}`);
    current.dirtyProjects = Array.from({ length: 80 }, (_entry, index) => ({ id: `project-${index}`, scope: "assets", targetId: `asset-${index}` }));
    current.dirtySkills = Array.from({ length: 80 }, (_entry, index) => `skill-${index}`);
    current.dirtyTrials = Array.from({ length: 80 }, (_entry, index) => `trial-${index}`);
    current.attachments = Array.from({ length: 80 }, (_entry, index) => `/fixture/${"附件名称".repeat(80)}-${index}.txt`);
    current.input!.replyContext = { text: "引用正文".repeat(5000) } as NonNullable<PromptSession["input"]>["replyContext"];
    const namedAssets = Array.from({ length: 80 }, (_entry, index) => ({ id: `asset-${index}`, name: `角色-${index}${"身份设定".repeat(1000)}` }));
    for (const [kind, prompt] of [
        ["initial", buildAssistantPrompt(current, largeContext(), namedAssets)],
        ["continuing", buildAssistantPrompt(current, largeContext(), namedAssets, true)],
        ["recovery", buildRecoveryPrompt(current, largeContext(), namedAssets)],
    ] as const) {
        assert.ok(prompt.length - current.goal.length - current.input!.text.length <= assistantPromptBudgets[kind], `${kind}: ${prompt.length}`);
        const execution = section(prompt, "执行记录");
        assert.equal(execution.steps.length, 12, kind);
        assert.equal(execution.steps[11].status, "in_progress", kind);
        assert.ok(execution.operations.length > 0, kind);
        assert.match(execution.steps[11].title, /步骤-11/);
        const errors = section(prompt, "自检尚未解决的错误");
        assert.match(errors[0], /尚未解决的错误-0/);
    }
});
