import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, CircleAlert, Film, House, Plus, RefreshCw } from 'lucide-react';
import type { MovieLocation } from '../../shared/types';
import { movieSelection } from '../../shared/movies';
import { useDialogFocus } from '../production/shared';
import { Spinner } from './shared';
import { movieWorkspaceCss } from './movie-appearance';

export function MovieSearchDialog({onClose, onHome, onPick, onSettings}: {
  onClose(): void;
  onHome(): void;
  onPick(url: string): void;
  onSettings(): void;
}) {
  const dialog = useDialogFocus<HTMLDivElement>(true, onClose);
  const view = useRef<Electron.WebviewTag>(null);
  const revision = useRef(0);
  const [location, setLocation] = useState<MovieLocation | null>(null);
  const [initialUrl, setInitialUrl] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [pickError, setPickError] = useState('');
  const [picking, setPicking] = useState(false);
  const [canPick, setCanPick] = useState(false);
  const [navigation, setNavigation] = useState({back: false, forward: false});
  const prepare = useCallback(async () => {
    const request = ++revision.current;
    setLocation(null);
    setLoading(true);
    setError('');
    setPickError('');
    setCanPick(false);
    setNavigation({back: false, forward: false});
    try {
      const next = await window.studio.call('movies.prepare');
      if (request === revision.current) {
        let initial = next.url;
        try {
          const saved = new URL(localStorage.getItem('studio.movie.lastUrl') || next.url);
          if (saved.origin === new URL(next.url).origin && ['/', '/watch', '/watch/'].includes(saved.pathname)) initial = saved.href;
        } catch {}
        setInitialUrl(initial);
        setLocation(next);
      }
    } catch (failure) {
      if (request === revision.current) {
        setLoading(false);
        setError(failure instanceof Error ? failure.message : String(failure));
      }
    }
  }, []);
  useEffect(() => {
    void prepare();
    return () => { revision.current++; };
  }, [prepare]);
  useEffect(() => {
    const browser = view.current;
    if (!browser || !location) return;
    let timer: ReturnType<typeof setTimeout>;
    const start = () => {
      clearTimeout(timer);
      setLoading(true);
      setPickError('');
      timer = setTimeout(() => {
        setLoading(false);
        setError('影片页面响应超时，请检查网络后重试。');
      }, 30000);
    };
    const ready = () => {
      clearTimeout(timer);
      setLoading(false);
      setNavigation({back: browser.canGoBack(), forward: browser.canGoForward()});
      const current = browser.getURL();
      try { movieSelection(current, location.url); setCanPick(true); }
      catch { setCanPick(false); }
      try {
        if (new URL(current).origin === new URL(location.url).origin)
          localStorage.setItem('studio.movie.lastUrl', current);
      } catch {}
    };
    const style = () => {
      if (location.local) void browser.insertCSS(movieWorkspaceCss).catch(() => undefined);
      ready();
    };
    const fail = (event: Electron.DidFailLoadEvent) => {
      if (!event.isMainFrame || event.errorCode === -3) return;
      clearTimeout(timer);
      setLoading(false);
      setError(`无法打开影片服务（${event.errorCode}），请重试或检查服务地址。`);
    };
    browser.addEventListener('did-start-loading', start);
    browser.addEventListener('dom-ready', style);
    browser.addEventListener('did-stop-loading', ready);
    browser.addEventListener('did-navigate-in-page', ready);
    browser.addEventListener('did-fail-load', fail);
    start();
    return () => {
      clearTimeout(timer);
      browser.removeEventListener('did-start-loading', start);
      browser.removeEventListener('dom-ready', style);
      browser.removeEventListener('did-stop-loading', ready);
      browser.removeEventListener('did-navigate-in-page', ready);
      browser.removeEventListener('did-fail-load', fail);
    };
  }, [location]);
  const pick = async () => {
    const request = revision.current;
    setPicking(true);
    setPickError('');
    try {
      if (!location || !view.current) return;
      const current = view.current.getURL();
      const result = await window.studio.call('movies.reference', {url:current});
      if (request !== revision.current) return;
      if (view.current?.getURL() !== current) throw new Error('影片或集数已切换，请重新加入参考。');
      onPick(result.url);
    } catch (failure) {
      if (request === revision.current) setPickError(failure instanceof Error ? failure.message : '当前影片链接无效');
    } finally {if (request === revision.current) setPicking(false);}
  };
  const home = async () => {
    if (!location || !view.current) return;
    const request = ++revision.current;
    setError('');
    setPickError('');
    setCanPick(false);
    setPicking(false);
    setLoading(true);
    try {
      await view.current.loadURL(location.url);
    } catch (failure) {
      if (request === revision.current) {
        setLoading(false);
        setError(failure instanceof Error ? failure.message : '暂时无法返回影片主页，请重试。');
      }
    }
  };
  return <div className="movie-overlay" role="dialog" aria-modal="true" aria-labelledby="movie-heading" ref={dialog} tabIndex={-1}>
    <div className="movie-shell">
      <header className="movie-toolbar">
        <div className="movie-title"><button type="button" className="movie-app-home" aria-label="返回主页" title="返回主页" onClick={onHome}><House size={18}/></button><Film size={17}/><strong id="movie-heading">影片检索</strong><span>{error ? '连接失败' : location ? '已连接' : '连接中'}</span></div>
        <div className="button-row">
          <button type="button" className="button small" disabled={!location} onClick={() => void home()}><Film size={15}/>影片首页</button>
          {location?.local && !canPick && !error && <button type="button" className="button small" disabled={loading} onClick={async () => {
            try {
              const opened = await view.current?.executeJavaScript(`(() => { const button = document.querySelector('header button[aria-label="设置"]'); if (!button) return false; button.click(); return true; })()`);
              if (!opened) setPickError('请返回搜索页后配置影片源。');
            } catch {setPickError('暂时无法打开影片源，请刷新后重试。');}
          }}>影片源</button>}
          <button type="button" className="icon-button" aria-label="后退" disabled={!navigation.back || !!error} onClick={() => view.current?.goBack()}><ArrowLeft size={16}/></button>
          <button type="button" className="icon-button" aria-label="前进" disabled={!navigation.forward || !!error} onClick={() => view.current?.goForward()}><ArrowRight size={16}/></button>
          {!error&&<button type="button" className="icon-button" aria-label="刷新影片检索" onClick={() => void prepare()}><RefreshCw size={15}/></button>}
          <button type="button" className="button small primary" disabled={!canPick || loading || picking || !!error} title={!canPick ? '选择影片和集数后加入参考' : undefined} onClick={() => void pick()}><Plus size={14}/>{picking ? '正在提取…' : '加入参考'}</button>

        </div>
      </header>
      <div className="movie-content">
        {location && <webview ref={view} className="movie-webview" style={error ? {visibility:'hidden'} : undefined} src={initialUrl} partition="persist:libretv" webpreferences="contextIsolation=yes, nodeIntegration=no, sandbox=yes"/>}
        {loading && !error && <div className="movie-loading" role="status"><Spinner label={location ? '正在加载影片…' : '正在连接影片服务…'}/></div>}
        {error && <div className="movie-unavailable" role="alert"><div className="movie-empty-art"><Film size={62}/><CircleAlert size={24}/></div><h2>影片检索暂时不可用</h2><p>{error}</p><div className="button-row"><button type="button" className="button primary" onClick={() => void prepare()}>重试</button><button type="button" className="button" onClick={onSettings}>服务地址</button></div></div>}
      </div>
      <footer className="movie-footer"><span role="status">{pickError || '选择影片和集数后，加入项目参考。'}</span></footer>
    </div>
  </div>;
}
