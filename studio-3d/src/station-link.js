import {closePage} from './page-close.js';

export function navigateStation(id,{before,notify,task}={}){
  return new Promise(resolve=>{
    const handled=!window.dispatchEvent(new CustomEvent('studio:station-link',{
      cancelable:true,detail:{id,before,notify,task,resolve},
    }));
    if(!handled){notify?.('工位导航暂不可用。');resolve(false)}
  });
}

// A missing input links straight to its workstation and opens the tool on arrival.
export function stationLink(label,id){
  const button=document.createElement('button');button.type='button';button.textContent=label;
  const feedback=document.createElement('span');feedback.className='station-link-feedback';feedback.setAttribute('role','status');
  button.onclick=async()=>{
    if(button.disabled)return;
    feedback.remove();
    button.disabled=true;button.setAttribute('aria-busy','true');
    const dialog=button.closest('dialog');
    try{await navigateStation(id,{
      before:dialog?()=>closePage(dialog):undefined,
      notify:message=>{button.after(feedback);feedback.textContent=message},
    })}finally{button.disabled=false;button.removeAttribute('aria-busy')}
  };
  return button;
}
