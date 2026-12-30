import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('alertx', {
  data: () => ipcRenderer.invoke('alert:data'),
  on: (cb: (a: unknown) => void) => {
    ipcRenderer.on('alert:data', (_e, a) => cb(a));
  },
  close: () => ipcRenderer.send('alert:close'),
  open: () => ipcRenderer.send('alert:open'),
});
