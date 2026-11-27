import {Worker} from 'node:worker_threads';

export type PackageResult = {sha256: string; filesCount: number; contentHash: string};
type PackageOperation = {kind: 'create'; entries: Array<{path: string; filename: string}>; name: string; output: string; secret?: string}
  | {kind: 'extract'; archivePath: string; destination: string};

const workerSource = String.raw`
const {parentPort, workerData} = require('node:worker_threads');
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const AdmZip = require(workerData.admZipPath);
const limit = 1024 * 1024 * 1024;
const ensure = (condition, message) => {if (!condition) throw new Error(message);};
const hash = value => createHash('sha256').update(value).digest('hex');
const relative = value => {
  ensure(typeof value === 'string' && value && !value.includes('\0') && !value.includes('\\') && !path.posix.isAbsolute(value) && !/^[A-Za-z]:/.test(value), 'ZIP 路径无效');
  ensure(value.split('/').every(part => part && part !== '.' && part !== '..'), 'ZIP 路径越界');
  return value;
};
try {
  const operation = workerData.operation;
  if (operation.kind === 'create') {
    const archive = new AdmZip(), manifest = {};
    let total = 0;
    const contentHash = createHash('sha256');
    for (const entry of operation.entries) {
      if (entry.path === 'studio-package.json') continue;
      const before = fs.statSync(entry.filename);
      const data = fs.readFileSync(entry.filename);
      const after = fs.statSync(entry.filename);
      ensure(before.size === data.length && after.size === data.length && before.mtimeMs === after.mtimeMs && before.ino === after.ino, 'Skill 文件在打包期间已有修改，请重试');
      contentHash.update(entry.path).update('\0').update(String(data.length)).update('\0').update(data);
      total += data.length;
      ensure(total <= limit, '技能包超过 1 GB');
      if (/\.(md|txt|json|yaml|yml|toml|js|mjs|cjs|ts|py|sh|html|css|svg)$/i.test(entry.path)) {
        const text = data.toString('utf8');
        ensure(!operation.secret || !text.includes(operation.secret), '文件包含模型密钥，拒绝打包：' + entry.path);
        ensure(!/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/.test(text), '文件包含私钥，拒绝打包：' + entry.path);
        ensure(!/(?:sk-proj-|sk-ant-api)[A-Za-z0-9_-]{20,}/.test(text), '文件疑似包含密钥，拒绝打包：' + entry.path);
      }
      archive.addFile(operation.name + '/' + relative(entry.path), data);
      manifest[entry.path] = {bytes: data.length, sha256: hash(data)};
    }
    archive.addFile(operation.name + '/studio-package.json', Buffer.from(JSON.stringify({schema: 1, files: manifest}, null, 2)));
    const bytes = archive.toBuffer();
    fs.mkdirSync(path.dirname(operation.output), {recursive: true});
    fs.writeFileSync(operation.output, bytes, {flag: 'wx', mode: 0o600});
    parentPort.postMessage({ok: true, result: {sha256: hash(bytes), filesCount: Object.keys(manifest).length, contentHash: contentHash.digest('hex')}});
  } else {
    ensure(fs.statSync(operation.archivePath).size <= limit, 'ZIP 超过 1 GB');
    const archive = new AdmZip(operation.archivePath), entries = archive.getEntries();
    ensure(entries.length > 0 && entries.length <= 20000, 'ZIP 文件数量无效');
    let total = 0;
    for (const entry of entries) {
      relative(entry.entryName.replace(/\/$/, ''));
      ensure(((entry.header.attr >>> 16) & 0o170000) !== 0o120000, 'ZIP 包含符号链接');
      total += entry.header.size;
      ensure(total <= limit && entry.header.size <= 256 * 1024 * 1024, 'ZIP 解压体积超限');
    }
    fs.mkdirSync(operation.destination, {recursive: true});
    for (const entry of entries) {
      const target = path.join(operation.destination, relative(entry.entryName.replace(/\/$/, '')));
      if (entry.isDirectory) fs.mkdirSync(target, {recursive: true});
      else {
        fs.mkdirSync(path.dirname(target), {recursive: true});
        const bytes = entry.getData();
        ensure(bytes.length === entry.header.size, 'ZIP 文件实际大小与声明不符');
        fs.writeFileSync(target, bytes, {flag: 'wx', mode: 0o600});
      }
    }
    parentPort.postMessage({ok: true});
  }
} catch (error) {parentPort.postMessage({ok: false, message: error.message});}
`;

export async function runPackageWorker(operation: PackageOperation, signal?: AbortSignal): Promise<PackageResult | undefined> {
  signal?.throwIfAborted();
  const worker = new Worker(workerSource, {eval: true, workerData: {operation, admZipPath: require.resolve('adm-zip')}});
  try {
    return await new Promise<PackageResult | undefined>((resolve, reject) => {
      const abort = () => reject(signal?.reason || new Error('技能包操作已停止'));
      signal?.addEventListener('abort', abort, {once: true});
      worker.once('message', message => {
        signal?.removeEventListener('abort', abort);
        if (message.ok) resolve(message.result);
        else reject(new Error(message.message));
      });
      worker.once('error', reject);
      worker.once('exit', code => {signal?.removeEventListener('abort', abort); reject(new Error(`技能包处理进程未返回结果：${code}`));});
      if (signal?.aborted) abort();
    });
  } finally {await worker.terminate();}
}
