/**
 * The only bridge between the shell's own page and the main process. It runs sandboxed, in the shell's page and in
 * no other: the dashboard view has no preload at all. Five calls, no arguments from the page, nothing else.
 */
import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("agendShell", {
  get: (): Promise<unknown> => ipcRenderer.invoke("shell:get"),
  start: (): Promise<unknown> => ipcRenderer.invoke("shell:start"),
  stop: (): Promise<unknown> => ipcRenderer.invoke("shell:stop"),
  retryDashboard: (): Promise<unknown> => ipcRenderer.invoke("shell:retry-dashboard"),
  onStatus: (listener: (status: unknown) => void): void => {
    ipcRenderer.on("shell:status", (_event, status: unknown) => listener(status));
  },
});
