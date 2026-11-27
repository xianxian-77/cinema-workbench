import {useState} from 'react';
import {ArchiveRestore,Folder,Search} from 'lucide-react';
import {RemovalButton,RemovalIcon} from '../app/RemovalButton';
import type {ProductionProjectSummary} from '../../shared/production-types';
import {ScriptDialog} from './frame/ScriptDialog';

export function ProjectTrash({items,busy,error,cleanup,onRetry,onClose,onRestore,onPurge}:{items:ProductionProjectSummary[];busy:boolean;error:string;cleanup:number;onRetry:()=>void;onClose:()=>void;onRestore:(item:ProductionProjectSummary)=>void;onPurge:(item:ProductionProjectSummary)=>void}){
  const [query,setQuery]=useState(''),results=items.filter(item=>item.title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  return <ScriptDialog title="回收站" busy={busy} onClose={onClose} footer={null} showCancel={false}>
    {items.length>5&&<label className="trash-filter"><Search size={16}/><input aria-label="搜索回收站项目" placeholder="搜索项目" value={query} onChange={e=>setQuery(e.target.value)}/></label>}
    {results.length?<ul className="trash-projects">{results.map(item=><li key={item.id}><Folder size={18} aria-hidden="true"/><strong>{item.title}</strong><button className="trash-restore" aria-label={`恢复「${item.title}」`} disabled={busy} onClick={()=>onRestore(item)}><ArchiveRestore size={15}/>恢复</button><RemovalButton label={`永久删除「${item.title}」`} title="永久删除" disabled={busy} onClick={()=>onPurge(item)}/></li>)}</ul>:<div className="trash-empty"><RemovalIcon size={32}/><span>{query?'没有匹配的项目':'回收站是空的'}</span></div>}
    {cleanup>0&&<button className="script-cancel" disabled={busy} onClick={onRetry}>重试文件清理 · {cleanup}</button>}
    {error&&<p role="alert" className="script-feedback">{error}</p>}
  </ScriptDialog>;
}
