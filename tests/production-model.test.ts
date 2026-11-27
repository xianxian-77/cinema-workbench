import { test } from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { createCore, type SecretStore } from "../src/main/core/index";
import { providerProbe, type Runner, type RuntimePaths } from "../src/main/core/model";
import type { NewJob, ProviderTestResult, SkillRecord, TrainingJob } from "../src/shared/types";

const skillText = "---\nname: boundary-skill\ndescription: 根据给定资料生成明确的执行清单。\n---\n\n接收用户提供的目标和资料，先区分事实与缺口，再输出具体可执行步骤及来源。缺少输入时准确说明，不编造执行结果。\n";
const runtime: RuntimePaths = { codex: "", python: process.execPath, ffmpeg: "/usr/bin/false", ffprobe: "/usr/bin/false", ytdlp: "/usr/bin/false" };

async function fixture(directory: string, run?: Runner, codex = "") {
  let key: string | undefined;
  const secrets: SecretStore = { get: async () => key, set: async (value) => { key = value; return "session"; }, status: () => key ? "session" : "none" };
  const core = await createCore({ dataDir: path.join(directory, "data"), resourcesDir: directory, runtime: { ...runtime, codex }, secrets, emit: () => {}, prepareSources: async () => [], runnerFactory: run ? () => run : undefined });
  await core.call("settings.save", { author: "测试成员", workspacePath: path.join(directory, "workspace"), provider: { baseUrl: "https://example.test/v1", model: "fixture-model", apiKey: "fixture-only-key" } });
  return core;
}

test("production JSON calls isolate configuration, disable native tools, and start a fresh thread while tool probes retain file writes", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "studio-production-model-"));
  const executable = path.join(directory, "bundled-codex.cjs");
  const recordFile = path.join(directory, "invocations.jsonl");
  const script = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(recordFile)}, JSON.stringify({ args, config: process.env.CODEX_HOME || "" }) + "\\n");
let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", chunk => { input += chunk; });
process.stdin.on("end", () => {
  const probe = input.match(/创建 (probe-[a-z0-9-]+\\.txt)，文件内容必须恰好为 ([a-z0-9-]+)/);
  if (probe) fs.writeFileSync(path.join(args[args.indexOf("--cd") + 1], probe[1]), probe[2]);
  for (const event of [
    { type: "thread.started", thread_id: "fixture-production-thread" },
    { type: "item.completed", item: { id: "result", type: "agent_message", text: '{"title":"隔离创作结果"}' } },
    { type: "turn.completed", usage: { input_tokens: 3, cached_input_tokens: 0, output_tokens: 2 } }
  ]) process.stdout.write(JSON.stringify(event) + "\\n");
});

`;
  await fs.writeFile(executable, script, { mode: 0o700 });
  const originalConfig = process.env.CODEX_HOME;
  const core = await fixture(directory, undefined, executable);
  try {
    const project = path.join(directory, "project");
    const schema = { type: "object", additionalProperties: false, required: ["title"], properties: { title: { type: "string" } } };
    assert.equal((await core.runProduction(project, "生成剧本", schema)).usageTokens, 5);
    await core.runProduction(project, "分析剧本", schema);
    await core.runConversation(project, "继续本项目", schema);
    const probe = await providerProbe("tools", core.settings().provider, "fixture-only-key", { ...runtime, codex: executable }, path.join(directory, "probe"));
    assert.equal(probe.passed, true, probe.detail);
    const invocations = (await fs.readFile(recordFile, "utf8")).trim().split("\n").map((line) => JSON.parse(line) as { args: string[]; config: string });
    assert.equal(invocations.length, 4);
    for (const invocation of invocations.slice(0, 2)) {
      assert.equal(invocation.config, path.join(directory, "data/production-runtime/codex"));
      assert.ok(invocation.args.includes("read-only"));
      assert.ok(invocation.args.includes("--output-schema"));
      assert.ok(!invocation.args.includes("resume"));
      for (const feature of ["shell_tool", "unified_exec", "apps", "plugins", "multi_agent", "browser_use", "computer_use", "in_app_browser", "image_generation", "view_image"]) assert.ok(invocation.args.includes(`features.${feature}=false`), feature);
      assert.ok(invocation.args.includes("features.skip_host_skill_discovery=true"));
    }
    assert.equal(invocations[2].config, path.join(directory, "data/assistant-runtime/codex"));
    assert.ok(invocations[3].args.includes("workspace-write"));
    assert.ok(!invocations[3].args.includes("features.shell_tool=false"));
    assert.equal(invocations[3].config, path.join(directory, 'probe/.studio/codex'));
    assert.equal(process.env.CODEX_HOME, originalConfig);
    core.close();
    const afterClose = path.join(directory, "after-close");
    await assert.rejects(core.runProduction(afterClose, "生成剧本", schema), /应用正在退出/);
    await assert.rejects(fs.stat(afterClose), { code: "ENOENT" });
  } finally { core.close(); await fs.rm(directory, { recursive: true, force: true }); }
});

test("provider probe explains unreachable model endpoints", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "studio-provider-probe-"));
  try {
    const result = await providerProbe("text", {baseUrl: "http://127.0.0.1:1/v1", model: "fixture-model", hasKey: true}, "fixture-only-key", runtime, directory);
    assert.equal(result.passed, false);
    assert.match(result.detail, /无法连接模型接口|请求模型接口/);
    assert.match(result.detail, /127\.0\.0\.1:1/);
  } finally { await fs.rm(directory, {recursive: true, force: true}); }
});

test("generation probe uses isolated read-only Codex with a fresh minimal request", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "studio-generation-probe-"));
  const executable = path.join(directory, "codex.cjs");
  const recordFile = path.join(directory, "request.json");
  await fs.writeFile(executable, `#!/usr/bin/env node
const fs = require('node:fs');
let input = '';
process.stdin.on('data', chunk => input += chunk);
process.stdin.on('end', () => {
  fs.writeFileSync(${JSON.stringify(recordFile)}, JSON.stringify({args: process.argv.slice(2), home: process.env.CODEX_HOME, input}));
  process.stdout.write(JSON.stringify({type: 'item.completed', item: {id: 'result', type: 'agent_message', text: 'STUDIO_OK'}}) + '\\n');
  process.stdout.write(JSON.stringify({type: 'turn.completed', usage: {input_tokens: 1, output_tokens: 1}}) + '\\n');
});
`, {mode: 0o700});
  const core = await fixture(directory, undefined, executable);
  try {
    const result = await core.call('provider.test', {kind: 'generation'}) as ProviderTestResult;
    assert.equal(result.passed, true, result.detail);
    assert.match(result.detail, /仅验证最小文字请求/);
    const request = JSON.parse(await fs.readFile(recordFile, 'utf8')) as {args: string[]; home: string; input: string};
    assert.equal(request.input, 'Respond with exactly STUDIO_OK');
    assert.ok(request.home.startsWith(path.join(directory, 'data/probes/')));
    assert.equal(path.basename(request.home), 'codex');
    assert.ok(request.args.includes('read-only'));
    assert.ok(!request.args.includes('resume'));
    assert.ok(!request.args.includes('--output-schema'));
    for (const feature of ['shell_tool', 'unified_exec', 'apps', 'plugins', 'multi_agent', 'browser_use', 'computer_use', 'in_app_browser', 'image_generation', 'view_image']) assert.ok(request.args.includes(`features.${feature}=false`), feature);
    assert.ok(request.args.includes('features.skip_host_skill_discovery=true'));
    await assert.rejects(core.call('provider.test', {kind: 'unsupported'} as never), /测试类型无效/);
  } finally {core.close(); await fs.rm(directory, {recursive: true, force: true});}
});

test("generation probe timeout distinguishes model preparation from Dreamina and preserves cancellation", async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "studio-generation-timeout-"));
  const executable = path.join(directory, 'waiting-codex.cjs');
  await fs.writeFile(executable, '#!/usr/bin/env node\nsetInterval(() => {}, 1000);\n', {mode: 0o700});
  const deadline = new AbortController();
  const originalTimeout = AbortSignal.timeout.bind(AbortSignal);
  const timeout = t.mock.method(AbortSignal, 'timeout', (ms: number) => ms === 90000 ? deadline.signal : originalTimeout(ms));
  const profile = {baseUrl: 'https://example.test/v1', model: 'fixture-model', hasKey: true};
  const timer = setTimeout(() => deadline.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError')), 100);
  try {
    const result = await providerProbe('generation', profile, 'fixture-only-key', {...runtime, codex: executable}, directory);
    assert.equal(result.passed, false);
    assert.match(result.detail, /超过 90 秒/);
    assert.match(result.detail, /尚未涉及图片或即梦提交/);
    assert.doesNotMatch(result.detail, /The operation was aborted|fixture-only-key/);
    timeout.mock.restore();
    const canceled = new AbortController();
    const reason = new Error('用户已停止测试');
    canceled.abort(reason);
    await assert.rejects(providerProbe('generation', profile, 'fixture-only-key', {...runtime, codex: executable}, directory, {signal: canceled.signal, throwOnFailure: true}), error => error === reason);
  } finally {clearTimeout(timer); timeout.mock.restore(); await fs.rm(directory, {recursive: true, force: true});}
});

test("generation probe translates stream inactivity without exposing credentials", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "studio-generation-idle-"));
  const executable = path.join(directory, 'idle-codex.cjs');
  const failure = {type: 'turn.failed', error: {message: 'stream disconnected before completion: idle timeout waiting for SSE fixture-only-key'}};
  await fs.writeFile(executable, `#!/usr/bin/env node\nprocess.stdin.resume();\nprocess.stdin.on('end', () => process.stdout.write(${JSON.stringify(JSON.stringify(failure) + '\n')}));\n`, {mode: 0o700});
  try {
    const result = await providerProbe('generation', {baseUrl: 'https://example.test/v1', model: 'fixture-model', hasKey: true}, 'fixture-only-key', {...runtime, codex: executable}, directory);
    assert.equal(result.passed, false);
    assert.match(result.detail, /等待模型流式响应超时/);
    assert.match(result.detail, /尚未涉及图片或即梦提交/);
    assert.doesNotMatch(result.detail, /fixture-only-key/);
  } finally {await fs.rm(directory, {recursive: true, force: true});}
});

test("training and skill trials keep writable runner requests after a production call", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "studio-production-write-"));
  const trainingRequests: string[] = [];
  const promptPlannerRequests: string[] = [];
  const run: Runner = async (input) => {
    if (input.prompt === "生成剧本 JSON") {
      assert.equal(input.readOnly, true);
      return { text: "{}", usageTokens: 1 };
    }
    if (input.readOnly) {
      assert.ok(input.schema);
      assert.equal(input.restartConversation, true);
      assert.ok(input.conversationConfigDirectory?.endsWith("trial-prompt-runtime/codex"));
      promptPlannerRequests.push(input.prompt);
      return { text: JSON.stringify({ prompt: "保存一个自动生成结果" }), usageTokens: 2 };
    }
    assert.equal(input.readOnly, undefined);
    assert.equal(input.conversationConfigDirectory, undefined);
    assert.equal(input.restartConversation, undefined);
    trainingRequests.push(input.prompt);
    if (input.prompt.startsWith("你是 Skill Studio")) {
      await fs.writeFile(path.join(input.directory, "output/boundary-skill/SKILL.md"), skillText);
    } else if (input.schema) {
      const cases = JSON.parse(await fs.readFile(path.join(input.directory, "results.json"), "utf8")) as { name: string }[];
      return { text: JSON.stringify({ cases: cases.map((item) => ({ name: item.name, passed: true, detail: "已保存实际结果" })), summary: "通过" }), usageTokens: 1 };
    } else {
      await fs.writeFile(path.join(input.directory, "result.md"), "已根据资料输出实际清单。");
    }
    return { text: "已保存产物", usageTokens: 1 };
  };
  const core = await fixture(directory, run);
  try {
    await core.runProduction(path.join(directory, "project"), "生成剧本 JSON", {});
    const request: NewJob = { title: "权限边界技能", slug: "boundary-skill", template: "general", goal: "根据资料输出执行清单", sources: [], tests: ["根据资料生成清单", "说明缺失的输入"], maxRounds: 1, videoOptions: { startSeconds: 0, intervalSeconds: 30, maxFrames: 12, continuous: false } };
    const created = await core.call("jobs.create", request) as TrainingJob;
    let job = created;
    for (let count = 0; count < 300 && ["queued", "running"].includes(job.status); count++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      job = await core.call("jobs.get", { id: created.id }) as TrainingJob;
    }
    assert.equal(job.status, "review");
    assert.equal(job.reports[0].behavior, "passed");
    const skill = (await core.call("skills.get", { id: job.skillId }) as { skill: SkillRecord }).skill;
    assert.equal(await fs.readFile(path.join(skill.root, "SKILL.md"), "utf8"), skillText);
    await core.call("skills.tryPrompt", { id: skill.id, brief: "厨房水槽下方的低机位微观追逐镜头", visualMode: "giant-architecture" });
    assert.match(promptPlannerRequests.at(-1) || "", /用户分镜描述：厨房水槽下方的低机位微观追逐镜头/);
    assert.match(promptPlannerRequests.at(-1) || "", /文件：SKILL\.md/);
    assert.match(promptPlannerRequests.at(-1) || "", /根据给定资料生成明确的执行清单/);
    assert.match(promptPlannerRequests.at(-1) || "", /不套固定比例/);
    const trial = await core.call("skills.try", { id: skill.id }) as { root: string; prompt: string; files: { path: string }[] };
    assert.equal(trial.prompt, "保存一个自动生成结果");
    assert.ok(trial.files.some((file) => file.path === "result.md"));
    assert.equal(await fs.readFile(path.join(trial.root, "result.md"), "utf8"), "已根据资料输出实际清单。");
    assert.equal(trainingRequests.length, 5);
  } finally { core.close(); await fs.rm(directory, { recursive: true, force: true }); }
});
