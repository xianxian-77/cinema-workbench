const {access, readFile} = require('node:fs/promises');
const {constants, createReadStream} = require('node:fs');
const {createHash} = require('node:crypto');
const path = require('node:path');
const descriptor = require('../src/shared/runtime-descriptor.json');

async function verifyRuntime(resources, {hashes = true} = {}) {
  const root = path.join(resources, 'runtime');
  const manifest = JSON.parse(await readFile(path.join(root, 'manifest.json'), 'utf8'));
  const entries = {...descriptor, rg: {path: 'codex-path/rg', companions: []}};
  for (const [name, definition] of Object.entries(entries)) {
    const entry = manifest[name];
    if (!entry || entry.path !== definition.path || !/^[a-f0-9]{64}$/i.test(entry.sha256) || typeof entry.version !== 'string' || !entry.version.trim()) throw new Error(`运行时清单条目无效或缺失：${name}`);
    await access(path.join(root, definition.path), constants.X_OK);
    for (const companion of definition.companions) await access(path.join(root, companion));
  }
  for (const [name, entry] of Object.entries(manifest)) {
    if (!entry || typeof entry.path !== 'string' || path.isAbsolute(entry.path) || entry.path.split(/[\\/]/).some(part => part === '..' || !part) || !/^[a-f0-9]{64}$/i.test(entry.sha256)) throw new Error(`运行时清单条目无效：${name}`);
    if (!hashes) continue;
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(path.join(root, entry.path))) hash.update(chunk);
    if (hash.digest('hex') !== entry.sha256) throw new Error(`运行时文件校验失败：${entry.path}`);
  }
  const codex = JSON.parse(await readFile(path.join(root, 'codex-package.json'), 'utf8'));
  if (!codex.version || !manifest.codex.version.includes(codex.version)) throw new Error('Codex 可执行文件与依赖清单版本不一致');
  return manifest;
}

module.exports = {runtimeDescriptor: descriptor, verifyRuntime};
