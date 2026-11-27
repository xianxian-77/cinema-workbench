import './creative-workspace-browser';

declare global {interface Window {__navigationCalls:Array<{method:string;request:unknown}>}}
window.__navigationCalls=[];
const original=window.studio.call.bind(window.studio);
window.studio.call=((method,request)=>{
  window.__navigationCalls.push({method,request});
  return original(method,request);
}) as typeof window.studio.call;
