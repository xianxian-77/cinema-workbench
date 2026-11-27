import {readFile, readdir} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const defaultRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const forbiddenActiveFiles = ['docs/refactoring-plan.md', 'docs/ui-followup-20261109.md'];
const forbiddenActiveText = [
  /^# .*(?:后续重构实施方案|后续实施计划|分支合并清单)/m,
  /状态：待实施/m,
  /本轮独立分支/m,
  /后续合并时不要恢复/m,
  /制作方案支持纯文本/m,
  /支持纯文本＋提示词/m,
  /纯文本路线显式使用文字生成入口/m,
];

async function markdownFiles(directory) {
  const result = [];
  for (const entry of await readdir(directory, {withFileTypes: true})) {
    const filename = path.join(directory, entry.name);
    if (entry.isDirectory()) result.push(...await markdownFiles(filename));
    else if (entry.isFile() && entry.name.endsWith('.md')) result.push(filename);
  }
  return result;
}

async function exists(filename) {
  try {
    await readFile(filename);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

export async function checkDocumentationAuthority(root = defaultRoot) {
  const docs = await readdir(path.join(root, 'docs'), {withFileTypes: true});
  const activeDocs = docs
    .filter(entry => entry.isFile() && entry.name.endsWith('.md'))
    .map(entry => path.join(root, 'docs', entry.name));
  const requiredFiles = [
    path.join(root, 'AGENTS.md'),
    path.join(root, 'README.md'),
    path.join(root, 'docs/README.md'),
    path.join(root, 'docs/archive/README.md'),
    path.join(root, 'resources/production/AGENT_GUIDE.md'),
  ];
  const files = [...new Set([...requiredFiles, ...activeDocs])].sort();
  const problems = [];
  const text = new Map();
  for (const filename of files) text.set(filename, await readFile(filename, 'utf8'));

  for (const relative of forbiddenActiveFiles) {
    if (await exists(path.join(root, relative))) problems.push({file: relative, message: '已完成旧方案仍在活动 docs 根目录'});
  }

  const index = text.get(path.join(root, 'docs/README.md'));
  for (const required of ['workbench.shell', 'workbench.project', 'workbench.projectActivity']) {
    if (!index.includes(required)) problems.push({file: 'docs/README.md', message: `缺少当前入口：${required}`});
  }
  if (!/workspace|工作区|制作阶段/.test(index) || !/(?:缓存|cached?)/i.test(index)) problems.push({file: 'docs/README.md', message: '未说明阶段轮询使用缓存'});
  if (/refactoring-plan|ui-followup-20261109/.test(index)) problems.push({file: 'docs/README.md', message: '仍链接已完成旧方案'});

  const agents = text.get(path.join(root, 'AGENTS.md'));
  for (const required of ['docs/README.md', 'docs/archive/', 'not implementation instructions']) {
    if (!agents.includes(required)) problems.push({file: 'AGENTS.md', message: `缺少文档权威约束：${required}`});
  }

  const archive = text.get(path.join(root, 'docs/archive/README.md'));
  for (const required of [/不是实现说明|not implementation instructions/i, /不得按其中|do not implement an archived plan/i, /当前源码与测试|current source and tests/i]) {
    if (!required.test(archive)) problems.push({file: 'docs/archive/README.md', message: `缺少历史档案禁用说明：${required}`});
  }

  const productionGuide = text.get(path.join(root, 'resources/production/AGENT_GUIDE.md'));
  for (const required of ['docs/README.md', 'docs/archive/', '当前源码和测试']) {
    if (!productionGuide.includes(required)) problems.push({file: 'resources/production/AGENT_GUIDE.md', message: `缺少实现依据约束：${required}`});
  }

  for (const [filename, content] of text) {
    const relative = path.relative(root, filename).split(path.sep).join('/');
    if (!relative.startsWith('docs/') || relative.startsWith('docs/archive/')) continue;
    for (const pattern of forbiddenActiveText) {
      const match = pattern.exec(content);
      if (match) problems.push({file: relative, message: `活动文档包含旧实施指令：${match[0]}`});
    }
    for (const [lineIndex, line] of content.split('\n').entries()) {
      if (line.includes('workbench.state') && !/(兼容|旧调用|legacy)/i.test(line)) {
        problems.push({file: relative, line: lineIndex + 1, message: '旧 workbench.state 被描述为当前入口'});
      }
    }
  }
  return {files: files.length, problems};
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = await checkDocumentationAuthority();
  for (const problem of result.problems) console.error(`${problem.file}${problem.line ? `:${problem.line}` : ''} — ${problem.message}`);
  console.log(`Documentation authority: ${result.files} active files; ${result.problems.length} problems.`);
  if (result.problems.length) process.exitCode = 1;
}
