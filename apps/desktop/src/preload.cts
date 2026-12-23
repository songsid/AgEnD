/**
 * The only bridge between the shell's own page and the main process. It runs sandboxed, in the shell's page and in
 * no other: the dashboard view has no preload at all. Fourteen calls and nothing else. The page's only arguments are an
 * agent's name, on or off, and open or closed; the main process checks each and decides everything.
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
  browsers: (): Promise<unknown> => ipcRenderer.invoke("shell:browsers"),
  turnBrowser: (agent: string, on: boolean): Promise<unknown> => ipcRenderer.invoke("shell:browser-turn", agent, on),
  copyBrowserConfig: (agent: string): Promise<unknown> => ipcRenderer.invoke("shell:browser-copy", agent),
  panel: (open: boolean): Promise<unknown> => ipcRenderer.invoke("shell:panel", open),
  onBrowsers: (listener: (view: unknown) => void): void => {
    ipcRenderer.on("shell:browsers", (_event, view: unknown) => listener(view));
  },
  setup: (): Promise<unknown> => ipcRenderer.invoke("shell:setup"),
  chooseSetup: (where: string): Promise<unknown> => ipcRenderer.invoke("shell:setup-choose", where),
  openSetup: (open: boolean): Promise<unknown> => ipcRenderer.invoke("shell:setup-open", open),
  onSetup: (listener: (setup: unknown) => void): void => {
    ipcRenderer.on("shell:setup", (_event, setup: unknown) => listener(setup));
  },
});
