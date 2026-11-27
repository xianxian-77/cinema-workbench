import React from 'react';
import {createRoot} from 'react-dom/client';
import {Context} from '../../src/renderer/production/shared';
import {VideoFeedback} from '../../src/renderer/assistant/ResultChat';
import {onRequestedRetake} from '../../src/renderer/assistant/video-playback';
import '../../src/renderer/assistant/result-chat.css';
import '../../src/renderer/production/frame/video-revision-result.css';
import '../../src/renderer/production/frame/video-revision-reference.css';
import './video-feedback.css';

export function mount(node,project,tasks,taskId,onRetake,onOpenProject){
  const root=createRoot(node);
  root.render(<Context.Provider value={{project,tasks}}><VideoFeedback projectId={project.id} taskId={taskId} onOpenProject={onOpenProject}/></Context.Provider>);
  const stop=onRequestedRetake(retake=>{if(retake.projectId===project.id&&retake.sourceTaskId===taskId)onRetake(retake)});
  return ()=>{stop();root.unmount()};
}
