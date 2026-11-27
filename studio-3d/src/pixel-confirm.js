// Native <dialog> keeps focus inside the question, including stacked work windows.
export function confirmAction(message,accept='确定',title='确认操作'){
  const previous=document.activeElement,dialog=document.createElement('dialog');
  dialog.className='pixel-confirm';dialog.setAttribute('aria-labelledby','pixel-question-title');dialog.setAttribute('aria-describedby','pixel-question-body');
  dialog.innerHTML='<header><strong id="pixel-question-title"></strong><button type="button" aria-label="关闭">×</button></header><p id="pixel-question-body"></p><footer><button type="button" autofocus>取消</button><button type="button"></button></footer>';
  dialog.querySelector('strong').textContent=title;dialog.querySelector('p').textContent=message;
  const [close,cancel,yes]=dialog.querySelectorAll('button');yes.textContent=accept;
  close.onclick=cancel.onclick=()=>dialog.close('cancel');yes.onclick=()=>dialog.close('accept');
  document.body.append(dialog);
  return new Promise(resolve=>{
    dialog.onclose=()=>{const accepted=dialog.returnValue==='accept';dialog.remove();if(previous?.isConnected)previous.focus({preventScroll:true});resolve(accepted)};
    dialog.showModal();cancel.focus();
  });
}
