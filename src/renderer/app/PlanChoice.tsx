import {useEffect, useRef, type ButtonHTMLAttributes, type SelectHTMLAttributes} from 'react';
import {Check} from 'lucide-react';

/** The mark always describes the open choice; adopting its contents is a separate action. */
export function PlanChoice({active,children,className='',seal=false,...props}:ButtonHTMLAttributes<HTMLButtonElement>&{active:boolean;seal?:boolean}) {
  return <button type="button" {...props} className={'plan-choice '+className} aria-pressed={active}>{children}<i className={'choice-mark'+(seal?' script-seal-mark':'')} aria-hidden="true">{active&&<Check size={12} strokeWidth={2.7}/>}</i></button>;
}

export function PlanSelect({value,...props}:SelectHTMLAttributes<HTMLSelectElement>) {
  const element=useRef<HTMLSpanElement>(null),previous=useRef(value),pointer=useRef(false);
  useEffect(()=>{
    const changed=previous.current!==value;
    previous.current=value;
    if(changed && pointer.current && !matchMedia('(prefers-reduced-motion: reduce)').matches)
      element.current?.animate([{opacity:.6,transform:'scale(.9)'},{opacity:1,transform:'scale(1)'}],{duration:180,easing:'cubic-bezier(.2,.8,.25,1)'});
    if(changed)pointer.current=false;
  },[value]);
  return <span className="plan-select"><select {...props} value={value} onPointerDown={()=>{pointer.current=true;}} onKeyDown={()=>{pointer.current=false;}}/><span ref={element} className="choice-mark" aria-hidden="true"><Check size={12}/></span></span>;
}
