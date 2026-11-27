import {readdir} from 'node:fs/promises';
import path from 'node:path';
import {resolveTestArguments} from './test-arguments.mjs';

export const mediaTestFiles = new Set([
  'assistant-tools.test.ts', 'automation.test.ts',
  'frame-openfilm.test.ts', 'frame-tail-frame.test.ts',
  'media-runtime-state.test.ts', 'media.test.ts',
  'openfilm.test.ts', 'previs-renderer.test.ts',
  'previs-video.test.ts', 'production-episodes.test.ts',
  'video-media-contract.test.ts', 'wechat-conversation.test.ts',
]);
const browserTestFiles = new Set(['frame-atmosphere-ui.test.ts', 'integration-desktop.test.ts']);

export function classifyTestFile(filename) {
  if (mediaTestFiles.has(filename)) return 'media';
  if (filename.endsWith('-browser.test.ts') || browserTestFiles.has(filename)) return 'browser';
  return 'logic';
}

export async function collectTestGroups(root) {
  const groups = {logic: [], browser: [], media: []};
  const entries = await readdir(path.join(root, 'tests'), {withFileTypes: true});
  for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
    if (!entry.isFile() || !entry.name.endsWith('.test.ts')) continue;
    groups[classifyTestFile(entry.name)].push(`tests/${entry.name}`);
  }
  return groups;
}

export function resolveGroupedTestArguments(arguments_, groups) {
  const selections = arguments_.filter(argument => argument.startsWith('--group='));
  if (!selections.length) return resolveTestArguments(arguments_);
  if (selections.length !== 1) throw new Error('每次只能选择一个测试分组。');
  const group = selections[0].slice('--group='.length);
  if (!Object.hasOwn(groups, group)) throw new Error('测试分组仅支持 logic、browser 或 media。');
  const remaining = arguments_.filter(argument => !argument.startsWith('--group='));
  const resolved = resolveTestArguments(remaining);
  if (remaining.some(argument => !argument.startsWith('-'))) throw new Error('测试分组不能同时指定文件；测试单个文件时请移除 --group。');
  if (!groups[group].length) throw new Error(`测试分组 ${group} 没有文件，未启动测试。`);
  return [...resolved.filter(argument => argument.startsWith('-')), ...groups[group]];
}
