import type {Locator} from 'playwright-core';

/** UI assertion helper: visual reference chips carry the exact stored @ token. */
export async function promptValue(editor:Locator):Promise<string>{
  return editor.evaluate(element=>{
    if(element instanceof HTMLTextAreaElement)return element.value;
    const copy=element.cloneNode(true) as HTMLElement;
    copy.querySelectorAll<HTMLElement>('[data-prompt-token]').forEach(token=>token.replaceWith(document.createTextNode(token.dataset.promptToken||'')));
    copy.querySelectorAll('[data-prompt-end]').forEach(end=>end.remove());
    return copy.textContent||'';
  });
}
