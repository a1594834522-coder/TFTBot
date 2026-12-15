import { contextBridge, ipcRenderer } from 'electron';
import type { DesktopBridge } from './bridge';

const bridge: DesktopBridge = {
  storage: {
    getItem: (key) => ipcRenderer.invoke('desktop:storage', 'get', key),
    setItem: (key, value) => ipcRenderer.invoke('desktop:storage', 'set', key, value),
    removeItem: (key) => ipcRenderer.invoke('desktop:storage', 'remove', key),
  },
  augments: (cachedOnly) => ipcRenderer.invoke('desktop:augments', cachedOnly),
  openRecording: () => ipcRenderer.invoke('desktop:recording'),
  setAlwaysOnTop: (enabled) => ipcRenderer.invoke('desktop:pin', enabled),
  readerStart: () => ipcRenderer.invoke('desktop:reader:start'),
  readerStop: () => ipcRenderer.invoke('desktop:reader:stop'),
  readerSnapshot: () => ipcRenderer.invoke('desktop:reader:snapshot'),
  battleSnapshot:()=>ipcRenderer.invoke('desktop:battle:snapshot'),
  liveTracker: action => ipcRenderer.invoke('desktop:live-tracker',action),
  reroll: (action, id) => ipcRenderer.invoke('desktop:reroll', action, id),
  onReroll(handler) {
    const listener = (_event: Electron.IpcRendererEvent, value: Parameters<typeof handler>[0]) => handler(value);
    ipcRenderer.on('desktop:reroll:update', listener);
    return () => { ipcRenderer.removeListener('desktop:reroll:update', listener); };
  },
  resizeLiveTracker: height => ipcRenderer.invoke('desktop:live-tracker:resize', height),
  onLiveTracker(handler) {
    const listener = (_event: Electron.IpcRendererEvent, expanded: boolean) => handler(expanded);
    ipcRenderer.on('desktop:live-tracker:update', listener);
    return () => { ipcRenderer.removeListener('desktop:live-tracker:update', listener); };
  },
  onBattle(handler){const listener=(_event:Electron.IpcRendererEvent,value:Parameters<typeof handler>[0])=>handler(value);ipcRenderer.on('desktop:battle:update',listener);return ()=>ipcRenderer.removeListener('desktop:battle:update',listener);},
  selectedComp: () => ipcRenderer.invoke('desktop:comp:get'),
  selectComp: (key) => ipcRenderer.invoke('desktop:comp:select',key),
  onSelectedComp(handler) {
    const listener=(_event:Electron.IpcRendererEvent,comp:Parameters<typeof handler>[0])=>handler(comp);
    ipcRenderer.on('desktop:comp:update',listener);
    return ()=>{ipcRenderer.removeListener('desktop:comp:update',listener);};
  },
  overlay: (action) => ipcRenderer.invoke('desktop:overlay', action),
  onOverlay(handler) {
    const listener = (_event: Electron.IpcRendererEvent, state: Parameters<typeof handler>[0]) => handler(state);
    ipcRenderer.on('desktop:overlay:state', listener);
    return () => { ipcRenderer.removeListener('desktop:overlay:state', listener); };
  },
  onReader(handler) {
    const listener = (_event: Electron.IpcRendererEvent, status: Parameters<typeof handler>[0]) => handler(status);
    ipcRenderer.on('desktop:reader:update', listener);
    return () => { ipcRenderer.removeListener('desktop:reader:update', listener); };
  },
  reportReady: (report) => ipcRenderer.send('desktop:ready', report),
};
contextBridge.exposeInMainWorld('tftDesktop', bridge);
