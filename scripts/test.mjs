#!/usr/bin/env node
/**
 * 统一测试入口。
 *
 * 存在的理由：`node --test` 默认的 spec reporter 只输出用例名，**不输出用例来自哪个文件**。
 * 这导致日志里无法回答「某个测试文件到底有没有被收集」——历史上就因为这一点，
 * 把「日志里搜不到文件名」误判成「文件没被收集」，实际用例全都在跑。
 *
 * 这里做两件事：
 *   1. 同时输出 spec（人看）与 junit（机器看）两份报告，junit 里带 `file=` 归属信息；
 *   2. 运行结束后打印「按文件统计」，让每个测试文件在日志里都有可 grep 的行。
 *
 * 用法：
 *   node scripts/test.mjs                       # 跑 tests/*.test.ts
 *   node scripts/test.mjs tests/a.test.ts ...  # 跑指定文件
 */
import { spawn } from "node:child_process";
import { mkdir, readFile } from "node:fs/promises";
import {randomUUID} from 'node:crypto';
import {summarizeJUnit, formatJUnitTimings} from './junit-summary.mjs';
import {collectTestGroups, resolveGroupedTestArguments} from './test-groups.mjs';
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const reportDir = path.join(root, "work");
const reportFile = path.join(reportDir, `test-report-${process.pid}-${randomUUID()}.xml`);

/* 未指定文件时由 node 自己做 glob 匹配（引号保留，避免被 shell 提前展开）。 */
const targets = resolveGroupedTestArguments(process.argv.slice(2), await collectTestGroups(root));

await mkdir(reportDir, { recursive: true });

const child = spawn(
  process.execPath,
  [
    "--import",
    "tsx",
    "--test",
    /* reporter 与 destination 按出现顺序两两配对：spec→stdout，junit→报告文件。 */
    "--test-reporter=spec",
    "--test-reporter=junit",
    "--test-reporter-destination=stdout",
    `--test-reporter-destination=${reportFile}`,
    ...targets,
  ],
  { cwd: root, stdio: ["ignore", "inherit", "inherit"] },
);

const code = await new Promise((resolve, reject) => {child.once('error', reject); child.once('close', resolve);});

/* 按文件统计：让每个测试文件在日志里都有明确可 grep 的归属行。 */
let summary = "";
try {
  const xml = await readFile(reportFile, "utf8");
  const result = summarizeJUnit(xml, root);
  const {total, byFile} = result;
  const lines = [...byFile.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([file, entry]) => `  ${file}：${entry.total} 个用例，失败 ${entry.failed}，跳过 ${entry.skipped}`);
  summary = [
    "",
    `按文件统计（${byFile.size} 个测试文件，共 ${total} 个叶用例；Node 汇总可能另含父测试）：`,
    ...lines,
    formatJUnitTimings(result),
    `JUnit 报告：${reportFile}`,
  ].join("\n");
} catch (error) {
  summary = `\n未能生成按文件统计：${error instanceof Error ? error.message : String(error)}`;
}

console.log(summary);
process.exit(code ?? 1);
