import React, {useEffect,useRef} from 'react';
import {createRoot} from 'react-dom/client';
import {FramePrevis} from '../../src/renderer/production/frame/FramePrevis';
import {StoryUpdatePanel} from '../../src/renderer/production/frame/StoryUpdatePanel';
import {TaskRecovery} from '../../src/renderer/production/panels/TaskPanel';
import {useStoryUpdate} from '../../src/renderer/production/frame/useStoryUpdate';
import {Context} from '../../src/renderer/production/shared';
import {App} from '../../src/renderer/pages/AppPage';
export {saveWorkspacePages} from '../../src/renderer/app/page-save';
import {ErrorBoundary} from '../../src/renderer/app/ErrorBoundary';
import '../../src/renderer/styles.css';
import './workspace-skin.css';

function SessionTasks({mount}){
  const host=useRef(null);
  useEffect(()=>mount(host.current),[mount]);
  return <div ref={host}/>;
}
export function mount(node,page,options){
  const root=createRoot(node);
  root.render(<ErrorBoundary label="工作区"><App initialPage={page} workspaceReturn={{...options,sessionTasks:<SessionTasks mount={options.mountSessionTasks}/>}}/></ErrorBoundary>);
  return ()=>root.unmount();
}

export function mountPrevis(node){
  const root=createRoot(node);
  return {render({project,state,segment,run,disabled,draft}){
    root.render(<ErrorBoundary label="白模方案"><Context.Provider value={{project}}>
      <FramePrevis key={segment.id} state={state} segment={segment} run={run} disabled={disabled} draftStore={draft}/>
    </Context.Provider></ErrorBoundary>);
  },dispose:()=>root.unmount()};
}

export function mountTaskRecovery(node,{label='核对图片任务',initialConfirmOpen=true}={}){
  const root=createRoot(node);
  return {
    render(task,act,busy){
      root.render(<ErrorBoundary label={label}><TaskRecovery key={task.id} task={task} act={act} busy={busy} initialConfirmOpen={initialConfirmOpen}/></ErrorBoundary>);
    },
    dispose:()=>root.unmount(),
  };
}

function StoryUpdate({state,run,adopt}){
  const view=useStoryUpdate(state,true,run);
  const {task}=view;
  const candidate=task?.status==='completed'&&task.candidateProgramId&&task.candidateProgramId!==state.program?.id
    &&task.source.id===view.stories?.selectedStoryId&&task.expectedProgramId===state.program?.id;
  const start=()=>{
    if(!view.opened){view.setOpened(true);return}
    view.start();
  };
  return <>
    {view.loading&&<p role="status">读取剧本与方案记录…</p>}
    {!view.loading&&!view.shouldUpdate&&!task&&!view.error&&<p>当前方案暂无待处理的剧本变更。</p>}
    <StoryUpdatePanel view={view} showPromptPreview={false}/>
    {view.shouldUpdate&&(!task||task.status==='completed')&&
      <div className="story-update-actions">
        {candidate?<button type="button" className="generate" onClick={event=>adopt(event.currentTarget,task.candidateProgramId,task.expectedProgramId)}>采用候选方案</button>:
          <button type="button" className="generate" disabled={view.pending} onClick={start}>{view.opened?'按新剧本更新方案':'设置本次更新'}</button>}
      </div>}
  </>;
}
export function mountStoryUpdate(node){
  const root=createRoot(node);
  return {
    render({project,state,tasks,run,act,adopt}){
      root.render(<ErrorBoundary label="剧本变化与方案更新"><Context.Provider value={{project,tasks,act}}>
        <StoryUpdate key={project.id} state={state} run={run} adopt={adopt}/>
      </Context.Provider></ErrorBoundary>);
    },
    dispose:()=>root.unmount(),
  };
}
