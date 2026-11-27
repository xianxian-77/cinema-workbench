import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Film, FolderOpen, Search, X, RectangleHorizontal } from 'lucide-react';
import {RemovalButton} from '../app/RemovalButton';
import type { ProductionProjectSummary } from '../../shared/production-types';

export function WorkspaceChrome({ projects, selectedId, title, query, creating, trash, busy, onQuery, onOpen, onMovieSearch, onArchive, onFormat }: {
  projects: ProductionProjectSummary[]; selectedId?: string; title?: string; query: string; creating: boolean; trash: boolean; busy: boolean;
  onQuery: (value: string) => void; onOpen: (project: ProductionProjectSummary) => void;
  onMovieSearch?: () => void; onArchive:(project:ProductionProjectSummary)=>void;
  onFormat?:()=>void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const isHome = !selectedId && !creating;
  useEffect(() => {
    if (!isHome||trash) return;
    const focusSearch = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault(); input.current?.focus(); input.current?.select();
      }
    };
    window.addEventListener('keydown', focusSearch);
    return () => window.removeEventListener('keydown', focusSearch);
  }, [isHome,trash]);
  const toolbar = document.getElementById('production-toolbar');
  const navigation = document.getElementById('workspace-project-navigation');
  return <>
    {toolbar && createPortal(<>
      <div className="workspace-location">
        <FolderOpen size={19} aria-hidden="true"/>
        <span>{title || (creating ? '新建项目' : '全部项目')}</span>
      </div>
      {isHome && <label className="workspace-search">
        <Search size={18} aria-hidden="true"/>
        <input ref={input} aria-label="搜索项目" value={query} onChange={event => onQuery(event.target.value)}/>
        {query ? <button type="button" className="desk-icon" aria-label="清除搜索" title="清除搜索" onClick={() => {onQuery(''); input.current?.focus();}}><X size={15}/></button> : <kbd aria-hidden="true">⌘ K</kbd>}
      </label>}
      {isHome && onMovieSearch && <div className="workspace-header-tools"><button className="desk-icon" type="button" title="影片检索" aria-label="影片检索" onClick={onMovieSearch}><Film size={20}/></button></div>}
      {selectedId&&onFormat&&<div className="workspace-header-tools"><button className="desk-icon" type="button" title="画幅版本" aria-label="画幅版本" disabled={busy} onClick={onFormat}><RectangleHorizontal size={20}/></button></div>}
    </>, toolbar)}
    {navigation && createPortal(<section className="desk-project-navigation" aria-label="项目快捷访问">
      <div className="desk-section-heading"><h2>项目</h2><span/></div>
      <div className="desk-project-links">{projects.map((project,index)=><div className={`desk-project-link-row ${selectedId===project.id?'selected':''}`} key={project.id}>
        <button type="button" data-open-project aria-current={selectedId===project.id?'page':undefined} onClick={()=>onOpen(project)}><i className={`project-node tone-${index%3}`} aria-hidden="true"/><span>{project.title}</span></button>
        <RemovalButton className="desk-row-trash" label={`将「${project.title}」移到回收站`} title="移到回收站" disabled={busy} onClick={()=>onArchive(project)}/>
      </div>)}</div>
      {!projects.length && <span className="desk-quiet">还没有项目</span>}
    </section>, navigation)}
  </>;
}
