import {DatabaseSync} from 'node:sqlite';
import {createHash, randomUUID} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {copyFile, lstat, mkdir, readdir, realpath, rename, rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const portableKinds = new Set(['task', 'shot-history', 'openfilm-edit-plan', 'frame-previs-task', 'frame-prompt-task', 'frame-content-candidate', 'frame-breakdown-history', 'frame-import', 'frame-audio-response']);
const excludedDirectories = new Set(['.git', '.studio', '.film', 'node_modules', 'cache', 'runtime', 'chat-attachments', 'credential', 'credentials', 'secret', 'secrets']);
const excludedFiles = /^(?:\.env(?:\..*)?|(?:auth|settings|credentials?|secrets?)\.(?:json|ya?ml|toml|ini|conf|env|txt))$|\.(?:pem|key|p12|pfx|sqlite(?:-wal|-shm)?|db)$/i;
const safeId = value => {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(value)) throw new Error('项目标识无效');
  return value;
};

async function digest(filename) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filename)) hash.update(chunk);
  return hash.digest('hex');
}

async function inventory(directory) {
  if ((await lstat(directory)).isSymbolicLink()) throw new Error('随包项目拒绝符号链接');
  const result = new Map();
  const visit = async (current, prefix = '') => {
    for (const entry of await readdir(current, {withFileTypes: true})) {
      if (excludedDirectories.has(entry.name.toLowerCase()) || excludedFiles.test(entry.name)) continue;
      const relative = path.join(prefix, entry.name), filename = path.join(current, entry.name);
      if (entry.isSymbolicLink()) throw new Error(`随包项目拒绝符号链接：${relative}`);
      if (entry.isDirectory()) await visit(filename, relative);
      else if (entry.isFile()) result.set(relative, await digest(filename));
      else throw new Error(`随包项目包含非普通文件：${relative}`);
    }
  };
  await visit(directory);
  return result;
}

function hasLiveWork(kind, value) {
  if (kind === 'project') return value.frame?.automation?.status === 'running';
  if (!['task', 'frame-previs-task', 'frame-prompt-task'].includes(kind)) return false;
  return ['queued', 'running', 'pending', 'unknown', 'planning', 'rendering'].includes(value.status)
    || !value.remoteResolution && (['unknown', 'submitting'].includes(value.submissionState)
      || value.status === 'cancelled' && (value.submissionState === 'submitted' || value.remoteId));
}

export async function prepareProjectSeed({sourceRoot, target, projectId}, {copy = copyFile} = {}) {
  const requestedRoot = path.resolve(sourceRoot);
  sourceRoot = await realpath(sourceRoot);
  target = path.resolve(target);
  if (target === sourceRoot || target.startsWith(sourceRoot + path.sep) || sourceRoot.startsWith(target + path.sep)) throw new Error('随包输出不能与源数据目录重叠');
  const production = path.join(sourceRoot, 'production');
  for (const filename of [production, path.join(production, 'projects'), path.join(production, 'studio.sqlite')]) {
    if ((await lstat(filename)).isSymbolicLink()) throw new Error('随包源数据目录或数据库不能是符号链接');
  }
  const staging = `${target}.staging-${randomUUID()}`, previous = `${target}.previous-${randomUUID()}`;
  const source = new DatabaseSync(path.join(production, 'studio.sqlite'));
  let movedPrevious = false, published = false, transaction = false;
  try {
    source.exec('PRAGMA busy_timeout=1000; BEGIN IMMEDIATE');
    transaction = true;
    const rows = source.prepare('SELECT kind,id,payload FROM records').all();
    const projects = rows.filter(row => row.kind === 'project').map(row => ({row, project: JSON.parse(row.payload)}));
    const selected = projectId ? projects.find(item => item.row.id === safeId(projectId))
      : projects.filter(item => !item.project.parentProjectId && !item.project.archivedAt).sort((first, second) => String(second.project.updatedAt || '').localeCompare(String(first.project.updatedAt || '')))[0];
    if (!selected) throw new Error('没有可随安装包携带的项目');
    const ownerId = safeId(selected.project.parentProjectId || selected.row.id);
    const owner = projects.find(item => item.row.id === ownerId);
    if (!owner || owner.project.archivedAt) throw new Error('随包项目的根项目不存在或已归档');
    const group = projects.filter(item => item.row.id === ownerId || item.project.parentProjectId === ownerId);
    const ids = new Set(group.map(item => safeId(item.row.id)));
    const records = rows.filter(row => row.kind === 'project' ? ids.has(row.id)
      : portableKinds.has(row.kind) && ids.has(JSON.parse(row.payload).projectId));
    for (const row of records) if (hasLiveWork(row.kind, JSON.parse(row.payload))) throw new Error('项目仍有运行、排队或结果不明的任务，请停止并核实后再导出');
    await mkdir(staging, {recursive: true, mode: 0o700});
    const database = new DatabaseSync(path.join(staging, 'studio.seed'));
    try {
      database.exec('CREATE TABLE records(kind TEXT NOT NULL,id TEXT NOT NULL,payload TEXT NOT NULL,PRIMARY KEY(kind,id)); BEGIN');
      const insert = database.prepare('INSERT INTO records(kind,id,payload) VALUES(?,?,?)');
      const encodedRoots = [...new Set([requestedRoot, sourceRoot])].map(value => JSON.stringify(value).slice(1, -1));
      for (const row of records) {
        const value = JSON.parse(row.payload);
        delete value.executionSettings;
        delete value.remoteId;
        delete value.budgetReservation;
        if (row.kind === 'project') {
          for (const version of [value, ...(value.versionSnapshots || [])]) {
            delete version.confirmedStages;
            if (version.summary) delete version.summary.confirmedStages;
            delete version.draftCheckpoints;
            delete version.draftReadyStages;
            delete version.frame?.automation;
            delete version.frame?.automaticChecks;
            if (version.frame) {
              delete version.frame.confirmations; delete version.frame.automaticChecks; delete version.frame.segmentChecks; delete version.frame.breakdownScriptSignature; delete version.frame.promptTaskId;
              for (const settings of Object.values(version.frame.assetReferences || {})) { delete settings.referenceBindingReviewSignature; delete settings.referenceIdentityNotes; }
              for (const program of version.frame.programs || []) if (program.constraintReview) delete program.constraintReview.humanReviewedStages;
            }
          }
          delete value.automationPolicy;
        }
        const encoded = encodedRoots.reduce((payload, prefix) => payload.replaceAll(prefix, '__STUDIO_DATA_DIR__'), JSON.stringify(value));
        insert.run(row.kind, row.id, encoded);
      }
      database.exec('COMMIT');
    } finally {database.close();}
    const inventories = new Map();
    for (const id of ids) {
      const directory = path.join(production, 'projects', id);
      const files = await inventory(directory);
      inventories.set(id, files);
      for (const [relative, expected] of files) {
        const destination = path.join(staging, 'projects', id, relative);
        await mkdir(path.dirname(destination), {recursive: true, mode: 0o700});
        await copy(path.join(directory, relative), destination);
        if (await digest(destination) !== expected) throw new Error('复制期间项目文件已变化，未替换随包项目');
      }
      await mkdir(path.join(staging, 'projects', id), {recursive: true});
    }
    for (const [id, before] of inventories) {
      const after = await inventory(path.join(production, 'projects', id));
      if (before.size !== after.size || [...before].some(([relative, hash]) => after.get(relative) !== hash)) throw new Error('复制期间项目文件已变化，未替换随包项目');
    }
    try {await rename(target, previous); movedPrevious = true;} catch (error) {if (error.code !== 'ENOENT') throw error;}
    try {await rename(staging, target); published = true;}
    catch (error) {if (movedPrevious) await rename(previous, target); throw error;}
    return {id: ownerId, title: owner.project.title || '未命名项目', projects: ids.size, records: records.length};
  } finally {
    try {if (transaction) source.exec('ROLLBACK');} finally {source.close();}
    await rm(staging, {recursive: true, force: true});
    if (published && movedPrevious) await rm(previous, {recursive: true, force: true});
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = await prepareProjectSeed({
    sourceRoot: process.env.STUDIO_BUNDLE_DATA_DIR || path.join(os.homedir(), 'Library', 'Application Support', 'skill-studio'),
    target: path.join(root, 'resources', 'project-seed'),
    projectId: process.env.STUDIO_BUNDLE_PROJECT_ID,
  });
  console.log(`已准备随包项目：${result.title}（${result.projects} 个项目／分集）`);
}
