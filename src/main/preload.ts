import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { StudioBridge, StudioEvent } from '../shared/types';
import type {ProductionRequest} from '../shared/production-types';

// Only a native File chosen or dropped in this window can authorize an external edit reference.
const chosenImages = new Set<string>();
function checkEditReferences(request?: ProductionRequest) {
  const references = request?.payload?.editReferences;
  if (!Array.isArray(references)) return;
  for (const reference of references) {
    if (reference && typeof reference.path === 'string' && !chosenImages.has(reference.path))
      throw new Error('请先选择或拖入本机参考图片');
  }
}

const bridge:StudioBridge={
  call:async(action,input)=>{
    if(action==='production.call')checkEditReferences(input as ProductionRequest | undefined);
    return ipcRenderer.invoke('studio:call',action,input);
  },
  onEvent:listener=>{
    const handler=(_event:Electron.IpcRendererEvent,message:StudioEvent)=>listener(message);
    ipcRenderer.on('studio:event',handler);
    return ()=>ipcRenderer.removeListener('studio:event',handler);
  },
  pathForFile:file=>{
    const filename=webUtils.getPathForFile(file);
    if (/\.(png|jpe?g|webp)$/i.test(filename)) chosenImages.add(filename);
    return filename;
  }
};
contextBridge.exposeInMainWorld('studio',bridge);
