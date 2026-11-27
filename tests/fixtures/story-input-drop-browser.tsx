import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import {StoryInputEditor} from '../../src/renderer/production/frame/StoryInputEditor';
import '../../src/renderer/styles.css';

declare global {interface Window {__scriptDrop:{reads:string[];imports:string[];reading:boolean[];undos:number;fail:boolean;delay:boolean;release?:()=>void}}}
window.__scriptDrop={reads:[],imports:[],reading:[],undos:0,fail:false,delay:false};
window.studio={
  pathForFile:(file:File)=>file.name==='missing.txt'?'':'/drops/'+file.name,
  call:async(method:string,request?:{action:string;payload:{path:string}})=>{
    if(method==='production.call'&&request?.action==='scripts.read'){
      const filename=request.payload.path;window.__scriptDrop.reads.push(filename);
      if(window.__scriptDrop.delay)await new Promise<void>(resolve=>{window.__scriptDrop.release=resolve;});
      if(window.__scriptDrop.fail)throw Error('无法读取文件正文，请检查文件。');
      const name=filename.split('/').at(-1)!;
      return {name,text:'导入正文：'+name+'。红虫与米虫跨过辽阔的砧板沙漠，最后一行完整保留。'};
    }
    throw Error('Unexpected fixture action '+method);
  },
} as never;
function Fixture(){
  const params=new URLSearchParams(location.search);
  const [value,setValue]=useState(params.get('initial')||''),[disabled,setDisabled]=useState(false);
  return <main style={{padding:24,maxWidth:800}}><button onClick={()=>setDisabled(value=>!value)}>切换禁用</button><button onClick={()=>setValue('外部更新，保留这段新正文。')}>外部更新正文</button><StoryInputEditor value={value} onChange={setValue} disabled={disabled} label="剧本正文" quiet={params.has('quiet')} chooseFile={async()=>'/chosen/picked.docx'} onReadingChange={reading=>window.__scriptDrop.reading.push(reading)} onImport={name=>window.__scriptDrop.imports.push(name)} onUndoImport={()=>{window.__scriptDrop.undos++;}}/></main>;
}
createRoot(document.getElementById('root')!).render(<React.StrictMode><Fixture/></React.StrictMode>);
