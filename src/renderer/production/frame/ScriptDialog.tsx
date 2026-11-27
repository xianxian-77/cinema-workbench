import {useEffect, type ReactNode} from 'react';
import {X} from 'lucide-react';
import {createPortal} from 'react-dom';
import {useDialogFocus} from '../shared';
import {usePageVisibility} from '../../app/PageVisibility';

/** Parameter drafts save automatically; the footer action remains available for immediate confirmation. */
export function ScriptDialog({title,children,footer,onClose,busy=false,motion='pointer',showCancel=true,className=''}:{title:string;children:ReactNode;footer:ReactNode;onClose:()=>void;busy?:boolean;motion?:'pointer'|'keyboard';showCancel?:boolean;className?:string}) {
  const active=usePageVisibility();
  const close=()=>{if(!busy)onClose();};
  const ref=useDialogFocus<HTMLDivElement>(active,close);
  useEffect(()=>{if(!active)return;const old=document.body.style.overflow;document.body.style.overflow='hidden';return()=>{document.body.style.overflow=old;};},[active]);
  return createPortal(<div className="script-dialog-backdrop" data-motion={motion} hidden={!active} style={active?undefined:{display:'none'}} onMouseDown={event=>{if(event.target===event.currentTarget)close();}}>
    <div className={`script-dialog${className?` ${className}`:''}`} role="dialog" aria-modal="true" aria-label={title} ref={ref} tabIndex={-1}>
      <header><span className="script-window-dots" aria-hidden="true"><i/><i/><i/></span><h2>{title}</h2><button className="script-icon" disabled={busy} aria-label={`关闭${title}`} onClick={close}><X size={18}/></button></header>
      <div className="script-dialog-body">{children}</div>
      {(showCancel||footer)&&<footer>{showCancel&&<button className="script-cancel" disabled={busy} onClick={close}>取消</button>}{footer}</footer>}
    </div>
  </div>,document.body);
}
