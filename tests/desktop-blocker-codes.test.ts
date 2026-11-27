import {test} from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {Store} from '../src/main/core/store';
import {createAssistantTools} from '../src/main/production/assistant-tools';
import {blockerMessage, desktopBlockerFor, desktopBlockerIn, desktopBlockerOf, desktopBlockerOfError} from '../src/main/production/assistant-blockers';
import {workbenchFailure} from '../src/main/production/errors';
import {Library} from '../src/main/core/library';
import {createMovieCatalog} from '../src/main/movie-catalog';
import {CodedError, DESKTOP_BLOCKER_CODES, errorCode} from '../src/shared/desktop-blocker-codes';
import type {ProductionRuntime} from '../src/main/production/contracts';
import type {ProductionProject} from '../src/shared/production-types';
import type {Settings} from '../src/shared/types';

/**
 * 桌面专属阻塞必须按**稳定错误码**识别，而不是按中文文案。
 *
 * 这组回归测试的核心断言是：
 * 只要错误码还在，哪怕中文文案被改写成完全不同的句子，
 * 手机端依然要给出「缺什么、去桌面做什么」的中文说明。
 */

/** 构造一个最小可用的助手运行时。 */
async function runtimeFixture() {
  const directory = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'studio-blocker-codes-')));
  const root = path.join(directory, 'projects');
  await fs.mkdir(root, {recursive: true});
  const store = new Store(path.join(directory, 'store'));
  let counter = 0;
  const projects = new Map<string, ProductionProject>();
  const runtime = {
    store,
    root,
    uid: () => `project-${++counter}`,
    timestamp: () => new Date().toISOString(),
    getProject: (id: unknown) => {
      const project = projects.get(String(id));
      if (!project) throw new Error(`missing project ${String(id)}`);
      return project;
    },
    projectRoot: (id: unknown) => path.join(root, String(id)),
    resolveAsset: async (_id: unknown, filePath: string) => ({filename: path.join(root, filePath)}),
    saveProject: (project: ProductionProject) => {
      projects.set(project.id, project);
      store.put('project', project.id, project);
      return project;
    },
    resetStages: () => {},
    busyProjects: new Set<string>(),
    closeStoreWhenIdle: () => {},
    settings: {image: {size: '1024x1024'}},
    options: {
      dataDir: directory,
      core: {
        call: async () => ({}),
        runProduction: async () => ({text: '{}'}),
      },
    },
  } as unknown as ProductionRuntime;
  return {directory, runtime, cleanup: async () => {store.close(); await fs.rm(directory, {recursive: true, force: true});}};
}

test('NAS／影片源／生图服务三个阻塞都按错误码给出中文桌面操作说明', () => {
  const nas = desktopBlockerFor(DESKTOP_BLOCKER_CODES.nasLibrary);
  assert.ok(nas);
  assert.equal(nas.id, 'nas-not-mounted');
  assert.match(blockerMessage(nas), /访达/);
  assert.match(blockerMessage(nas), /桌面工作台|在 Mac 上/);

  const movie = desktopBlockerFor(DESKTOP_BLOCKER_CODES.movieSource);
  assert.ok(movie);
  assert.equal(movie.id, 'movie-source-disabled');
  assert.match(blockerMessage(movie), /影片检索/);
  assert.match(blockerMessage(movie), /源管理/);

  const image = desktopBlockerFor(DESKTOP_BLOCKER_CODES.imageService);
  assert.ok(image);
  assert.equal(image.id, 'image-service-not-ready');
  assert.match(blockerMessage(image), /图片服务/);
  assert.match(blockerMessage(image), /设置/);

  // 不认识的错误码不应被当成阻塞。
  assert.equal(desktopBlockerFor('SOMETHING_ELSE'), undefined);
  assert.equal(desktopBlockerFor(undefined), undefined);
});

test('关键断言：中文文案被改写后，阻塞依然按错误码被识别', () => {
  // 三种完全不同的改写，与原始文案没有任何共同关键词。
  const reworded = [
    {code: DESKTOP_BLOCKER_CODES.nasLibrary, message: '共享卷当前不可达，请改用桌面端重新建立连接。'},
    {code: DESKTOP_BLOCKER_CODES.movieSource, message: '检索通道里一个可用源都没有。'},
    {code: DESKTOP_BLOCKER_CODES.imageService, message: '视觉验证环节缺少渲染后端。'},
  ];
  for (const item of reworded) {
    const error = new CodedError(item.code, item.message);
    const blocker = desktopBlockerOfError(error);
    assert.ok(blocker, `错误码 ${item.code} 必须被识别，即使文案被改写`);
    assert.equal(errorCode(error), item.code);
    // 文案只是附带的「原始信息」，说明本身必须是稳定的中文操作指引。
    assert.match(blockerMessage(blocker), /桌面工作台|在 Mac 上/);
    assert.match(blockerMessage(blocker), /原始信息/);
    assert.match(blockerMessage(blocker), new RegExp(item.message.slice(0, 6)));
  }
  // 同样地，改写后的文案在返回值里也要能被识别。
  for (const item of reworded) {
    const blocker = desktopBlockerIn({detail: item.message, blockerCode: item.code});
    assert.ok(blocker, `返回值里的错误码 ${item.code} 必须被识别，即使文案被改写`);
  }
});

test('兼容兜底：没有可识别错误码、但文案匹配旧阻塞时仍然被识别', () => {
  // 旧版本写进缓存的结果没有错误码，只能靠文案识别。
  const legacy = desktopBlockerOf('NAS 未挂载；请先在访达重新连接，不能发布到同名本地文件夹');
  assert.ok(legacy);
  assert.equal(legacy.id, 'nas-not-mounted');

  const legacyMovie = desktopBlockerOf('没有已启用的影片源，请在影片检索的源管理中选择来源。');
  assert.ok(legacyMovie);
  assert.equal(legacyMovie.id, 'movie-source-disabled');

  const legacyImage = desktopBlockerOf('影视工作台图片服务尚未准备好，请先配置图片服务后重试。');
  assert.ok(legacyImage);
  assert.equal(legacyImage.id, 'image-service-not-ready');

  // 未知错误码 + 匹配旧文案 → 走兼容兜底。
  const fallback = desktopBlockerOfError(new CodedError('UNKNOWN_CODE', '没有已启用的影片源，请在影片检索的源管理中选择来源。'));
  assert.ok(fallback);
  assert.equal(fallback.id, 'movie-source-disabled');

  // 完全无关的文案不产生阻塞。
  assert.equal(desktopBlockerOf('影片服务正常返回了 3 条结果'), undefined);
  assert.equal(desktopBlockerIn({detail: '正常结果'}), undefined);
});

test('核心层 NAS 失败带上稳定错误码，且总览结果也带码', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-library-code-'));
  try {
    let settings: Settings = {
      author: '', workspacePath: directory,
      provider: {baseUrl: '', model: '', hasKey: false},
      nasPath: '', nasId: '', movieSearchUrl: '', keyStorage: 'none',
    };
    const library = new Library({settings: () => settings, saveSettings: value => {settings = value;}, secret: async () => undefined});

    // 未选择 NAS 时 root() 抛出的错误必须带码。
    await assert.rejects(library.root(), error => errorCode(error) === DESKTOP_BLOCKER_CODES.nasLibrary);

    // 总览用返回值报告不可用，也必须带码。
    const overview = await library.overview();
    assert.equal(overview.connected, false);
    assert.equal(overview.blockerCode, DESKTOP_BLOCKER_CODES.nasLibrary);

    // 连接测试失败同样带码。
    const failed = await library.test(path.join(directory, 'not-exists'));
    assert.equal(failed.passed, false);
    assert.equal(failed.blockerCode, DESKTOP_BLOCKER_CODES.nasLibrary);
  } finally {await fs.rm(directory, {recursive: true, force: true});}
});

test('核心层影片源失败带上稳定错误码，没有可用源时结果也带码', async () => {
  const deployment = 'https://movies.example/workbench/';
  // 服务返回 401：影片源不可用。
  const unauthorized = createMovieCatalog({
    prepare: async () => ({url: deployment, local: false}),
    configuration: async () => ({customAPIs: [{key: 'custom_0', name: '源', url: 'https://source.example/api'}], selectedKeys: ['custom_0']}),
    request: async () => new Response('private', {status: 401}),
  });
  await assert.rejects(unauthorized.search('电影'), error => errorCode(error) === DESKTOP_BLOCKER_CODES.movieSource);
  await assert.rejects(unauthorized.detail('custom_0', '1'), error => errorCode(error) === DESKTOP_BLOCKER_CODES.movieSource);

  // 没有启用任何源：不抛异常，但结果里必须带码。
  const empty = createMovieCatalog({
    prepare: async () => ({url: deployment, local: false}),
    configuration: async () => ({}),
    request: async () => Response.json({defaultSources: []}),
  });
  const result = await empty.search('对标影片');
  assert.equal(result.movies.length, 0);
  assert.equal((result as unknown as {blockerCode?: string}).blockerCode, DESKTOP_BLOCKER_CODES.movieSource);
});

test('手机端工具调用：影片源阻塞按错误码给出说明，不依赖文案', async () => {
  const f = await runtimeFixture();
  try {
    const tools = createAssistantTools(f.runtime, async () => ({}));
    (f.runtime.options as {movies?: unknown}).movies = {
      // 故意用一句与旧文案完全不同的说明。
      search: async () => ({query: 'x', sources: [], movies: [], failures: [], detail: '检索通道里一个可用源都没有。', blockerCode: DESKTOP_BLOCKER_CODES.movieSource}),
      detail: async () => {throw new CodedError(DESKTOP_BLOCKER_CODES.movieSource, '检索通道当前不可达。');},
    };
    await assert.rejects(
      tools.execute('movies.search', {query: 'x'}, {senderId: 'owner'}),
      /没有已启用的影片源[\s\S]*源管理/,
    );
    await assert.rejects(
      tools.execute('movies.detail', {sourceId: 'custom_0', id: '1'}, {senderId: 'owner'}),
      /没有已启用的影片源[\s\S]*源管理/,
    );
  } finally {await f.cleanup();}
});

test('手机端工具调用：核心层 NAS 错误按错误码给出说明，不依赖文案', async () => {
  const f = await runtimeFixture();
  try {
    const tools = createAssistantTools(f.runtime, async () => ({}));
    (f.runtime.options.core.call as unknown) = async (action: string) => {
      if (action === 'library.publish') throw new CodedError(DESKTOP_BLOCKER_CODES.nasLibrary, '共享卷当前不可达，请改用桌面端重新建立连接。');
      return {};
    };
    await assert.rejects(
      tools.execute('library.publish', {id: 'skill-1', version: '1.0.0'}, {senderId: 'owner', approved: true}),
      /团队库（NAS）当前不可用[\s\S]*访达/,
    );
  } finally {await f.cleanup();}
});

test('边界不被抹平：核心层的错误码穿过 core → production 后仍然可读', async () => {
  const f = await runtimeFixture();
  try {
    const tools = createAssistantTools(f.runtime, async () => ({}));
    // 模拟 core.call 直接把带码错误抛出来（核心层不做包装）。
    (f.runtime.options.core.call as unknown) = async (action: string) => {
      if (action === 'library.initialize') throw new CodedError(DESKTOP_BLOCKER_CODES.nasLibrary, '共享卷当前不可达。');
      return {};
    };
    const error = await tools.execute('library.initialize', {}, {senderId: 'owner', approved: true}).then(() => undefined, (caught: unknown) => caught);
    assert.ok(error instanceof Error);
    // 阻塞说明是中文桌面操作指引。
    assert.match((error as Error).message, /团队库（NAS）当前不可用[\s\S]*访达/);
    // 关键：错误码没有被替换成 UNEXPECTED_ERROR。
    assert.equal((error as {code?: string}).code, 'DESKTOP_ONLY_BLOCKER');

    // workbenchFailure 是助手写历史记录用的归一化函数，
    // 它过去会把核心层带码错误抹平成 UNEXPECTED_ERROR；现在必须保留 code。
    const failure = workbenchFailure(new CodedError(DESKTOP_BLOCKER_CODES.nasLibrary, '共享卷当前不可达。'));
    assert.equal(failure.code, DESKTOP_BLOCKER_CODES.nasLibrary);
    assert.notEqual(failure.code, 'UNEXPECTED_ERROR');
    // 没有错误码的错误仍然归一化成 UNEXPECTED_ERROR。
    assert.equal(workbenchFailure(new Error('普通内部错误')).code, 'UNEXPECTED_ERROR');
  } finally {await f.cleanup();}
});

test('skills.try 的视觉验证失败把错误码带在返回值里，不靠 result.md 文案', async () => {
  const f = await runtimeFixture();
  try {
    const trialRoot=path.join(f.directory,'trial');
    await fs.mkdir(trialRoot);
    await fs.writeFile(path.join(trialRoot,'result.md'),'[视觉验证未完成]\n视觉验证环节缺少渲染后端。');
    const tools = createAssistantTools(f.runtime, async () => ({}));
    (f.runtime.options.core.call as unknown) = async (action: string) => {
      if (action === 'skills.try') {
        return {
          // 故意用一句与旧文案完全不同的说明：旧的正则识别不到它。
          text: '[视觉验证未完成]\n视觉验证环节缺少渲染后端。',
          prompt: 'p', images: [], referenceCount: 0, files: ['result.md'], root: trialRoot,
          blockerCode: DESKTOP_BLOCKER_CODES.imageService,
        };
      }
      return {};
    };
    const result = await tools.execute('skills.try', {id: 'skill-1', prompt: 'x'}, {senderId: 'owner'});
    const value = result.value as Record<string, unknown>;
    assert.ok(value.desktopBlocker, '视觉验证失败必须附带桌面操作说明');
    const blocker = value.desktopBlocker as {id: string; message: string};
    assert.equal(blocker.id, 'image-service-not-ready');
    assert.match(blocker.message, /图片服务/);
    assert.match(blocker.message, /设置/);
  } finally {await f.cleanup();}
});
