import { test } from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { createRunner } from "../src/main/core/model";
import { assistantDecisionSchema } from "../src/main/production/assistant";

test("conversation runner invokes the configured bundled executable with isolated child configuration and no native execution tools", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "studio-codex-"));
  const executable = path.join(directory, "bundled-codex");
  const argsFile = path.join(directory, "args.txt");
  const configFile = path.join(directory, "config-home.txt");
  const isolatedDirectory = path.join(directory, "app-owned-config");
  const image = path.join(directory, "actual-preview.png");
  const events = [
    { type: "thread.started", thread_id: "fixture-thread" },
    { type: "item.completed", item: { id: "fixture", type: "agent_message", text: '{"kind":"reply","message":"已查看","action":"","input":"{}","attachments":"auto"}' } },
    { type: "turn.completed", usage: { input_tokens: 10, cached_input_tokens: 0, output_tokens: 5 } },
  ];
  const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
  const script = `#!/bin/sh\n/usr/bin/printf '%s\\n' "$@" > ${quote(argsFile)}\n/usr/bin/printf '%s' "$CODEX_HOME" > ${quote(configFile)}\n/bin/cat >/dev/null\n/usr/bin/printf '%s\\n' ${events.map((event) => quote(JSON.stringify(event))).join(" ")}\n`;
  await fs.writeFile(executable, script, { mode: 0o700 });
  await fs.writeFile(image, "fixture-preview");
  const originalConfig = process.env.CODEX_HOME;
  try {
    const runner = createRunner({ baseUrl: "https://example.test/v1", model: "gpt-6.1-terra", hasKey: true }, "fixture-only-key", { codex: executable, python: process.execPath, ffmpeg: "/usr/bin/false", ffprobe: "/usr/bin/false", ytdlp: "/usr/bin/false" });
    const result = await runner({ directory, prompt: "检查实际产物", schema: assistantDecisionSchema, images: [image], readOnly: true, conversationConfigDirectory: isolatedDirectory });
    assert.equal(result.usageTokens, 15);
    const args = await fs.readFile(argsFile, "utf8");
    assert.match(args, /gpt-6\.1-terra/);
    assert.match(args, /read-only/);
    for (const feature of ["shell_tool", "unified_exec", "apps", "plugins", "multi_agent", "browser_use", "computer_use", "in_app_browser", "image_generation", "view_image"]) assert.ok(args.includes(`features.${feature}=false`));
    assert.ok(args.includes(image));
    assert.ok(args.includes("--output-schema"));
    assert.ok(!args.includes("fixture-only-key"));
    assert.equal(await fs.readFile(configFile, "utf8"), isolatedDirectory);
    assert.equal(process.env.CODEX_HOME, originalConfig);
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
});

test("training runner blocks desktop application launch commands", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "studio-codex-desktop-"));
  const executable = path.join(directory, "bundled-codex");
  const script = `#!/usr/bin/env node
process.stdin.resume();
process.stdin.on("end", () => {
  for (const event of [
    { type: "thread.started", thread_id: "fixture-thread" },
    { type: "item.started", item: { id: "blocked", type: "command_execution", command: "/Applications/Blender.app/Contents/MacOS/Blender --background --python work/build.py" } }
  ]) process.stdout.write(JSON.stringify(event) + "\\n");
});

`;
  await fs.writeFile(executable, script, { mode: 0o700 });
  try {
    const runner = createRunner({ baseUrl: "https://example.test/v1", model: "fixture-model", hasKey: true }, "fixture-only-key", { codex: executable, python: process.execPath, ffmpeg: "/usr/bin/false", ffprobe: "/usr/bin/false", ytdlp: "/usr/bin/false" });
    await assert.rejects(runner({ directory, prompt: "生成训练结果" }), /训练任务禁止启动 Blender/);
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
});

test('executor requires a completed turn and training has isolated configuration without host extensions', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-codex-completion-'));
  const executable = path.join(directory, 'codex'), recorded = path.join(directory, 'invocation.json');
  await fs.writeFile(executable, `#!/usr/bin/env node
const fs=require('node:fs');fs.writeFileSync(${JSON.stringify(recorded)},JSON.stringify({args:process.argv.slice(2),config:process.env.CODEX_HOME}));
process.stdin.resume();process.stdin.on('end',()=>process.stdout.write(JSON.stringify({type:'item.completed',item:{type:'agent_message',id:'partial',text:'Only a partial reply'}})+'\\n'));
`, {mode: 0o700});
  try {
    const run = createRunner({baseUrl: 'https://fixture.invalid/v1', model: 'fixture', hasKey: true}, 'fixture', {codex: executable, python: process.execPath, ffmpeg: '', ffprobe: '', ytdlp: ''});
    await assert.rejects(run({directory, prompt: 'fixture'}), /未确认本轮完成/);
    const invocation = JSON.parse(await fs.readFile(recorded, 'utf8'));
    assert.equal(invocation.config, path.join(directory, '.studio/codex'));
    for (const feature of ['apps', 'plugins', 'multi_agent', 'browser_use', 'computer_use', 'in_app_browser', 'image_generation']) assert.ok(invocation.args.includes(`features.${feature}=false`));
    assert.ok(invocation.args.includes('workspace-write'));
    assert.ok(!invocation.args.includes('features.shell_tool=false'));
  } finally {await fs.rm(directory, {recursive: true, force: true});}
});
