/**
 * preload 暴露面测试（审计报告 Top 15 第 5 条）。
 *
 * `src/main/preload.ts` 与 `src/main/movie-preload.ts` 是渲染进程与主进程之间
 * 唯一的桥接边界。它们依赖 `electron`，在 Node 测试进程里直接 import 会失败，
 * 因此这里用**源码静态分析**解析 `contextBridge.exposeInMainWorld` 的调用，
 * 断言：
 *
 *   1. 暴露到 window 的 API key 集合等于预期白名单（不多不少）；
 *   2. 桥接对象上只有白名单允许的方法，没有 fs / path / exec / 任意路径读取类能力；
 *   3. IPC 通道名是硬编码白名单，不接受渲染进程传入任意通道。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';

const root = path.resolve('src/main');

async function read(relative: string): Promise<string> {
  return fs.readFile(path.join(root, relative), 'utf8');
}

/** 提取 `contextBridge.exposeInMainWorld('<key>', <expr>)` 的 key 与表达式文本。 */
function exposedCalls(source: string): Array<{ key: string; value: string }> {
  const pattern = /contextBridge\.exposeInMainWorld\(\s*(['"])([^'"]+)\1\s*,/g;
  const result: Array<{ key: string; value: string }> = [];
  for (const match of source.matchAll(pattern)) {
    const start = match.index + match[0].length;
    result.push({ key: match[2], value: extractExpression(source, start) });
  }
  return result;
}

/** 从 `start` 处取出括号配平的表达式文本。 */
function extractExpression(source: string, start: number): string {
  const trimmed = source.slice(start).replace(/^\s+/, '');
  const offset = start + (source.slice(start).length - trimmed.length);
  if (trimmed[0] === '{') {
    let depth = 0;
    for (let index = offset; index < source.length; index += 1) {
      const character = source[index];
      if (character === '{') depth += 1;
      else if (character === '}') {
        depth -= 1;
        if (depth === 0) return source.slice(offset, index + 1);
      }
    }
    return source.slice(offset);
  }
  // 标识符引用：形如 `const bridge:StudioBridge = { ... }`。
  const identifier = /^[A-Za-z_$][\w$]*/.exec(trimmed)?.[0];
  if (!identifier) return '';
  return resolveIdentifier(source, identifier) ?? identifier;
}

/** 把标识符解析回它所引用的对象字面量。 */
function resolveIdentifier(source: string, identifier: string): string | undefined {
  const declaration = new RegExp(`(?:const|let|var)\\s+${identifier}(?::[^=]+)?=\\s*\\{`).exec(source);
  if (!declaration) return undefined;
  const opening = declaration.index + declaration[0].length - 1;
  let depth = 0;
  for (let index = opening; index < source.length; index += 1) {
    const character = source[index];
    if (character === '{') depth += 1;
    else if (character === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(opening, index + 1);
    }
  }
  return undefined;
}

/** 提取对象字面量顶层的属性名。 */
function topLevelKeys(objectLiteral: string): string[] {
  const body = objectLiteral.replace(/^\{|\}$/g, '');
  const keys: string[] = [];
  let depth = 0;
  let buffer = '';
  const flush = () => {
    const trimmed = buffer.trim();
    const match = /^(?:(['"])([^'"]+)\1|([A-Za-z_$][\w$]*))\s*(?::|,|$)/.exec(trimmed);
    if (match) keys.push(match[2] ?? match[3]);
    buffer = '';
  };
  for (const character of body) {
    if ('{[('.includes(character)) depth += 1;
    else if ('}])'.includes(character)) depth -= 1;
    if (depth === 0 && character === ',') {
      flush();
      continue;
    }
    buffer += character;
  }
  flush();
  return keys;
}

/** 提取对象字面量某个属性对应的值文本。 */
function propertyValue(objectLiteral: string, key: string): string | undefined {
  const pattern = new RegExp(`(?:^|[,\\{])\\s*(?:['"]${key}['"]|${key})\\s*:`, 'g');
  for (const match of objectLiteral.matchAll(pattern)) {
    const start = match.index + match[0].length;
    const opening = objectLiteral.indexOf('{', start);
    const openingParen = objectLiteral.indexOf('(', start);
    let depth = 0;
    for (let index = start; index < objectLiteral.length; index += 1) {
      const character = objectLiteral[index];
      if ('{[('.includes(character)) depth += 1;
      else if ('}])'.includes(character)) {
        depth -= 1;
        if (depth === 0) return objectLiteral.slice(start, index + 1).trim();
      }
    }
    void opening;
    void openingParen;
    return objectLiteral.slice(start).trim();
  }
  return undefined;
}

test('工作台 preload 只向 window 暴露 studio 这一个桥接对象', async () => {
  const source = await read('preload.ts');
  const calls = exposedCalls(source);
  assert.deepEqual(calls.map((call) => call.key), ['studio']);
});

test('工作台 preload 暴露的 API 集合等于白名单', async () => {
  const source = await read('preload.ts');
  const calls = exposedCalls(source);
  const bridge = calls[0].value;
  const methods = topLevelKeys(bridge);
  assert.deepEqual(methods.sort(), ['call', 'onEvent', 'pathForFile']);
  // 方法体必须存在，不能只是占位空函数。
  for (const method of ['call', 'onEvent', 'pathForFile']) {
    const body = propertyValue(bridge, method);
    assert.ok(body && body.length > 10, `${method} 缺少实现`);
  }
});

test('工作台 preload 不暴露文件系统、进程或任意路径读取类能力', async () => {
  const source = await read('preload.ts');
  const calls = exposedCalls(source);
  const bridge = calls[0].value;
  const methods = topLevelKeys(bridge);
  for (const forbidden of ['fs', 'readFile', 'readFileSync', 'writeFile', 'path', 'exec', 'execSync', 'spawn', 'shell', 'openExternal', 'require', 'ipcRenderer']) {
    assert.equal(methods.includes(forbidden), false, `preload 不应暴露 ${forbidden}`);
  }
  // 不得直接引用 node:fs / node:child_process。
  assert.doesNotMatch(source, /from\s+'node:(?:fs|child_process)'/);
  // 只允许通过 ipcRenderer.invoke 走主进程，不得直接触碰 ipcRenderer.send/on 之外的通道。
  assert.doesNotMatch(source, /ipcRenderer\.(?:send|sendSync)\(/);
});

test('工作台 preload 只使用硬编码的 IPC 通道名', async () => {
  const source = await read('preload.ts');
  const channels = [...source.matchAll(/ipcRenderer\.(?:invoke|on)\(\s*(['"])([^'"]+)\1/g)].map((match) => match[2]);
  assert.deepEqual([...new Set(channels)].sort(), ['studio:call', 'studio:event']);
  // 通道名必须是字面量，不能由渲染进程参数拼出来。
  assert.doesNotMatch(source, /ipcRenderer\.invoke\(\s*[a-zA-Z_$]/);
});

test('影片窗口 preload 只暴露 skillStudioMovie 这一个桥接对象', async () => {
  const source = await read('movie-preload.ts');
  const calls = exposedCalls(source);
  assert.deepEqual(calls.map((call) => call.key), ['skillStudioMovie']);
});

test('影片窗口 preload 暴露的 API 集合等于白名单且不含敏感能力', async () => {
  const source = await read('movie-preload.ts');
  const calls = exposedCalls(source);
  const bridge = calls[0].value;
  const methods = topLevelKeys(bridge);
  assert.deepEqual(methods.sort(), ['addReference']);
  for (const forbidden of ['fs', 'readFile', 'path', 'exec', 'spawn', 'require', 'ipcRenderer', 'openExternal']) {
    assert.equal(methods.includes(forbidden), false, `movie-preload 不应暴露 ${forbidden}`);
  }
  assert.doesNotMatch(source, /from\s+'node:(?:fs|child_process)'/);
});

test('影片窗口 preload 只使用硬编码的 IPC 通道名', async () => {
  const source = await read('movie-preload.ts');
  const channels = [...source.matchAll(/ipcRenderer\.invoke\(\s*(['"])([^'"]+)\1/g)].map((match) => match[2]);
  assert.deepEqual([...new Set(channels)], ['studio:movie-pick']);
  assert.doesNotMatch(source, /ipcRenderer\.invoke\(\s*[a-zA-Z_$]/);
});

test('两个 preload 都只从 electron 导入 contextBridge 与 ipcRenderer', async () => {
  for (const file of ['preload.ts', 'movie-preload.ts']) {
    const source = await read(file);
    const imports = [...source.matchAll(/import\s+\{([^}]+)\}\s+from\s+'electron'/g)].map((match) =>
      match[1].split(',').map((name) => name.trim()).filter(Boolean),
    );
    assert.equal(imports.length, 1, `${file} 应当只有一条 electron 导入`);
    for (const name of imports[0]) {
      assert.ok(
        ['contextBridge', 'ipcRenderer', 'webUtils'].includes(name),
        `${file} 不应从 electron 导入 ${name}`,
      );
    }
  }
});
