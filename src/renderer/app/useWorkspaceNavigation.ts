import {useCallback,useLayoutEffect,useRef,useState,type SetStateAction} from 'react';
import {pages,type Page} from './shared';

/** Auxiliary pages are excursions: returning reveals the mounted workspace, never reopens it. */
export function useWorkspaceNavigation(initialPage:Page,projectTitle:string) {
  const [page,updatePage]=useState(initialPage);
  const current=useRef(initialPage);
  const history=useRef<Page[]>([]);
  const positions=useRef(new Map<Page,{x:number;y:number}>());
  const pendingRestore=useRef(false);
  const remember=()=>positions.current.set(current.current,{x:window.scrollX,y:window.scrollY});
  const setPage=useCallback((value:SetStateAction<Page>)=>{
    const next=typeof value==='function'?value(current.current):value;
    if(next===current.current)return;
    remember();
    history.current.push(current.current);
    current.current=next;pendingRestore.current=true;updatePage(next);
  },[]);
  const previousPage=history.current.at(-1);
  const backPage=page==='create'?'skills':page==='settings'&&previousPage==='create'?'create':
    projectTitle?'projects':previousPage||'projects';
  const returnLabel=backPage==='projects'&&projectTitle?`返回${projectTitle}`:`返回${pages.find(item=>item.id===backPage)?.title||'创作台'}`;
  const returnToWork=()=>{
    remember();
    if(backPage==='projects'&&projectTitle)history.current=[];
    else history.current.pop();
    current.current=backPage;pendingRestore.current=true;updatePage(backPage);
  };
  const resetToHome=()=>{
    remember();history.current=[];positions.current.delete('projects');
    current.current='projects';pendingRestore.current=true;updatePage('projects');
  };
  useLayoutEffect(()=>{
    if(!pendingRestore.current)return;
    pendingRestore.current=false;
    const position=positions.current.get(page)||{x:0,y:0};
    // The retained page is already mounted. Restore once, without smooth-scroll or a later jump.
    window.scrollTo({left:position.x,top:position.y,behavior:'instant'});
  },[page]);
  return {page,setPage,backPage,returnLabel,returnToWork,resetToHome};
}
