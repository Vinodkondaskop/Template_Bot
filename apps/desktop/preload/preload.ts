/** Exposes exactly the agent operations listed in shared/api.ts, nothing else (no Node, no ipcRenderer). */
import { contextBridge, ipcRenderer, webUtils } from 'electron';
import { CHANNELS, type AgentApi } from '../shared/api.ts';

const api: Record<string, unknown> = {};
for (const ch of CHANNELS) api[ch] = (...args: unknown[]) => ipcRenderer.invoke(`agent:${ch}`, ...args);
api.pathForFile = (file: File) => webUtils.getPathForFile(file);
api.onEvent = (listener: (e: unknown) => void) => {
  const fn = (_: unknown, e: unknown) => listener(e);
  ipcRenderer.on('agent:event', fn);
  return () => ipcRenderer.removeListener('agent:event', fn);
};
contextBridge.exposeInMainWorld('agent', api as unknown as AgentApi);
