import {randomUUID} from 'node:crypto';
import {constants as fsFlags, promises as fs} from 'node:fs';
import path from 'node:path';
import type {LibraryFolder, LibraryFolderKind, LibraryOverview, NasTestResult, Settings, SkillRecord, SkillRelease} from '../../shared/types';
import {skillBehaviorPublishAllowed} from '../../shared/skill-review';
import {DESKTOP_BLOCKER_CODES, codedProblem, ensureCoded, errorCode} from '../../shared/desktop-blocker-codes';
import {atomicJson, confined, createPackage, ensure, readJson, sha256, version} from './files';
import {assertSkillApprovedContent} from './skill-approval';
import {listSmbMounts} from './nas-locations';

const NAMESPACE = '.skill-studio';
const FOLDERS: LibraryFolderKind[] = ['projects', 'assets', 'skills'];
const ID = /^[a-zA-Z0-9-]{1,80}$/;
/** NAS／团队库不可用的稳定错误码；文案只用于展示，识别一律看这个码。 */
const NAS_CODE = DESKTOP_BLOCKER_CODES.nasLibrary;

function nasFailureDetail(error: unknown): string {
  const errno = (error as NodeJS.ErrnoException | undefined)?.code;
  if (errno === 'ENOENT' || errno === 'ENOTDIR') return '团队库路径不存在或已断开，请重新连接并测试 NAS。';
  if (errno === 'EACCES' || errno === 'EPERM') return '无法读取团队库，请检查 NAS 访问权限。';
  return error instanceof Error ? error.message : '无法验证团队库。';
}

export interface LibraryConfiguration {
  settings: () => Settings;
  saveSettings: (settings: Settings) => void;
  secret: () => Promise<string | undefined>;
}

async function mountedDirectory(directory: string): Promise<string> {
  const selected = path.resolve(directory);
  ensureCoded(!(await fs.lstat(selected)).isSymbolicLink(), NAS_CODE, '共享文件夹不能是符号链接');
  const real = await fs.realpath(selected);
  ensureCoded((await fs.stat(real)).isDirectory(), NAS_CODE, '请选择共享文件夹');
  const volume = selected.startsWith('/Volumes/') ? selected : real;
  if (volume.startsWith('/Volumes/')) {
    const mountPoint = '/Volumes/' + volume.slice('/Volumes/'.length).split('/')[0];
    ensureCoded((await listSmbMounts()).some(mount => mount.path === mountPoint), NAS_CODE, 'NAS 未挂载；请先在访达重新连接，不能发布到同名本地文件夹');
    ensureCoded(real === mountPoint || real.startsWith(mountPoint + path.sep), NAS_CODE, '共享文件夹路径超出 NAS 挂载目录');
  }
  return real;
}

/** Verify an existing library without creating directories or write probes. */
export async function identifyExistingLibrary(directory: string): Promise<{root: string; id: string}> {
  const mounted = await mountedDirectory(directory);
  ensureCoded(mounted === path.resolve(directory), NAS_CODE, '共享文件夹路径发生重定向，请重新选择并测试 NAS');
  const root = path.join(mounted, NAMESPACE);
  const rootInfo = await fs.lstat(root);
  ensureCoded(!rootInfo.isSymbolicLink(), NAS_CODE, '团队库目录不能是符号链接');
  ensureCoded(rootInfo.isDirectory(), NAS_CODE, '团队库路径不是文件夹');
  ensureCoded(await fs.realpath(root) === root, NAS_CODE, '团队库目录发生重定向，请重新连接');
  const identityFile = await confined(root, 'library.json');
  const file = await fs.open(identityFile, fsFlags.O_RDONLY | fsFlags.O_NOFOLLOW | fsFlags.O_NONBLOCK);
  try {
    const info = await file.stat();
    ensureCoded(info.isFile() && info.size > 0 && info.size <= 4096, NAS_CODE, '团队库标识无效');
    const bytes = Buffer.alloc(info.size + 1);
    let length = 0;
    while (length < bytes.length) {
      const {bytesRead} = await file.read(bytes, length, bytes.length - length, length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    ensureCoded(length === info.size, NAS_CODE, '团队库标识发生变化');
    let identity: {schema?: number; id?: string} | undefined;
    try {identity = JSON.parse(bytes.subarray(0, length).toString('utf8'));} catch {/* Report the stable NAS blocker below. */}
    ensureCoded(identity?.schema === 1 && typeof identity.id === 'string' && ID.test(identity.id), NAS_CODE, '团队库标识无效');
    return {root, id: identity.id};
  } finally {await file.close();}
}

export class Library {
  constructor(private configuration: LibraryConfiguration) {}
  async root(): Promise<string> {
    const settings = this.configuration.settings();
    ensureCoded(settings.nasPath && settings.nasId, NAS_CODE, '请先在设置中选择 NAS 文件夹并测试读写');
    const {root, id} = await identifyExistingLibrary(settings.nasPath).catch(error => {
      if (errorCode(error) === NAS_CODE) throw error;
      codedProblem(NAS_CODE, nasFailureDetail(error));
    });
    ensureCoded(id === settings.nasId, NAS_CODE, '团队库标识不匹配或已断线，请重新选择并测试该共享目录');
    return root;
  }
  private async folders(root: string): Promise<LibraryFolder[]> {
    return Promise.all(FOLDERS.map(async kind => {
      const directory = await confined(root, kind, true);
      const info = await fs.lstat(directory).catch(error => {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
        throw error;
      });
      ensureCoded(!info || (!info.isSymbolicLink() && info.isDirectory()), NAS_CODE, `团队库 ${kind} 路径不是安全文件夹`);
      return {kind, path: directory, exists: Boolean(info)};
    }));
  }
  async overview(): Promise<LibraryOverview> {
    const settings = this.configuration.settings();
    const configuredRoot = settings.nasPath ? path.join(settings.nasPath, NAMESPACE) : '';
    const unavailable = (detail: string, blockerCode?: string): LibraryOverview => ({
      connected: false, root: configuredRoot, initialized: false,
      folders: FOLDERS.map(kind => ({kind, path: configuredRoot ? path.join(configuredRoot, kind) : '', exists: false})),
      detail,
      blockerCode,
    });
    try {
      const root = await this.root();
      const folders = await this.folders(root);
      ensureCoded(await this.root() === root && this.configuration.settings().nasId === settings.nasId, NAS_CODE, 'NAS 连接发生变化，请刷新团队库');
      const initialized = folders.every(folder => folder.exists);
      return {
        connected: true, root, initialized, folders, libraryId: settings.nasId,
        detail: initialized ? '项目、资产和 Skill 目录已建立。' : '团队库已连接，可建立项目、资产和 Skill 目录。',
      };
    } catch (error) {
      // 不可用的原因必须随结果一起走：手机端要靠稳定错误码识别阻塞，而不是靠文案。
      return unavailable(nasFailureDetail(error), NAS_CODE);
    }
  }
  async initialize(): Promise<LibraryOverview> {
    const settings = this.configuration.settings();
    const root = await this.root();
    const folders = await this.folders(root);
    for (const folder of folders) {
      ensureCoded(await this.root() === root && this.configuration.settings().nasId === settings.nasId, NAS_CODE, 'NAS 连接发生变化，未继续建立目录');
      if (folder.exists) continue;
      try {await fs.mkdir(folder.path);}
      catch (error) {if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;}
    }
    const result = await this.overview();
    ensure(result.connected && result.root === root && result.libraryId === settings.nasId && result.initialized, result.detail || '团队库目录未建立完成');
    return result;
  }
  async test(directory: string): Promise<NasTestResult> {
    let probe: string | undefined;
    try {
      const mounted = await mountedDirectory(directory);
      const root = path.join(mounted, NAMESPACE);
      try {ensureCoded(!(await fs.lstat(root)).isSymbolicLink(), NAS_CODE, '团队库目录不能是符号链接');}
      catch (error) {if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;}
      await fs.mkdir(root, {recursive: true});
      const identityFile = await confined(root, 'library.json', true);
      let identity = await readJson<{schema: number; id: string}>(identityFile).catch(error => {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
        throw error;
      });
      if (!identity) {
        const created = {schema: 1, id: randomUUID()};
        try {await fs.writeFile(identityFile, JSON.stringify(created), {flag: 'wx', mode: 0o600}); identity = created;}
        catch (error) {if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; identity = await readJson(identityFile);}
      }
      ensure(identity?.schema === 1 && ID.test(identity.id), '现有团队库标识无效');
      probe = path.join(root, `.probe-${randomUUID()}`);
      await fs.mkdir(probe);
      const token = randomUUID();
      await fs.writeFile(path.join(probe, 'write.txt'), token, {flag: 'wx'});
      await fs.rename(path.join(probe, 'write.txt'), path.join(probe, 'renamed.txt'));
      ensure(await fs.readFile(path.join(probe, 'renamed.txt'), 'utf8') === token, '读写结果不一致');
      await fs.rm(probe, {recursive: true}); probe = undefined;
      this.configuration.saveSettings({...this.configuration.settings(), nasPath: mounted, nasId: identity.id});
      return {passed: true, detail: '共享目录创建、读取、重命名与清理均通过。团队库已连接。', libraryId: identity.id};
    } catch (error) {
      // 失败原因也要带稳定错误码，手机端才能识别「这是桌面专属阻塞」。
      // 文件系统级失败（路径不存在、不是目录、没有权限）同样属于「NAS 不可用」。
      const errno = (error as NodeJS.ErrnoException).code;
      const code = errorCode(error);
      const nasFailure = code === NAS_CODE || errno === 'ENOENT' || errno === 'ENOTDIR' || errno === 'EACCES' || errno === 'EPERM';
      return {passed: false, detail: `共享目录测试失败：${(error as Error).message}`, blockerCode: nasFailure ? NAS_CODE : undefined};
    } finally {if (probe) await fs.rm(probe, {recursive: true, force: true}).catch(() => {});}
  }
  async releases(): Promise<SkillRelease[]> {
    const root = await this.root();
    const skillsDirectory = path.join(root, 'skills');
    const entries = await fs.readdir(skillsDirectory, {withFileTypes: true}).catch(error => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    });
    const releases: SkillRelease[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || !ID.test(entry.name)) continue;
      const directory = path.join(skillsDirectory, entry.name, 'versions');
      const versions = await fs.readdir(directory, {withFileTypes: true}).catch(() => []);
      for (const item of versions) {
        if (!item.isDirectory() || item.name.startsWith('.')) continue;
        try {
          version(item.name);
          const versionRoot = path.join(directory, item.name);
          const release = await readJson<SkillRelease>(path.join(versionRoot, 'release.json'));
          const ready = (await fs.readFile(path.join(versionRoot, 'READY'), 'utf8')).trim();
          ensure(release.skillId === entry.name && release.version === item.name && ID.test(release.releaseId), '版本元数据无效');
          ensure(/^[a-f0-9]{64}$/.test(release.sha256) && ready === release.sha256, '版本尚未完成');
          ensure(typeof release.title === 'string' && typeof release.author === 'string' && typeof release.createdAt === 'string', '发布记录缺少信息');
          releases.push({...release, packagePath: path.join(versionRoot, 'skill.zip')});
        } catch {}
      }
    }
    return releases.sort((first, second) => second.createdAt.localeCompare(first.createdAt));
  }
  async publish(skill: SkillRecord, requestedVersion: string, notes: string, assertCurrent?: () => void): Promise<SkillRelease> {
    version(requestedVersion);
    ensure(ID.test(skill.id), '技能标识无效');
    ensure(skill.quality.human === 'approved', '请先检查产物并完成人工确认');
    ensure(skill.quality.structure === 'passed', '结构检查未通过，不能发布');
    ensure(skillBehaviorPublishAllowed(skill), '行为测试失败，请先查看报告并明确接受当前版本后再发布');
    const approved = await assertSkillApprovedContent(skill);
    const root = await this.root();
    await confined(root, `skills/${skill.id}/versions`, true);
    const skillRoot = path.join(root, 'skills', skill.id);
    await fs.mkdir(path.join(skillRoot, 'versions'), {recursive: true});
    const lock = path.join(skillRoot, '.publish-lock');
    try {await fs.mkdir(lock);}
    catch (error) {if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error('此技能正在发布，或上次发布未正常结束。请确认没有其他发布者后再处理发布锁。'); throw error;}
    const token = randomUUID();
    const staging = path.join(skillRoot, 'versions', `.upload-${token}`);
    try {
      await fs.writeFile(path.join(lock, 'owner.json'), JSON.stringify({token, author: this.configuration.settings().author, at: new Date().toISOString()}), {flag: 'wx'});
      const final = path.join(skillRoot, 'versions', requestedVersion);
      const existing = await fs.stat(final).then(() => true).catch(error => {if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error;});
      ensure(!existing, '此版本已经存在，请更换版本号；已有版本不会被覆盖');
      await fs.mkdir(staging);
      const packaged = await createPackage(skill.root, path.join(staging, 'skill.zip'), await this.configuration.secret());
      ensure(packaged.contentHash === approved.hash, '归档中的实际 Skill 内容与人工复核内容不符，未发布');
      ensure((await assertSkillApprovedContent(skill)).hash === approved.hash, 'Skill 在打包期间已有修改，未发布');
      const release: SkillRelease = {
        skillId: skill.id, title: skill.title, slug: skill.slug, template: skill.template,
        version: requestedVersion, releaseId: randomUUID(), createdAt: new Date().toISOString(),
        author: this.configuration.settings().author || '未署名', description: notes.trim() || skill.description,
        sha256: packaged.sha256, filesCount: packaged.filesCount, quality: {...skill.quality},
        review: skill.review?.version === skill.version ? {...skill.review} : undefined,
      };
      await atomicJson(path.join(staging, 'release.json'), release);
      ensure(sha256(await fs.readFile(path.join(staging, 'skill.zip'))) === release.sha256, '上传后校验失败，未发布');
      ensureCoded(await this.root() === root, NAS_CODE, 'NAS 连接发生变化，未发布');
      await fs.writeFile(path.join(staging, 'READY'), release.sha256, {flag: 'wx'});
      assertCurrent?.();
      await fs.rename(staging, final);
      return {...release, packagePath: path.join(final, 'skill.zip')};
    } finally {
      await fs.rm(staging, {recursive: true, force: true}).catch(() => {});
      const owner = await readJson<{token: string}>(path.join(lock, 'owner.json')).catch(() => undefined);
      if (owner?.token === token) await fs.rm(lock, {recursive: true, force: true}).catch(() => {});
    }
  }
  async packageFor(releaseId: string): Promise<SkillRelease> {
    const release = (await this.releases()).find(item => item.releaseId === releaseId);
    ensure(release?.packagePath, '版本不存在，NAS 可能已断开或库已刷新');
    const real = await fs.realpath(release.packagePath);
    const root = await this.root();
    ensure(real.startsWith(root + path.sep), '发布包路径越界');
    ensure(sha256(await fs.readFile(real)) === release.sha256, '下载包校验失败');
    return {...release, packagePath: real};
  }
}
