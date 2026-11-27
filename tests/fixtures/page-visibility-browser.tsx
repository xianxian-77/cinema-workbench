import {useState} from 'react';
import {createRoot} from 'react-dom/client';
import '../../src/renderer/styles.css';
import '../../src/renderer/production.css';
import {PagePanel} from '../../src/renderer/app/PagePanel';
import {ScriptDialog} from '../../src/renderer/production/frame/ScriptDialog';
import {GenerationWait} from '../../src/renderer/production/GenerationWait';
function Fixture(){
 const [active,setActive]=useState(true),[draft,setDraft]=useState(''),[mode,setMode]=useState('dialog');
 return <><nav style={{position:'fixed',top:0,zIndex:900}}><button onClick={()=>setActive(value=>!value)}>切换页面</button><button onClick={()=>setMode('wait')}>局部任务</button><button onClick={()=>setMode('global')}>全局任务</button></nav>
  <PagePanel active={active} label="项目" resetKey="project">
   {mode==='dialog'?<ScriptDialog title="规划设置" onClose={()=>{}} footer={null}><label>修改要求<textarea value={draft} onChange={event=>setDraft(event.target.value)}/></label></ScriptDialog>:<GenerationWait key={mode} persistAcrossPages={mode==='global'} title={mode==='global'?'角色图片生成中':'正在生成制作方案'}/>}
  </PagePanel><PagePanel active={!active} label="设置" resetKey="settings"><label>模型名称<input/></label><div style={{height:1400}}/></PagePanel></>;
}
createRoot(document.getElementById('root')!).render(<Fixture/>);
