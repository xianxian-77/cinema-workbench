import { useState } from "react";
import { FolderOpen, HardDrive, RefreshCw } from "lucide-react";
import type { ProjectStorageCheck } from "../../shared/storage-types";
import { Button, call, stamp, text } from "./shared";

export function ProjectStorage({ projectId }: { projectId: string }) {
  const [check, setCheck] = useState<ProjectStorageCheck | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [versionLabel,setVersionLabel]=useState('');
  const verify = async () => {
    setBusy("verify"); setError(""); setNotice("");
    try { setCheck(await call("storage.verify", { projectId })); }
    catch (error) { setError(text(error)); }
    finally { setBusy(""); }
  };
  const backup = async () => {
    setBusy("backup"); setError(""); setNotice("");
    try {
      await call("storage.backup", { projectId });
      setCheck(await call("storage.verify", { projectId }));
      setNotice("备份已写入 NAS，文件和清单校验通过。");
    } catch (error) { setError(text(error)); }
    finally { setBusy(""); }
  };
  const publish = async () => {
    setBusy('publish');setError('');setNotice('');
    try {
      await call('storage.publish',{projectId,versionLabel:versionLabel.trim()});
      setVersionLabel('');setNotice('固定版本已发布到 NAS；成员可在团队库导入独立副本。此操作不代表成片人审通过。');
    }catch(error){setError(text(error));}finally{setBusy('');}
  };
  return <details className="production-storage" onToggle={event => { if (event.currentTarget.open && !check && !busy) void verify(); }}>
    <summary><HardDrive size={15} />文件与备份</summary>
    <div className="production-storage-body">
      {check && <>
        <dl><div><dt>实际制作位置</dt><dd><code>{check.projectRoot}</code><button type="button" className="icon-button" aria-label="在访达显示项目目录" onClick={() => void window.studio.call("system.open", { path: check.projectRoot })}><FolderOpen size={15} /></button></dd></div><div><dt>项目记录</dt><dd><code>{check.metadataPath}</code></dd></div><div><dt>NAS 备份</dt><dd>{check.nas.connected ? check.backups.length ? "有项目备份" : "未备份" : "未连接"}<span className="production-note">{check.nas.detail}</span></dd></div></dl>
        <p className="production-storage-summary">已核验 {check.files.filter(file => file.state === "verified").length} 个文件{check.files.some(file => file.state === "missing") && ` · 缺失 ${check.files.filter(file => file.state === "missing").length} 个`}{check.files.some(file => ["external", "unsafe"].includes(file.state)) && ` · ${check.files.filter(file => ["external", "unsafe"].includes(file.state)).length} 项未纳入备份`}</p>
      </>}
      <div className="button-row"><Button disabled={!!busy} onClick={() => void verify()}><RefreshCw size={14} className={busy === "verify" ? "spin" : ""} />{busy === "verify" ? "核验中…" : "重新核验"}</Button>{check?.nas.connected && <Button disabled={!!busy} onClick={() => void backup()}>{busy === "backup" ? "正在备份并校验…" : "备份到 NAS"}</Button>}</div>
      {check?.nas.connected&&<details><summary>发布固定项目版本</summary><p>包含全部分集与共享素材，要求依赖完整。成员导入独立副本，已有版本保留；不会自动确认制作质量。</p><label>版本名称<input value={versionLabel} maxLength={120} onChange={event=>setVersionLabel(event.target.value)} disabled={!!busy}/></label><Button disabled={!!busy||!versionLabel.trim()} onClick={()=>void publish()}>{busy==='publish'?'正在核验并发布…':'发布到 NAS'}</Button></details>}
      {error && <p className="production-task-error" role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {check && <>
        <details className="production-storage-files"><summary>文件位置与核验结果 · {stamp(check.checkedAt)}</summary><ul>{check.files.map((file, index) => <li key={index}><div><strong>{file.label}</strong><span className={`production-chip ${file.state === "verified" ? "" : "warning"}`}>{{ verified: "已校验", missing: "文件缺失", external: "外部引用", unsafe: "未通过" }[file.state]}</span></div><code>{file.path}</code>{file.sha256 && <small>SHA256 {file.sha256}</small>}{file.detail && <p>{file.detail}</p>}</li>)}</ul></details>
        {!!check.backups.length && <details><summary>恢复备份 · {check.backups.length} 份</summary><ul className="production-storage-backups">{check.backups.map(backup => <li key={backup.id}><div><strong>{stamp(backup.createdAt)}</strong><span>{backup.files} 个文件{backup.omitted > 0 && ` · ${backup.omitted} 项未包含`}</span><code>{backup.path}</code></div><Button disabled={!!busy} onClick={async () => {
          // 恢复会写入新的项目目录并可能影响已有进度，先明确确认。
          if (!window.confirm(`把这份备份恢复为新项目？会新建项目记录并写入本地文件，当前项目不受影响。`)) return;
          setBusy("restore"); setError(""); setNotice("");
          try { await call("storage.restore", { projectId, backupId: backup.id }); setNotice("已恢复为新项目，可在项目列表查看。"); }
          catch (error) { setError(text(error)); }
          finally { setBusy(""); }
        }}>恢复为新项目</Button></li>)}</ul></details>}
      </>}
    </div>
  </details>;
}
