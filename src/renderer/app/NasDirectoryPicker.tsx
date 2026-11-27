import {useCallback, useEffect, useRef, useState} from 'react';
import {FolderOpen, RefreshCw} from 'lucide-react';
import type {NasLocation} from '../../shared/types';
import type {RunAction} from './shared';

export function NasDirectoryPicker({value, onChange, busy, run, discover, discovering}: {
  value: string; onChange: (directory: string) => void; busy: boolean; run: RunAction;
  discover: () => Promise<void>; discovering: boolean;
}) {
  const [locations, setLocations] = useState<NasLocation[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const revision = useRef(0);
  const previousDiscovery = useRef(discovering);
  const reload = useCallback(async () => {
    const current = ++revision.current;
    setLoading(true);
    try {
      const next = await window.studio.call('library.locations');
      if (current === revision.current) {setLocations(next); setError('');}
    } catch {
      if (current === revision.current) setError('无法读取 NAS 列表，可使用“浏览”选择。');
    } finally {if (current === revision.current) setLoading(false);}
  }, []);
  useEffect(() => {
    void reload();
    const onFocus = () => {void reload();};
    window.addEventListener('focus', onFocus);
    return () => {revision.current++; window.removeEventListener('focus', onFocus);};
  }, [reload]);
  useEffect(() => {
    if (previousDiscovery.current && !discovering) void reload();
    previousDiscovery.current = discovering;
  }, [discovering, reload]);
  return <div className="nas-picker">
    <div className="nas-picker-controls">
      <select aria-label="NAS 共享目录" value={value} disabled={busy} onChange={event => onChange(event.target.value)}>
        <option value="">{loading || discovering ? '正在查找 NAS…' : locations.length ? '选择共享文件夹' : '未发现已挂载的 NAS'}</option>
        {value && !locations.some(location => location.path === value) && <option value={value}>{value.split('/').filter(Boolean).at(-1)}（已选路径）</option>}
        {locations.map(location => <option key={location.path} value={location.path}>{location.name}</option>)}
      </select>
      <button type="button" className="button small" title="重新搜寻 NAS" aria-label="重新搜寻 NAS" disabled={busy || loading || discovering} onClick={() => void discover()}><RefreshCw size={14} className={loading || discovering ? 'spin' : undefined}/></button>
      <button type="button" className="button small" disabled={busy} onClick={async () => {
        const directory = await run('选择 NAS', () => window.studio.call('dialog.directory', {purpose: 'nas'}));
        if (directory) onChange(directory);
      }}><FolderOpen size={14}/>浏览</button>
    </div>
    {value && <p className="nas-picker-path" title={value}>{value}</p>}
    {error ? <p className="warning-text" role="alert">{error}</p> : !loading && !discovering && !locations.length && !value && <p className="field-hint">可在访达挂载共享目录，或直接浏览选择。</p>}
    <details className="nas-manual-path"><summary>手动输入路径</summary><input aria-label="手动输入 NAS 路径" value={value} disabled={busy} onChange={event => onChange(event.target.value)}/></details>
  </div>;
}
