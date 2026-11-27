export const localMovieSearchUrl = 'http://127.0.0.1:8787/';
export const legacyMovieSearchUrl = 'https://tv.bagiinlink.eu.org/';

function parseUrl(value: string): URL | undefined {
  try { return new URL(value); } catch { return undefined; }
}

export function isLocalMovieSearch(value: string): boolean {
  const url = parseUrl(value);
  if (!url) return false;
  return url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)
    && url.port === '8787' && url.pathname === '/' && !url.search && !url.hash;
}

/**
 * 选择影片检索地址：优先使用用户配置的地址，回退到本机服务。
 * 无法解析的配置值被忽略而不是抛错，避免启动期的无效设置直接中断应用。
 */
export function selectMovieSearchUrl(coreUrl?: string, productionUrl?: string): string {
  const legacyOrigin = new URL(legacyMovieSearchUrl).origin;
  for (const value of [coreUrl, productionUrl]) {
    if (!value) continue;
    const url = parseUrl(value);
    if (!url) continue;
    if (url.origin === legacyOrigin || isLocalMovieSearch(value)) continue;
    return url.toString();
  }
  return localMovieSearchUrl;
}

export function movieReferenceUrl(currentUrl: string, searchUrl: string): string {
  const current = parseUrl(currentUrl);
  if (!current) throw new Error('当前影片链接无效');
  const search = parseUrl(searchUrl);
  if (!search) throw new Error('影片检索地址无效，请检查设置。');
  if (current.origin === search.origin) {
    if (!['/watch', '/watch/', '/player.html'].includes(current.pathname))
      throw new Error('请先选择影片和集数，进入播放页后加入参考。');
    const direct = current.searchParams.get('url');
    if (!direct) throw new Error('尚未取得播放地址，请先选择集数。');
    return checkedMovieUrl(direct);
  }
  return checkedMovieUrl(currentUrl);
}

export function checkedMovieUrl(value: string): string {
  const url = parseUrl(value);
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password)
    throw new Error('当前影片链接无效');
  return url.toString();
}

export function movieSelection(currentUrl: string, searchUrl: string): {url: string} | {id: string; index: number; source: {key: string; name: string; url: string}} {
  const current = parseUrl(currentUrl);
  if (!current) throw new Error('当前影片链接无效');
  const search = parseUrl(searchUrl);
  if (!search) throw new Error('影片检索地址无效，请检查设置。');
  if (current.origin !== search.origin || current.searchParams.has('url'))
    return {url: movieReferenceUrl(currentUrl, searchUrl)};
  if (!['/watch', '/watch/'].includes(current.pathname)) throw new Error('请先选择影片和集数，进入播放页后加入参考。');
  const id = current.searchParams.get('id') || '';
  const index = Number(current.searchParams.get('index') || '0');
  const sourceUrl = current.searchParams.get('sourceUrl');
  if (!/^[\w-]+$/.test(id) || !Number.isSafeInteger(index) || index < 0 || !sourceUrl)
    throw new Error('尚未取得影片信息，请重新选择影片和集数。');
  return {id, index, source:{key:current.searchParams.get('source') || 'studio', name:'影片来源', url:checkedMovieUrl(sourceUrl)}};
}

/**
 * 解析单集播放地址。上游返回形如 `标题$https://...` 或直接是 http(s) 链接；
 * 两种格式都无法识别时给出明确错误，而不是抛出无信息的 TypeError。
 */
export function episodeMediaUrl(episode: string | undefined): string {
  if (!episode) throw new Error('当前集数没有可用的播放地址，请切换资源。');
  const trimmed = episode.trim();
  if (!trimmed) throw new Error('当前集数没有可用的播放地址，请切换资源。');
  const separator = trimmed.indexOf('$');
  const direct = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : separator >= 0 ? trimmed.slice(separator + 1).trim() : '';
  if (!direct) throw new Error('当前集数没有可用的播放地址，请切换资源。');
  return checkedMovieUrl(direct);
}
