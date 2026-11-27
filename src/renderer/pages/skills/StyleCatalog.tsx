import {useRef} from 'react';
import {ArrowRight,Check,ChevronDown,FileArchive,FolderInput,FolderOpen,Link2,Plus,Search,X} from 'lucide-react';
import type {SkillRecord} from '../../../shared/types';
import {StyleCover} from './StyleCover';
export function StyleCatalog({items,total,search,setSearch,busy,onImport,onCreate,onOpen,onBind}:{items:SkillRecord[];total:number;search:string;setSearch:(q:string)=>void;busy:boolean;onImport:(k:'directory'|'zip')=>void;onCreate:()=>void;onOpen:(id:string)=>void;onBind:(id:string)=>void}){
 const menu=useRef<HTMLDetailsElement>(null);
 function choose(k:'directory'|'zip'){if(menu.current)menu.current.open=false;onImport(k);}
 return <section className="archive-desk style-catalog"><header className="archive-heading"><h1>风格资产</h1><span className="archive-count" aria-label={total+' 套资产'}>{total}</span></header>
 <div className="archive-toolbar"><label className="archive-search"><Search size={17}/><input type="search" value={search} onChange={e=>setSearch(e.target.value)} aria-label="搜索风格资产" placeholder="搜索风格资产"/></label>
 <details ref={menu} className="archive-import" onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))e.currentTarget.open=false;}} onKeyDown={e=>{if(e.key==='Escape'){e.currentTarget.open=false;e.currentTarget.querySelector('summary')?.focus();}}}><summary><FolderInput size={16}/>导入<ChevronDown size={13}/></summary><div><button disabled={busy} onClick={()=>choose('zip')}><FileArchive size={16}/>导入 ZIP</button><button disabled={busy} onClick={()=>choose('directory')}><FolderOpen size={16}/>导入目录</button></div></details>
 <button className="archive-primary" onClick={onCreate}><Plus size={16}/>新建风格资产</button></div>
 <div className="sleeve-grid">{items.map(item=>{
  const q=item.quality,failed=q.structure==='failed'||q.behavior==='failed';
  const status=failed?'检查未通过':q.human==='approved'?'已复核':'待复核';
  return <article className="catalog-sleeve" key={item.id}><button className="sleeve-open" aria-label={'打开风格资产「'+item.title+'」'} onClick={()=>onOpen(item.id)}>
   <span className={'sleeve-print '+item.template}><StyleCover skill={item}/><small>v{item.version.replace(/^v/,'')}</small></span>
   <span className="sleeve-title"><strong>{item.title}</strong><ArrowRight size={17}/></span>{item.description&&<span className="sleeve-description">{item.description}</span>}</button>
   <footer><span className="sleeve-status" data-state={failed?'error':q.human==='approved'?'ok':'pending'}>{!failed&&q.human==='approved'?<Check size={13}/>:<i/>}{status}</span><button className="sleeve-bind" onClick={()=>onBind(item.id)}><Link2 size={15}/>绑定项目</button></footer></article>;})}</div>
 {!items.length&&<div className="archive-empty"><FolderOpen size={27}/><p>{total?'没有匹配的风格资产':'暂无风格资产'}</p>{search&&<button className="text-button" onClick={()=>setSearch('')}><X size={13}/>清除搜索</button>}</div>}</section>;
}
