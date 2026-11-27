import {call} from '../../app/production-client';
import { useCallback, useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import type { ProjectBackupInfo } from "../../../shared/storage-types";
import type { RunAction } from "../../app/shared";
import { time } from "../../app/shared";

export function ProjectBackups({ connected, libraryId, busy, run, onRestored, embedded=false }: { embedded?: boolean; connected: boolean; libraryId: string; busy: boolean; run: RunAction; onRestored: () => void }) {
  const [backups, setBackups] = useState<ProjectBackupInfo[] | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [opened,setOpened]=useState(embedded);
  const [loading, setLoading] = useState(false);
  const [channel,setChannel]=useState<'backup'|'release'>('backup');
  const refresh = useCallback(async () => {
    setLoading(true); setError(""); setNotice("");
    try { setBackups(await call(channel === 'release' ? 'storage.releases' : 'storage.catalog')); }
    catch (error) { setError(error instanceof Error ? error.message : String(error)); setBackups(null); }
    finally { setLoading(false); }
  }, [channel]);
  useEffect(() => {
    setBackups(null); setError(""); setNotice("");
    if (connected&&opened) void refresh();
  }, [libraryId, connected, opened, refresh]);
  const body=<div>
    <div className="button-row"><button type="button" className="button small" aria-pressed={channel==='backup'} disabled={busy||loading} onClick={()=>setChannel('backup')}>项目备份</button><button type="button" className="button small" aria-pressed={channel==='release'} disabled={busy||loading} onClick={()=>setChannel('release')}>固定项目版本</button></div>
    <div className="library-project-backup-toolbar"><p>从 NAS 恢复为新项目，保留当前项目。</p><button className="button small" disabled={!connected || busy || loading} onClick={() => void refresh()}><RefreshCw size={14} className={loading ? "spin" : ""} />{loading ? "正在读取…" : "读取备份"}</button></div>
    {!connected && <p className="library-offline-note">连接 NAS 后可以读取项目备份。</p>}
    {error && <p role="alert" className="library-error">{error}</p>}
    {notice && <p role="status">{notice}<button className="text-button" onClick={onRestored}>查看项目</button></p>}
    {backups && !backups.length && <p className="library-offline-note">{channel==='release'?'暂无固定项目版本。':'暂无项目备份。'}</p>}
    {connected && backups && <ul className="library-project-backup-list">{backups.map(backup => <li key={`${backup.projectId}:${backup.id}`}><div><strong>{backup.title}{backup.versionLabel&&` · ${backup.versionLabel}`}</strong><span>{time(backup.createdAt)} · {backup.episodeCount||1} 集 · {backup.files} 个文件{backup.omitted > 0 && ` · ${backup.omitted} 项未包含`}</span><details><summary>备份位置</summary><code>{backup.path}</code></details></div><button className="button small" disabled={busy || loading} onClick={() => void run(channel==='release'?'导入固定项目版本':"恢复项目备份", async () => {
      const restored = await (channel === 'release' ? call('storage.import', {projectId: backup.projectId, releaseId: backup.id}) : call('storage.restore', {projectId: backup.projectId, backupId: backup.id}));
      setNotice(`「${backup.title}」已恢复为新项目。`);
      return restored;
    })}>{channel==='release'?'导入为新项目':'恢复为新项目'}</button></li>)}</ul>}
  </div>;
  return embedded?<section className="library-project-backups team-backups">{body}</section>:<details className="library-project-backups" onToggle={e=>setOpened(e.currentTarget.open)}><summary>项目备份</summary>{body}</details>;
}
