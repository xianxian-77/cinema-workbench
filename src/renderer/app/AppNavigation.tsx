import {useEffect,useRef,useState} from 'react';
import { PanelLeftOpen, X, CheckSquare2, Database, Folder, Home, Images, Settings2 } from 'lucide-react';
import type { Page } from './shared';

const primary = [
  { id: 'projects', title: '返回主页', icon: Home },
  { id: 'jobs', title: '任务中心', icon: CheckSquare2 },
] as const;
const secondary = [
  { id: 'skills', title: '风格资产', icon: Folder },
  { id: 'images', title: '图片资产库', icon: Images },
  { id: 'library', title: '团队资料库', icon: Database },
  { id: 'settings', title: '设置', icon: Settings2 },
] as const;

export function AppNavigation({ page, testMode = false, navigate, onHome }: {
  page: Page; testMode?: boolean;
  navigate: (page: Page) => void; onHome: () => void;
}) {
  const [open,setOpen]=useState(false),[keyboard,setKeyboard]=useState(false);
  const shell=useRef<HTMLElement>(null), trigger=useRef<HTMLButtonElement>(null);
  const expanded=useRef(false), keyboardOpen=useRef(false), dismissed=useRef(false);
  const timer=useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const cancelLeave=()=>{clearTimeout(timer.current);timer.current=undefined;};
  const show=(fromKeyboard:boolean)=>{cancelLeave();expanded.current=true;keyboardOpen.current=fromKeyboard;setKeyboard(fromKeyboard);setOpen(true);};
  const close=(restoreFocus=false)=>{cancelLeave();expanded.current=false;keyboardOpen.current=false;dismissed.current=true;setOpen(false);if(restoreFocus)trigger.current?.focus({preventScroll:true});};
  useEffect(()=>{
    // Project links are portalled into the drawer. Native viewport coordinates keep their
    // hover geography identical to the other controls, even during the slide animation.
    const leave=()=>{if(!expanded.current||keyboardOpen.current||timer.current!==undefined)return;
      timer.current=setTimeout(()=>{timer.current=undefined;expanded.current=false;setOpen(false);},160);};
    const track=(event:PointerEvent)=>{
      if(event.pointerType!=='mouse'||!shell.current)return;
      const rect=shell.current.getBoundingClientRect();
      const inside=event.clientX>=rect.left&&event.clientX<rect.right&&event.clientY>=rect.top&&event.clientY<rect.bottom;
      if(!inside){dismissed.current=false;leave();return;}
      cancelLeave();
      const onSensor=event.composedPath().includes(shell.current);
      if(!expanded.current&&!onSensor)dismissed.current=false;
      if(!expanded.current&&onSensor&&!dismissed.current)show(false);
    };
    const outside=(event:PointerEvent)=>{if(expanded.current&&shell.current&&!event.composedPath().includes(shell.current))close();};
    const selectProject=(event:MouseEvent)=>{if((event.target as Element)?.closest('#workspace-project-navigation [data-open-project]'))close(keyboardOpen.current);};
    const exitWindow=()=>{dismissed.current=false;leave();};
    const exitFocus=(event:FocusEvent)=>{if(keyboardOpen.current&&event.target instanceof Node&&!shell.current?.contains(event.target))close();};
    document.addEventListener('pointermove',track,{passive:true});
    document.addEventListener('pointerdown',outside,true);
    document.addEventListener('click',selectProject,true);
    document.addEventListener('focusin',exitFocus);
    document.documentElement.addEventListener('pointerleave',exitWindow);
    return ()=>{cancelLeave();document.removeEventListener('pointermove',track);document.removeEventListener('pointerdown',outside,true);document.removeEventListener('click',selectProject,true);document.removeEventListener('focusin',exitFocus);document.documentElement.removeEventListener('pointerleave',exitWindow);};
  },[]);
  const activePage=page==='create'?'skills':page;
  const item = (entry: (typeof primary)[number] | (typeof secondary)[number]) => <button
    type="button" key={entry.id} className={`app-nav-item ${activePage === entry.id ? 'active' : ''}`}
    aria-label={entry.title} title={entry.title} aria-current={activePage === entry.id ? 'page' : undefined} onClick={() => {entry.id === 'projects' ? onHome() : navigate(entry.id);close(keyboardOpen.current);}}>
    <entry.icon size={23} strokeWidth={1.8} aria-hidden="true"/>
    <span className="desk-nav-tooltip" aria-hidden="true">{entry.title}</span>
  </button>;
  return <aside ref={shell} className={`app-sidebar ${open?'is-open':''}`} data-motion={keyboard?'keyboard':'pointer'} onKeyDown={event=>{if(event.key==='Escape'){event.preventDefault();close(true);}else if(event.key==='Tab'&&open){keyboardOpen.current=true;}}}>
    <div className="sidebar-hit-strip" aria-hidden="true"/>
    <button ref={trigger} className="sidebar-edge-trigger" aria-label="打开导航" title="导航与返回主页" aria-expanded={open} aria-controls="workspace-navigation-drawer" onClick={event=>{dismissed.current=false;show(event.detail===0);}}><PanelLeftOpen size={19}/><span aria-hidden="true"/></button>
    <div className="sidebar-viewport"><div className="sidebar-drawer" id="workspace-navigation-drawer" inert={!open} aria-hidden={!open}>
    <div className="sidebar-drawer-heading"><span aria-hidden="true"><i/><i/><i/></span><button className="desk-icon" aria-label="收起导航" onClick={()=>close(true)}><X size={17}/></button></div>
    {testMode && <div className="test-profile-badge" role="status">测试版 · 独立数据</div>}
    <nav className="app-nav-primary" aria-label="主要导航">{primary.map(item)}</nav>
    <div id="workspace-project-navigation"/>
    <nav className="app-nav-secondary" aria-label="资料与设置">{secondary.map(item)}</nav>
    </div></div>
  </aside>;
}
