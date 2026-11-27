import { checkedMovieUrl, episodeMediaUrl } from '../shared/movies';
import {DESKTOP_BLOCKER_CODES, CodedError} from '../shared/desktop-blocker-codes';
import type { MovieLocation } from '../shared/types';

interface MovieSource {key: string; name: string; url: string; detail?: string; isAdult?: boolean;}
interface MovieCatalogOptions {
  prepare(): Promise<MovieLocation>;
  request(url: string, init?: RequestInit): Promise<Response>;
  configuration(url: string): Promise<unknown>;
}
export interface MovieMatch {
  sourceId: string; sourceName: string; id: string; title: string;
  year: string; type: string; area: string; cover?: string; remarks: string;
}
/** 影片源不可用的稳定错误码；手机端按码识别桌面专属阻塞，不看文案。 */
const MOVIE_CODE = DESKTOP_BLOCKER_CODES.movieSource;

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
function text(value: unknown, limit = 500): string {
  return typeof value === 'string' ? value.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, limit) : '';
}
function httpUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 6000) return;
  try {return checkedMovieUrl(value);} catch {return;}
}
function source(value: unknown): MovieSource | undefined {
  const row = object(value);
  const url = httpUrl(row.url);
  if (!url || typeof row.key !== 'string' || !/^[\w-]{1,160}$/.test(row.key)) return;
  return {key: row.key, name: text(row.name, 120) || row.key, url, detail: httpUrl(row.detail), isAdult: row.isAdult === true};
}
function subscriptionKey(value: string): string {
  let hash = 5381;
  for (let index = 0; index < value.length; index++) hash = ((hash << 5) + hash + value.charCodeAt(index)) >>> 0;
  return `sub_${hash.toString(36)}`;
}

export function selectedMovieSources(configuration: unknown, defaults: unknown): {sources: MovieSource[]; filterAdult: boolean} {
  const config = object(configuration);
  const state = object(config.state || config);
  const custom = Array.isArray(state.customAPIs) ? state.customAPIs.map(source).filter((item): item is MovieSource => Boolean(item)) : [];
  const configuredDefaults = Array.isArray(defaults) ? defaults.map(source).filter((item): item is MovieSource => Boolean(item)) : [];
  const filterAdult = state.yellowFilter !== false;
  const selected = new Set(Array.isArray(state.selectedKeys) ? state.selectedKeys.filter((item): item is string => typeof item === 'string') : []);
  const seen = new Set(Array.isArray(state.envKeysSeen) ? state.envKeysSeen : []);
  for (const entry of configuredDefaults) if (!seen.has(entry.key) && !(filterAdult && entry.isAdult)) selected.add(entry.key);
  const disabledSubscriptions = (Array.isArray(state.subscriptions) ? state.subscriptions : []).map(object)
    .filter(entry => entry.enabled === false && typeof entry.url === 'string').map(entry => subscriptionKey(String(entry.url)));
  const health = object(state.sourceHealth);
  const unique = new Map<string, MovieSource>();
  for (const entry of [...custom, ...configuredDefaults]) {
    const status = object(health[entry.key]);
    if (!selected.has(entry.key) || (filterAdult && entry.isAdult) || status.permanent === true || Number(status.disabledUntil) > Date.now()) continue;
    if (disabledSubscriptions.some(prefix => entry.key === prefix || entry.key.startsWith(prefix + '_'))) continue;
    if (!unique.has(entry.key)) unique.set(entry.key, entry);
  }
  return {sources: [...unique.values()].slice(0, 50), filterAdult};
}

async function json(response: Response): Promise<Record<string, unknown>> {
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    if (response.status === 401) throw new CodedError(MOVIE_CODE, '影片服务需要登录，请先在工作台的影片检索中完成登录。');
    throw new CodedError(MOVIE_CODE, `影片服务请求失败（HTTP ${response.status}），请检查服务连接。`);
  }
  const reader = response.body?.getReader();
  if (!reader) throw new CodedError(MOVIE_CODE, '影片服务没有返回数据。');
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const result = await reader.read();
      if (result.done) break;
      bytes += result.value.byteLength;
      if (bytes > 4 * 1024 * 1024) throw new CodedError(MOVIE_CODE, '影片服务返回内容过大，请缩小搜索范围。');
      chunks.push(result.value);
    }
  } finally {await reader.cancel().catch(() => undefined);}
  try {return object(JSON.parse(Buffer.concat(chunks).toString('utf8')));}
  catch {throw new CodedError(MOVIE_CODE, '影片服务返回格式无效，请检查 LibreTV 版本。');}
}

export function createMovieCatalog(options: MovieCatalogOptions) {
  async function endpoint(base: string, route: string, init?: RequestInit): Promise<Record<string, unknown>> {
    try {
      return await json(await options.request(new URL(route, base.endsWith('/') ? base : base + '/').href, {
        ...init, signal: AbortSignal.timeout(25000), redirect: 'error',
      }));
    } catch (error) {
      // 已经带码的影片源错误直接上抛，不要被改写成通用超时文案。
      if (error instanceof CodedError) throw error;
      throw new CodedError(MOVIE_CODE, '影片服务连接超时或不可访问，请稍后重试。');
    }
  }
  async function setup() {
    const location = await options.prepare();
    const status = await endpoint(location.url, 'api/status');
    const configured = await options.configuration(location.url);
    return {location, ...selectedMovieSources(configured, status.defaultSources)};
  }
  return {
    async search(query: string) {
      if (typeof query !== 'string' || !query.trim() || query.trim().length > 100) throw new Error('影片检索关键词应为 1–100 个字。');
      const {location, sources, filterAdult} = await setup();
      if (!sources.length) return {query: query.trim(), sources: [], movies: [], failures: [], detail: '没有已启用的影片源，请在影片检索的源管理中选择来源。', blockerCode: MOVIE_CODE};
      const result = await endpoint(location.url, 'api/search', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({wd: query.trim(), sources, filterAdult})});
      if (!Array.isArray(result.list)) throw new CodedError(MOVIE_CODE, '影片服务返回格式无效，请检查 LibreTV 版本。');
      const known = new Map(sources.map(entry => [entry.key, entry]));
      const movies: MovieMatch[] = [];
      for (const value of result.list.slice(0, 100)) {
        const row = object(value);
        const entry = known.get(String(row.sourceKey));
        const id = String(row.vodId ?? '');
        if (!entry || !/^[\w-]{1,160}$/.test(id) || !text(row.name)) continue;
        movies.push({sourceId: entry.key, sourceName: entry.name, id, title: text(row.name), year: text(row.year, 50), type: text(row.typeName, 120), area: text(row.area, 100), cover: httpUrl(row.pic), remarks: text(row.remarks)});
      }
      const failures = (Array.isArray(result.failures) ? result.failures : []).map(object).filter(row => known.has(String(row.sourceKey)))
        .map(row => ({sourceId: String(row.sourceKey), sourceName: known.get(String(row.sourceKey))!.name, detail: row.timedOut === true ? '该来源查询超时' : '该来源查询失败'}));
      return {query: query.trim(), sources: sources.map(entry => ({id: entry.key, name: entry.name})), movies, failures,
        detail: movies.length ? `找到 ${movies.length} 项影片；尚未检查播放可用性或分析影片风格。` : failures.length === sources.length ? '影片源查询失败，未取得搜索结果。' : '当前已启用的影片源没有匹配结果。'};
    },
    async detail(sourceId: string, id: string) {
      if (!/^[\w-]{1,160}$/.test(sourceId) || !/^[\w-]{1,160}$/.test(id)) throw new Error('影片或来源编号无效，请使用实际搜索结果中的编号。');
      const {location, sources} = await setup();
      const entry = sources.find(item => item.key === sourceId);
      if (!entry) throw new Error('这个影片源已停用或不存在，请重新搜索。');
      const params = new URLSearchParams({id, source: JSON.stringify(entry)});
      const result = await endpoint(location.url, `api/detail?${params}`);
      if (!Array.isArray(result.episodes)) throw new CodedError(MOVIE_CODE, '影片服务返回格式无效，请检查 LibreTV 版本。');
      const info = object(result.videoInfo);
      const episodes = result.episodes.slice(0, 1000).flatMap((value, index) => {
        try {return typeof value === 'string' ? [{index, name: `第 ${index + 1} 集`, url: episodeMediaUrl(value)}] : [];} catch {return [];}
      });
      if (!episodes.length) throw new Error('这部影片尚未返回有效播放地址，请切换来源。');
      return {sourceId, sourceName: entry.name, id, title: text(info.title), year: text(info.year, 50), type: text(info.typeName, 120), cover: httpUrl(info.cover), description: text(info.desc, 3000), director: text(info.director), actors: text(info.actor), episodes,
        detail: '已取得播放链接；可加入项目参考后采样。链接可访问性和影片内容仍须实际读取验证。'};
    },
  };
}
