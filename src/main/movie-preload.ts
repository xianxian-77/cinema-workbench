import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('skillStudioMovie', {
  addReference: (url: string) => ipcRenderer.invoke('studio:movie-pick', url)
});
