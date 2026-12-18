import { contextBridge, ipcRenderer } from 'electron'
import { electronAPI } from '@electron-toolkit/preload'

export type LocalChatEvent =
  | { type: 'started'; model: { id: string; provider: string }; priceTier: 'peak' | 'offPeak'; classifier: { wired: true; triggered: false } }
  | { type: 'text'; delta: string }
  | { type: 'completed'; text: string; model: { id: string; provider: string }; priceTier: 'peak' | 'offPeak' }
  | { type: 'error'; message: string }

export interface LocalChatRequest {
  requestId: string
  prompt: string
  history?: Array<{ role: 'user' | 'assistant'; content: string }>
  sessionId?: string
}

export interface LocalRuntimeStatus {
  model?: { id: string; provider: string }
  priceTier: 'peak' | 'offPeak'
  classifier: { wired: true; triggered: false }
  error?: string
}

// Custom APIs for renderer
const api = {
  createLocalProject: (name: string) => ipcRenderer.invoke('create-local-project', name),
  openFolderPicker: () => ipcRenderer.invoke('open-folder-picker'),
  revealInFinder: (path: string) => ipcRenderer.invoke('reveal-in-finder', path),
  setWorkspaceHostSession: (token: string | null) => ipcRenderer.invoke('workspace-host-session', token),
  getWorkspaceHostInfo: () => ipcRenderer.invoke('workspace-host-info'),
  // Local conversation on the Core runtime in the workspace host process.
  // Events stream through onLocalChatEvent; the invoke promise resolves
  // after the terminal event and rejects only if the request cannot start.
  localChat: (request: LocalChatRequest): Promise<void> =>
    ipcRenderer.invoke('workspace-host-local-chat', request),
  cancelLocalChat: (requestId: string): Promise<void> =>
    ipcRenderer.invoke('workspace-host-local-chat-cancel', requestId),
  getLocalRuntimeStatus: (): Promise<LocalRuntimeStatus> =>
    ipcRenderer.invoke('workspace-host-local-status'),
  onLocalChatEvent: (
    listener: (payload: { requestId: string; event: LocalChatEvent }) => void
  ): (() => void) => {
    const handler = (_event: unknown, payload: { requestId: string; event: LocalChatEvent }) =>
      listener(payload)
    ipcRenderer.on('workspace-host-local-chat-event', handler)
    return () => ipcRenderer.removeListener('workspace-host-local-chat-event', handler)
  }
}

// Use `contextBridge` APIs to expose Electron APIs to
// renderer only if context isolation is enabled, otherwise
// just add to the DOM global.
if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld('electron', electronAPI)
    contextBridge.exposeInMainWorld('api', api)
  } catch (error) {
    console.error(error)
  }
} else {
  // @ts-ignore (define in dts)
  window.electron = electronAPI
  // @ts-ignore (define in dts)
  window.api = api
}
