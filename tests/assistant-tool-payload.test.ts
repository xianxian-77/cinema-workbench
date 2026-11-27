/**
 * 阶段裁剪后的工具载荷在真实调度器里的行为。
 *
 * 这份测试证明三件事：
 *
 *   1. 模型接口侧收到的是**按阶段裁剪后**的原生函数列表，不是全量 107 个；
 *   2. 阶段之外的工具**仍然可达**：模型调用 `tools.describe` 取回参数结构后，
 *      下一轮该工具就带着完整参数结构出现在原生函数列表里，
 *      并且可以被真正执行；
 *   3. 裁掉的工具不会因为「不在载荷里」而变成不存在——
 *      手册里仍列得出手册，模型因此知道它存在。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../src/main/core/store";
import { createWorkbenchAssistant } from "../src/main/production/assistant";
import { describeToolName } from "../src/main/production/assistant-tool-payload";
import type { AssistantToolResult, AssistantWait } from "../src/main/production/assistant-tools";
import type { ProductionRuntime } from "../src/main/production/contracts";
import type { ProductionProject, WechatReply } from "../src/shared/production-types";
function tool(action: string, input: Record<string, unknown> = {}) {
    return { text: JSON.stringify({ kind: "tool", action, input: JSON.stringify(input), message: "", attachments: "none" }) };
}
function response(message: string) {
    return { text: JSON.stringify({ kind: "reply", action: "", input: "{}", message, attachments: "none" }) };
}
async function fixture() {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "studio-payload-"));
    const store = new Store(directory);
    const project = {
        id: "project-1", title: "载荷项目", script: "小��走进厨房。",
        assets: [], shots: [], references: [], timeline: [], aspectRatio: "16:9",
    } as unknown as ProductionProject;
    store.put("project", project.id, project);
    const calls: Array<{
        action: string;
        input: Record<string, unknown>;
    }> = [];
    const payloads: Array<Array<{
        name: string;
        input: unknown;
    }>> = [];
    const guides: string[] = [];
    const decisions: Array<{
        text: string;
    }> = [];
    let counter = 0;
    const runtime = {
        store, root: directory, projectRoot: () => directory,
        options: {
            dataDir: directory, emit() { },
            core: {
                runConversation: async (_directory: string, _prompt: string, _schema: unknown, options?: {
                    workbenchTools?: Array<{
                        name: string;
                        input: unknown;
                    }>;
                    workbenchGuide?: string;
                }) => {
                    payloads.push(options?.workbenchTools || []);
                    guides.push(options?.workbenchGuide || "");
                    const next = decisions.shift();
                    assert.ok(next, "模型调用次数超出预期");
                    return next;
                },
                call: async () => ({ id: "job-1", status: "completed" }),
            },
        },
        timestamp: () => new Date().toISOString(),
        uid: () => `generated-${++counter}`,
        getProject: (id: unknown) => { assert.equal(id, project.id); return project; },
        getTask: () => { throw new Error("没有任务"); },
        isClosed: () => false, closeStoreWhenIdle() { },
        getWechat: () => ({ sendTo: async (_sender: string, _value: WechatReply) => { } }),
        resolveAsset: async (_projectId: string, file: string) => ({ filename: path.join(directory, file), root: directory }),
    } as unknown as ProductionRuntime;
    // 工具目录故意包含一个「阶段外」的工具：projects.update 不在 setup 阶段的常用清单里，
    // 但它必须能通过 tools.describe 展开并真正执行。
    // 工具目录故意包含一个「阶段外」的工具：shots.update 属于制作阶段，
    // 不在 setup 阶段的常用清单里，但必须能通过 tools.describe 展开并真正执行。
    const actions = ["projects.get", "shots.update", "execution.plan", "execution.control", "approval.respond"];
    const schemas: Record<string, unknown> = {
        "projects.get": { type: "object", properties: { scope: { type: "string" } }, required: ["scope"] },
        "shots.update": { type: "object", properties: { shotId: { type: "string" }, title: { type: "string" } }, required: ["shotId"] },
        "execution.plan": { type: "object", properties: { revision: { type: "integer" } }, required: ["revision"] },
        "execution.control": { type: "object", properties: { mode: { type: "string" } }, required: ["mode"] },
        "approval.respond": { type: "object", properties: { decision: { type: "string" } }, required: ["decision"] },
    };
    const tools = {
        catalogue: actions.map((name) => ({ name, description: `${name} 的用途`, input: schemas[name], mutates: name === "shots.update", approval: false })),
        isMutation: (action: string) => action === "projects.update",
        requiresApproval: () => false,
        approvalVersion: async () => "stable-version",
        context: async () => ({ project, projects: [{ id: project.id, title: project.title }] }),
        waitStatus: async (_waits: AssistantWait[]) => ({ pending: false, value: [] }),
        validate: async (action: string, input: Record<string, unknown>) => {
            if (action === describeToolName)
                return input;
            return { ...input, projectId: project.id };
        },
        execute: async (action: string, input: Record<string, unknown>): Promise<AssistantToolResult> => {
            calls.push({ action, input });
            return { value: { id: "result-1", action }, projectId: project.id };
        },
    } as unknown as Parameters<typeof createWorkbenchAssistant>[1];
    const assistant = createWorkbenchAssistant(runtime, tools);
    return {
        directory, store, project, calls, payloads, guides, decisions,
        assistant,
        async cleanup() { assistant.close(); store.close(); await fs.rm(directory, { recursive: true, force: true }); },
    };
}
test("模型接口侧收到的是按阶段裁剪后的原生函数列表，不是全量目录", async () => {
    const f = await fixture();
    try {
        f.decisions.push(response("好的。"));
        await f.assistant.handle({ senderId: "owner", text: "建立一个新的短片项目" });
        await new Promise((resolve) => setImmediate(resolve));
        const payload = f.payloads.at(-1)!;
        assert.ok(payload.length > 0, "必须下发原生函数");
        // 载荷里一定包含展开入口。
        assert.ok(payload.some((tool) => tool.name === describeToolName), "载荷里必须有 tools.describe");
        // 阶段内工具在载荷里。
        for (const name of ["projects.get", "execution.plan", "execution.control", "approval.respond"]) {
            assert.ok(payload.some((tool) => tool.name === name), `阶段内工具 ${name} 缺失`);
        }
        // 阶段外的工具不在载荷里，但**列在手册里**，模型因此知道它存在。
        assert.ok(!payload.some((tool) => tool.name === "shots.update"), "阶段外的工具不应出现在本轮载荷里");
        const guide = f.guides.at(-1)!;
        assert.match(guide, /tools\.describe/);
        assert.ok(guide.includes("shots.update"), "阶段外的工具必须仍然列在手册里");
    }
    finally {
        await f.cleanup();
    }
});
test("阶段之外的工具通过 tools.describe 展开后，下一轮就能真正调用", async () => {
    const f = await fixture();
    try {
        // 第一轮：模型发现 shots.update 不在原生函数里，先展开。
        f.decisions.push(tool(describeToolName, { name: "shots.update" }));
        // 第二轮：展开后直接调用。
        f.decisions.push(tool("shots.update", { shotId: "shot-1", title: "改过的标题" }));
        f.decisions.push(response("已改名。"));
        await f.assistant.handle({ senderId: "owner", text: "把第 1 镜的标题改一下" });
        await new Promise((resolve) => setImmediate(resolve));
        // 工具确实被执行了。
        assert.ok(f.calls.some((call) => call.action === "shots.update"), "展开后的工具必须能真正执行");
        // 展开后那一轮的载荷里带着完整参数结构。
        const withSchema = f.payloads.find((payload) => payload.some((tool) => tool.name === "shots.update" && tool.input && Object.keys(tool.input as object).length > 0));
        assert.ok(withSchema, "展开后 shots.update 必须带完整参数结构进入原生函数列表");
        // 手册依然声明阶段外工具可用。
        assert.match(f.guides.at(-1)!, /仍然可用/);
    }
    finally {
        await f.cleanup();
    }
});
test("tools.describe 不带 name 时返回完整工具目录，不改动项目状态", async () => {
    const f = await fixture();
    try {
        f.decisions.push(tool(describeToolName, {}));
        f.decisions.push(response("已查看工具目录。"));
        await f.assistant.handle({ senderId: "owner", text: "看看有哪些工具" });
        await new Promise((resolve) => setImmediate(resolve));
        // 查询目录不产生任何业务写入。
        assert.equal(f.calls.filter((call) => call.action !== describeToolName).length, 0, "查询目录不应执行其他工具");
        const session = f.store.list<any>("assistant-session")[0];
        const entry = session?.history?.find((item: {
            role: string;
            text: string;
        }) => item.role === "tool" && item.text.includes(describeToolName));
        assert.ok(entry, "工具目录的查询结果必须进入历史");
        assert.match(entry.text, /shots\.update/, "目录里必须包含阶段外的工具");
    }
    finally {
        await f.cleanup();
    }
});
