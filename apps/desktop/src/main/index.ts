import { app, shell, BrowserWindow, ipcMain, dialog, session, Notification, type IpcMainInvokeEvent } from 'electron'
import { isAbsolute, join } from 'path'
import { pathToFileURL } from 'node:url'
import { WorkspaceHost, type LocalChatRequest } from './workspace-host'
import {
  TerminalManager, listWorkspaceDir, readWorkspaceFile, searchWorkspaceFiles,
  writeWorkspaceFile,
  resolveWorkspacePath, type PermissionMode
} from './terminal-file'
import { loadNodePtyFactory } from './terminal-pty'
import { localGitChanges, revertLocalGitChange } from './git-changes'
import { listExternalEditors, openInExternalEditor } from './external-editors'
import {
  DevServerManager, SimulatorManager, createPr, prStatus, saveDetectedDevServer, saveDetectedDevServers, detectDevServerScripts
} from './workspace-surfaces'
import * as fs from 'fs'
import * as os from 'os'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import {
  desktopUpdateStatus, parseAttentionNotification, parseBadgeCount
} from './update-check'
import icon from '../../resources/icon.png?asset'

// 统一应用显示名（菜单栏 / Dock / 关于页 / 通知），避免 dev 模式回退到包名 ocean-desktop
app.setName('Ocean')

declare const __OCEAN_GATEWAY_URL__: string

let workspaceHost: WorkspaceHost

function createWindow(): void {
  const mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    show: false,
    autoHideMenuBar: true,
    titleBarStyle: 'hidden',
    trafficLightPosition: { x: 20, y: 20 },
    ...(process.platform === 'linux' ? { icon } : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      // Browser tab preview: guest pages run isolated (no Node) and
      // the pane can capture a real screenshot of the dev server.
      webviewTag: true,
      webSecurity: false // Disable CORS to allow fetch from file:// protocol
    }
  })

  mainWindow.on('ready-to-show', () => {
    mainWindow.show()
  })

  mainWindow.webContents.setWindowOpenHandler((details) => {
    shell.openExternal(details.url)
    return { action: 'deny' }
  })

  // Fullscreen IPC
  mainWindow.on('enter-full-screen', () => {
    mainWindow.webContents.send('fullscreen-change', true)
  })
  mainWindow.on('leave-full-screen', () => {
    mainWindow.webContents.send('fullscreen-change', false)
  })
  ipcMain.removeHandler('is-fullscreen')
  ipcMain.handle('is-fullscreen', () => {
    return mainWindow.isFullScreen()
  })
  // Synchronous twin of is-fullscreen. The preload reads it once before the
  // document loads, so a window that is already fullscreen (reload, dev
  // refresh) paints its titlebar controls correctly on the first frame instead
  // of sliding from the windowed position after an IPC round trip.
  ipcMain.removeAllListeners('is-fullscreen-sync')
  ipcMain.on('is-fullscreen-sync', (event) => {
    event.returnValue = mainWindow.isFullScreen()
  })
  const rendererUrl = is.dev && process.env['ELECTRON_RENDERER_URL']
  const pageUrl = rendererUrl
    ? new URL(rendererUrl)
    : pathToFileURL(join(__dirname, '../renderer/index.html'))
  const trusted = (event: IpcMainInvokeEvent) => {
    const frame = event.senderFrame
    if (event.sender !== mainWindow.webContents || !frame || frame.parent) return false
    const url = new URL(frame.url)
    return url.protocol === pageUrl.protocol && url.origin === pageUrl.origin &&
      url.pathname === pageUrl.pathname
  }
  ipcMain.handle('workspace-host-session', (event, token: unknown) => {
    if (!trusted(event)) return
    if (token === null) void workspaceHost.stop()
    else if (typeof token === 'string' && token && token.length <= 8192) workspaceHost.login(token)
  })
  ipcMain.handle('workspace-host-info', (event) => trusted(event) ? workspaceHost.status() : null)
  // Attention touch (docs/specs/notification-reliability.md §1):
  // system notification + dock/taskbar badge for turn completions
  // and pending approvals. Clicking focuses the window and asks
  // the renderer to open the session.
  ipcMain.handle('attention-notify', (event, payload: unknown) => {
    if (!trusted(event)) return false
    const parsed = parseAttentionNotification(payload)
    if (!parsed || !Notification.isSupported()) return false
    const notification = new Notification({
      title: parsed.title,
      body: parsed.body
    })
    notification.on('click', () => {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.show()
      mainWindow.focus()
      mainWindow.webContents.send('attention-open-session', parsed.sessionId)
    })
    notification.show()
    return true
  })
  ipcMain.handle('attention-badge', (event, count: unknown) => {
    if (!trusted(event)) return
    const parsed = parseBadgeCount(count)
    if (parsed === null) return
    // macOS/Linux dock badge; Windows has no count badge, so a
    // pending count flashes the taskbar until focused instead.
    if (process.platform === 'win32') {
      mainWindow.flashFrame(parsed > 0 && !mainWindow.isFocused())
    } else {
      app.setBadgeCount(parsed)
    }
  })
  mainWindow.on('focus', () => {
    if (process.platform === 'win32') mainWindow.flashFrame(false)
  })
  // Update check (§5): probe the Gateway version endpoint; missing
  // data stays 'unknown', never a false "up to date".
  ipcMain.handle('app-check-update', async (event) => {
    const currentVersion = app.getVersion()
    if (!trusted(event)) {
      return desktopUpdateStatus(currentVersion, null)
    }
    try {
      const base = new URL(__OCEAN_GATEWAY_URL__).href.replace(/\/$/, '')
      const response = await fetch(`${base}/api/version`, {
        signal: AbortSignal.timeout(10_000)
      })
      if (!response.ok) return desktopUpdateStatus(currentVersion, null)
      return desktopUpdateStatus(currentVersion, await response.json())
    } catch {
      return desktopUpdateStatus(currentVersion, null)
    }
  })
  ipcMain.handle('app-open-external', async (event, url: unknown) => {
    if (!trusted(event) || typeof url !== 'string'
      || !url.startsWith('https://') || url.length > 2048) return false
    await shell.openExternal(url)
    return true
  })
  ipcMain.handle('workspace-host-local-chat', async (event, request: unknown) => {
    if (!trusted(event)) throw new Error('Untrusted local chat request.')
    const chat = request as Partial<LocalChatRequest> | null
    if (!chat || typeof chat.requestId !== 'string' || !chat.requestId || chat.requestId.length > 128 ||
        typeof chat.prompt !== 'string' || !chat.prompt.trim() || chat.prompt.length > 200_000 ||
        (chat.sessionId !== undefined && (typeof chat.sessionId !== 'string' || chat.sessionId.length > 128)) ||
        (chat.parentSessionId !== undefined && (typeof chat.parentSessionId !== 'string' ||
          !chat.parentSessionId || chat.parentSessionId.length > 128 ||
          chat.sessionId === undefined || chat.parentSessionId === chat.sessionId)) ||
        (chat.workspace !== undefined && (typeof chat.workspace !== 'string' || !chat.workspace ||
          chat.workspace.length > 4096 || !isAbsolute(chat.workspace))) ||
        (chat.permissionMode !== undefined && chat.permissionMode !== 'manual' && chat.permissionMode !== 'auto' && chat.permissionMode !== 'bypass') ||
        (chat.modelId !== undefined && (typeof chat.modelId !== 'string' || !chat.modelId || chat.modelId.length > 128)) ||
        (chat.reasoningEffort !== undefined && chat.reasoningEffort !== 'low' && chat.reasoningEffort !== 'high' && chat.reasoningEffort !== 'max') ||
        (chat.worktree !== undefined && typeof chat.worktree !== 'boolean') ||
        (chat.worktree === true && chat.workspace === undefined) ||
        (chat.branch !== undefined && (typeof chat.branch !== 'string' || !chat.branch ||
          chat.branch.length > 1024 ||
          // eslint-disable-next-line no-control-regex
          /[\u0000-\u001f\u007f]/.test(chat.branch))) ||
        (chat.branch !== undefined && chat.workspace === undefined) ||
        (chat.attachments !== undefined && (!Array.isArray(chat.attachments) ||
          chat.attachments.length > 10 ||
          chat.attachments.some((attachment) => !attachment ||
            typeof attachment.name !== 'string' || !attachment.name ||
            attachment.name.length > 512 ||
            typeof attachment.mediaType !== 'string' ||
            attachment.mediaType.length > 128 ||
            (typeof attachment.dataBase64 === 'string') ===
              (typeof attachment.referencePath === 'string') ||
            (typeof attachment.dataBase64 === 'string' &&
              attachment.dataBase64.length > 36 * 1024 * 1024) ||
            (typeof attachment.referencePath === 'string' &&
              (!attachment.referencePath ||
                attachment.referencePath.length > 4096))))) ||
        (chat.additionalDirectories !== undefined &&
          (!Array.isArray(chat.additionalDirectories) ||
            chat.additionalDirectories.length > 16 ||
            chat.additionalDirectories.some((directory) =>
              typeof directory !== 'string' || !directory ||
              directory.length > 4096 || !isAbsolute(directory)))) ||
        (chat.skillName !== undefined && (typeof chat.skillName !== 'string' || !chat.skillName ||
          chat.skillName.length > 128 || /[\s/]/.test(chat.skillName))) ||
        (chat.webSearch !== undefined && typeof chat.webSearch !== 'boolean') ||
        (chat.knowledge !== undefined && typeof chat.knowledge !== 'boolean') ||
        (chat.memoryEnabled !== undefined && typeof chat.memoryEnabled !== 'boolean') ||
        (chat.history !== undefined && (!Array.isArray(chat.history) || chat.history.length > 200 ||
          chat.history.some((message) => !message ||
            (message.role !== 'user' && message.role !== 'assistant') ||
            typeof message.content !== 'string' || message.content.length > 200_000)))) {
      throw new Error('Invalid local chat request.')
    }
    const requestId = chat.requestId
    await workspaceHost.localChat(
      {
        requestId,
        prompt: chat.prompt,
        history: chat.history,
        sessionId: chat.sessionId,
        parentSessionId: chat.parentSessionId,
        workspace: chat.workspace,
        permissionMode: chat.permissionMode,
        modelId: chat.modelId,
        reasoningEffort: chat.reasoningEffort,
        worktree: chat.worktree,
        branch: chat.branch,
        attachments: chat.attachments,
        additionalDirectories: chat.additionalDirectories,
        skillName: chat.skillName,
        webSearch: chat.webSearch,
        knowledge: chat.knowledge,
        memoryEnabled: chat.memoryEnabled
      },
      (chatEvent) => {
        if (!mainWindow.isDestroyed()) {
          mainWindow.webContents.send('workspace-host-local-chat-event', { requestId, event: chatEvent })
        }
      }
    )
  })
  ipcMain.handle('workspace-host-local-chat-cancel', (event, requestId: unknown) => {
    if (!trusted(event)) return
    if (typeof requestId === 'string' && requestId.length <= 128) workspaceHost.cancelLocalChat(requestId)
  })
  ipcMain.handle('workspace-host-local-history', (event, request: unknown) => {
    if (!trusted(event)) throw new Error('Untrusted local history request.')
    const query = request as { sessionId?: unknown; workspace?: unknown } | null
    if (!query || typeof query.sessionId !== 'string' || !query.sessionId ||
        query.sessionId.length > 128 ||
        (query.workspace !== undefined && (typeof query.workspace !== 'string' ||
          !query.workspace || query.workspace.length > 4096 ||
          !isAbsolute(query.workspace)))) {
      throw new Error('Invalid local history request.')
    }
    return workspaceHost.localHistory(query.sessionId, query.workspace)
  })
  ipcMain.handle('workspace-host-local-sessions', (event, request: unknown) => {
    if (!trusted(event)) throw new Error('Untrusted local session request.')
    const query = request as {
      action?: unknown; id?: unknown; query?: unknown
      archived?: unknown; pinned?: unknown; title?: unknown
    } | null
    const actions = [
      'list', 'search', 'archive', 'delete', 'rename', 'pin',
      'export', 'retry-save'
    ]
    if (!query || typeof query.action !== 'string'
        || !actions.includes(query.action)
        || (query.action !== 'list' && query.action !== 'search'
          && (typeof query.id !== 'string' || !query.id
            || query.id.length > 128))
        || (query.action === 'search'
          && (typeof query.query !== 'string' || !query.query.trim()
            || query.query.length > 200))
        || (query.action === 'archive' && typeof query.archived !== 'boolean')
        || (query.action === 'pin' && typeof query.pinned !== 'boolean')
        || (query.action === 'rename'
          && (typeof query.title !== 'string' || !query.title.trim()
            || query.title.length > 200))) {
      throw new Error('Invalid local session request.')
    }
    switch (query.action) {
      case 'list': return workspaceHost.listLocalSessions()
      case 'search':
        return workspaceHost.searchLocalSessions(query.query as string)
      case 'archive':
        return workspaceHost.setLocalSessionArchived(
          query.id as string, query.archived as boolean)
      case 'delete':
        return workspaceHost.deleteLocalSession(query.id as string)
      case 'clear':
        return workspaceHost.clearLocalSession(query.id as string)
      case 'rename':
        return workspaceHost.renameLocalSession(
          query.id as string, query.title as string)
      case 'pin':
        return workspaceHost.setLocalSessionPinned(
          query.id as string, query.pinned as boolean)
      case 'export':
        return workspaceHost.exportLocalSession(query.id as string)
      default:
        return workspaceHost.retryLocalHistorySave(query.id as string)
    }
  })
  for (const [channel, run] of [
    ['workspace-host-local-side-chats',
      (query: { parentSessionId: string }) =>
        workspaceHost.localSideChats(query.parentSessionId)],
    ['workspace-host-local-side-chat-delete',
      (query: { id: string; parentSessionId: string }) =>
        workspaceHost.deleteLocalSideChat(query.id, query.parentSessionId)],
    ['workspace-host-local-side-chat-clear',
      (query: { id: string; parentSessionId: string }) =>
        workspaceHost.clearLocalSideChat(query.id, query.parentSessionId)],
    ['workspace-host-local-side-chat-directories',
      (query: { id: string; parentSessionId: string; directories: string[] }) =>
        workspaceHost.updateLocalSideChatDirectories(
          query.id, query.parentSessionId, query.directories)]
  ] as const) {
    ipcMain.handle(channel, (event, request: unknown) => {
      if (!trusted(event)) throw new Error('Untrusted side chat request.')
      const query = request as {
        id?: unknown; parentSessionId?: unknown; directories?: unknown
      } | null
      if (!query || typeof query.parentSessionId !== 'string'
          || !query.parentSessionId || query.parentSessionId.length > 128
          || (channel !== 'workspace-host-local-side-chats'
            && (typeof query.id !== 'string' || !query.id
              || query.id.length > 128))
          || (channel === 'workspace-host-local-side-chat-directories'
            && (!Array.isArray(query.directories)
              || query.directories.length > 16
              || query.directories.some((directory) =>
                typeof directory !== 'string' || !directory
                || directory.length > 4096 || !isAbsolute(directory))))) {
        throw new Error('Invalid side chat request.')
      }
      return run(query as never)
    })
  }
  ipcMain.handle('workspace-host-local-workspace-trust', (event, request: unknown) => {
    if (!trusted(event)) throw new Error('Untrusted workspace trust request.')
    const query = request as { workspacePath?: unknown; confirm?: unknown } | null
    if (!query || typeof query.workspacePath !== 'string' || !query.workspacePath ||
        query.workspacePath.length > 4096 || !isAbsolute(query.workspacePath) ||
        (query.confirm !== undefined && typeof query.confirm !== 'boolean')) {
      throw new Error('Invalid workspace trust request.')
    }
    return workspaceHost.localWorkspaceTrust(query.workspacePath, query.confirm === true)
  })
  ipcMain.handle('workspace-host-local-skills', (event, request: unknown) => {
    if (!trusted(event)) throw new Error('Untrusted local skills request.')
    const query = request as {
      workspace?: unknown; additionalDirectories?: unknown
    } | null
    if (!query ||
        (query.workspace !== undefined && (typeof query.workspace !== 'string' ||
          !query.workspace || query.workspace.length > 4096 ||
          !isAbsolute(query.workspace))) ||
        (query.additionalDirectories !== undefined &&
          (!Array.isArray(query.additionalDirectories) ||
            query.additionalDirectories.length > 16 ||
            query.additionalDirectories.some((directory) =>
              typeof directory !== 'string' || !directory ||
              directory.length > 4096 || !isAbsolute(directory))))) {
      throw new Error('Invalid local skills request.')
    }
    return workspaceHost.localSkills(
      query.workspace as string | undefined,
      query.additionalDirectories as string[] | undefined)
  })
  ipcMain.handle('workspace-host-local-status', (event) => {
    if (!trusted(event)) throw new Error('Untrusted local runtime status request.')
    return workspaceHost.localStatus()
  })
  // Memory settings switch (one control, cloud + local): absent
  // enabled reads the local user-layer opt-in, a boolean writes it.
  ipcMain.handle('workspace-host-local-memory-sensitive-topics', (event, request: unknown) => {
    if (!trusted(event)) throw new Error('Untrusted local memory settings request.')
    const query = request as { enabled?: unknown } | null
    if (!query || (query.enabled !== undefined && typeof query.enabled !== 'boolean')) {
      throw new Error('Invalid local memory settings request.')
    }
    return workspaceHost.localMemorySensitiveTopics(query.enabled as boolean | undefined)
  })
  ipcMain.handle('workspace-host-local-approval-response', (event, response: unknown) => {
    if (!trusted(event)) return false
    const reply = response as {
      requestId?: unknown; approvalId?: unknown; approved?: unknown
      feedback?: unknown; mode?: unknown; ruleScope?: unknown
      inquiryResponse?: unknown
    } | null
    if (!reply || typeof reply.requestId !== 'string' || !reply.requestId ||
        reply.requestId.length > 128 || typeof reply.approvalId !== 'string' ||
        !reply.approvalId || reply.approvalId.length > 128 ||
        typeof reply.approved !== 'boolean' ||
        (reply.feedback !== undefined &&
          (typeof reply.feedback !== 'string' || reply.feedback.length > 2000)) ||
        (reply.mode !== undefined && reply.mode !== 'manual' && reply.mode !== 'auto' && reply.mode !== 'bypass') ||
        (reply.ruleScope !== undefined && reply.ruleScope !== 'session' && reply.ruleScope !== 'persistent') ||
        (reply.inquiryResponse !== undefined &&
          (typeof reply.inquiryResponse !== 'object' || reply.inquiryResponse === null ||
            JSON.stringify(reply.inquiryResponse).length > 16384))) return false
    return workspaceHost.respondLocalApproval(reply.requestId, reply.approvalId, reply.approved, {
      feedback: reply.feedback as string | undefined,
      mode: reply.mode as 'manual' | 'auto' | 'bypass' | undefined,
      ruleScope: reply.ruleScope as 'session' | 'persistent' | undefined,
      inquiryResponse: reply.inquiryResponse
    })
  })
  ipcMain.handle('workspace-host-local-branch', (event, workspacePath: unknown) => {
    if (!trusted(event)) throw new Error('Untrusted local branch request.')
    if (typeof workspacePath !== 'string' || !workspacePath ||
        workspacePath.length > 4096 || !isAbsolute(workspacePath)) {
      throw new Error('Invalid local branch request.')
    }
    return workspaceHost.localBranch(workspacePath)
  })
  ipcMain.handle('workspace-host-local-worktrees', (event, workspacePath: unknown) => {
    if (!trusted(event)) throw new Error('Untrusted worktree request.')
    if (typeof workspacePath !== 'string' || !workspacePath ||
        workspacePath.length > 4096 || !isAbsolute(workspacePath)) {
      throw new Error('Invalid worktree request.')
    }
    return workspaceHost.localWorktrees(workspacePath)
  })
  ipcMain.handle('workspace-host-local-worktree-create', (event, request: unknown) => {
    if (!trusted(event)) throw new Error('Untrusted worktree request.')
    const creation = request as {
      workspacePath?: unknown; name?: unknown
    } | null
    if (!creation || typeof creation.workspacePath !== 'string' || !creation.workspacePath ||
        creation.workspacePath.length > 4096 || !isAbsolute(creation.workspacePath) ||
        typeof creation.name !== 'string' || !creation.name ||
        creation.name.length > 64) {
      throw new Error('Invalid worktree request.')
    }
    return workspaceHost.createLocalWorktree(
      creation.workspacePath, creation.name)
  })
  ipcMain.handle('workspace-host-local-worktree-remove', (event, request: unknown) => {
    if (!trusted(event)) throw new Error('Untrusted worktree request.')
    const removal = request as {
      workspacePath?: unknown; name?: unknown; commitFirst?: unknown
    } | null
    if (!removal || typeof removal.workspacePath !== 'string' || !removal.workspacePath ||
        removal.workspacePath.length > 4096 || !isAbsolute(removal.workspacePath) ||
        typeof removal.name !== 'string' || !removal.name || removal.name.length > 64 ||
        (removal.commitFirst !== undefined &&
          typeof removal.commitFirst !== 'boolean')) {
      throw new Error('Invalid worktree request.')
    }
    return workspaceHost.removeLocalWorktree(
      removal.workspacePath, removal.name, removal.commitFirst === true)
  })
  ipcMain.handle('workspace-host-local-branches', (event, workspacePath: unknown) => {
    if (!trusted(event)) throw new Error('Untrusted branch request.')
    if (typeof workspacePath !== 'string' || !workspacePath ||
        workspacePath.length > 4096 || !isAbsolute(workspacePath)) {
      throw new Error('Invalid branch request.')
    }
    return workspaceHost.listLocalBranches(workspacePath)
  })
  ipcMain.handle('workspace-host-local-branch-switch', (event, request: unknown) => {
    if (!trusted(event)) throw new Error('Untrusted branch request.')
    const query = request as {
      workspacePath?: unknown; branch?: unknown
    } | null
    if (!query || typeof query.workspacePath !== 'string' || !query.workspacePath ||
        query.workspacePath.length > 4096 || !isAbsolute(query.workspacePath) ||
        typeof query.branch !== 'string' || !query.branch ||
        query.branch.length > 1024) {
      throw new Error('Invalid branch request.')
    }
    return workspaceHost.switchLocalBranch(query.workspacePath, query.branch)
  })
  ipcMain.handle('workspace-host-local-session-worktree', (event, request: unknown) => {
    if (!trusted(event)) throw new Error('Untrusted worktree request.')
    const query = request as { workspacePath?: unknown; sessionId?: unknown } | null
    if (!query || typeof query.workspacePath !== 'string' || !query.workspacePath ||
        query.workspacePath.length > 4096 || !isAbsolute(query.workspacePath) ||
        typeof query.sessionId !== 'string' || !query.sessionId ||
        query.sessionId.length > 128) {
      throw new Error('Invalid worktree request.')
    }
    return workspaceHost.localSessionWorktree(query.workspacePath, query.sessionId)
  })

  const rewindRequest = (request: unknown, needsTarget: boolean) => {
    const query = request as {
      sessionId?: unknown; workspace?: unknown
      turnIndex?: unknown; checkpointId?: unknown; mode?: unknown
      additionalDirectories?: unknown
    } | null
    if (!query || typeof query.sessionId !== 'string' || !query.sessionId ||
        query.sessionId.length > 128 ||
        typeof query.workspace !== 'string' || !query.workspace ||
        query.workspace.length > 4096 || !isAbsolute(query.workspace)) return null
    const additionalDirectories = query.additionalDirectories === undefined
      ? undefined
      : Array.isArray(query.additionalDirectories) &&
          query.additionalDirectories.length <= 16 &&
          query.additionalDirectories.every((directory) =>
            typeof directory === 'string' && directory.length > 0 &&
            directory.length <= 4096 && isAbsolute(directory))
        ? query.additionalDirectories as string[]
        : null
    if (additionalDirectories === null) return null
    if (!needsTarget) return {
      sessionId: query.sessionId, workspace: query.workspace,
      additionalDirectories
    }
    const turnValid = Number.isInteger(query.turnIndex) &&
      (query.turnIndex as number) >= 0 && (query.turnIndex as number) <= 100_000 &&
      query.checkpointId === undefined
    const checkpointValid = typeof query.checkpointId === 'string' &&
      /^[a-f0-9-]{36}$/.test(query.checkpointId) && query.turnIndex === undefined
    const modeValid = query.mode === undefined || query.mode === 'both' ||
      query.mode === 'code' || query.mode === 'conversation'
    if ((!turnValid && !checkpointValid) || !modeValid) return null
    return {
      sessionId: query.sessionId,
      workspace: query.workspace,
      additionalDirectories,
      target: turnValid
        ? { turnIndex: query.turnIndex as number,
            mode: query.mode as 'both' | 'code' | 'conversation' | undefined }
        : { checkpointId: query.checkpointId as string }
    }
  }
  ipcMain.handle('workspace-host-local-rewind-list', (event, request: unknown) => {
    if (!trusted(event)) throw new Error('Untrusted rewind request.')
    const query = rewindRequest(request, false)
    if (!query) throw new Error('Invalid rewind request.')
    return workspaceHost.listLocalRewind(
      query.sessionId, query.workspace, query.additionalDirectories)
  })
  ipcMain.handle('workspace-host-local-rewind-preview', (event, request: unknown) => {
    if (!trusted(event)) throw new Error('Untrusted rewind request.')
    const query = rewindRequest(request, true)
    if (!query?.target) throw new Error('Invalid rewind request.')
    return workspaceHost.previewLocalRewind(
      query.sessionId, query.workspace, query.target,
      query.additionalDirectories)
  })
  ipcMain.handle('workspace-host-local-rewind-apply', (event, request: unknown) => {
    if (!trusted(event)) throw new Error('Untrusted rewind request.')
    const query = rewindRequest(request, true)
    if (!query?.target) throw new Error('Invalid rewind request.')
    return workspaceHost.applyLocalRewind(
      query.sessionId, query.workspace, query.target,
      query.additionalDirectories)
  })

  // User terminal/file surface: real PTY shell in the bound
  // workspace (native backend loaded lazily on first open) plus
  // workspace-confined file tree/read/save. Opening the terminal is
  // the user's own action, so no permission tier gates it; file
  // saves keep the manual-tier confirmation in terminal-file.ts.
  const terminals = new TerminalManager((id, event) => {
    if (!mainWindow.isDestroyed()) {
      mainWindow.webContents.send('local-terminal-event', { id, event })
    }
  }, async (options) => (await loadNodePtyFactory())(options))
  const validWorkspace = (value: unknown): value is string =>
    typeof value === 'string' && !!value && value.length <= 4096 && isAbsolute(value)
  const validRelPath = (value: unknown): value is string =>
    typeof value === 'string' && value.length <= 4096 && !value.includes('\0')
  const validMode = (value: unknown): value is PermissionMode =>
    value === 'manual' || value === 'auto' || value === 'bypass'
  const validDim = (value: unknown, max: number): value is number | undefined =>
    value === undefined
    || (typeof value === 'number' && Number.isFinite(value)
      && value >= 1 && value <= max)
  ipcMain.handle('local-terminal-start', (event, request: unknown) => {
    if (!trusted(event)) throw new Error('Untrusted terminal request.')
    const req = request as {
      id?: unknown; workspace?: unknown; cols?: unknown; rows?: unknown
    } | null
    if (!req || typeof req.id !== 'string' || !req.id || req.id.length > 128 ||
        !validWorkspace(req.workspace) || !validDim(req.cols, 500) ||
        !validDim(req.rows, 300)) {
      throw new Error('Invalid terminal request.')
    }
    return terminals.start({
      id: req.id, workspace: req.workspace, cols: req.cols, rows: req.rows
    })
  })
  ipcMain.handle('local-terminal-write', (event, request: unknown) => {
    if (!trusted(event)) throw new Error('Untrusted terminal request.')
    const req = request as { id?: unknown; data?: unknown } | null
    if (!req || typeof req.id !== 'string' || req.id.length > 128 ||
        typeof req.data !== 'string' || req.data.length > 65_536) {
      throw new Error('Invalid terminal request.')
    }
    terminals.write(req.id, req.data)
  })
  ipcMain.handle('local-terminal-resize', (event, request: unknown) => {
    if (!trusted(event)) return
    const req = request as { id?: unknown; cols?: unknown; rows?: unknown } | null
    if (req && typeof req.id === 'string' && req.id.length <= 128 &&
        validDim(req.cols, 500) && validDim(req.rows, 300) &&
        req.cols !== undefined && req.rows !== undefined) {
      terminals.resize(req.id, req.cols, req.rows)
    }
  })
  ipcMain.handle('local-terminal-interrupt', (event, id: unknown) => {
    if (!trusted(event)) return
    if (typeof id === 'string' && id.length <= 128) terminals.interrupt(id)
  })
  ipcMain.handle('local-terminal-kill', (event, id: unknown) => {
    if (!trusted(event)) return
    if (typeof id === 'string' && id.length <= 128) terminals.kill(id)
  })
  ipcMain.handle('local-terminal-snapshot', (event, id: unknown) => {
    if (!trusted(event)) throw new Error('Untrusted terminal request.')
    if (typeof id !== 'string' || id.length > 128) {
      throw new Error('Invalid terminal request.')
    }
    return terminals.snapshot(id)
  })
  ipcMain.handle('local-file-list', (event, request: unknown) => {
    if (!trusted(event)) throw new Error('Untrusted file request.')
    const req = request as { workspace?: unknown; path?: unknown } | null
    if (!req || !validWorkspace(req.workspace) || !validRelPath(req.path)) {
      throw new Error('Invalid file request.')
    }
    return listWorkspaceDir(req.workspace, req.path)
  })
  const fileSearchControllers = new Map<string, AbortController>()
  ipcMain.handle('local-file-search', async (event, request: unknown) => {
    if (!trusted(event)) throw new Error('Untrusted file request.')
    const req = request as {
      id?: unknown; workspace?: unknown; query?: unknown
      respectIgnore?: unknown; showDotFiles?: unknown
    } | null
    if (!req || typeof req.id !== 'string' || !req.id || req.id.length > 128 ||
        !validWorkspace(req.workspace) ||
        typeof req.query !== 'string' || req.query.length > 256 ||
        typeof req.respectIgnore !== 'boolean' ||
        typeof req.showDotFiles !== 'boolean') {
      throw new Error('Invalid file request.')
    }
    fileSearchControllers.get(req.id)?.abort()
    const controller = new AbortController()
    fileSearchControllers.set(req.id, controller)
    try {
      return await searchWorkspaceFiles(req.workspace, {
        query: req.query,
        respectIgnore: req.respectIgnore,
        showDotFiles: req.showDotFiles
      }, controller.signal)
    } finally {
      if (fileSearchControllers.get(req.id) === controller) {
        fileSearchControllers.delete(req.id)
      }
    }
  })
  ipcMain.handle('local-file-search-cancel', (event, id: unknown) => {
    if (!trusted(event)) return
    if (typeof id === 'string') fileSearchControllers.get(id)?.abort()
  })
  ipcMain.handle('local-git-changes', (event, request: unknown) => {
    if (!trusted(event)) throw new Error('Untrusted changes request.')
    const req = request as { workspace?: unknown; scope?: unknown } | null
    if (!req || !validWorkspace(req.workspace) ||
        (req.scope !== 'working-tree' && req.scope !== 'branch')) {
      throw new Error('Invalid changes request.')
    }
    return localGitChanges(req.workspace, req.scope)
  })
  ipcMain.handle('local-git-revert', (event, request: unknown) => {
    if (!trusted(event)) throw new Error('Untrusted changes request.')
    const req = request as {
      workspace?: unknown; path?: unknown; previousPath?: unknown
      group?: unknown; permissionMode?: unknown; confirmed?: unknown
    } | null
    if (!req || !validWorkspace(req.workspace) ||
        !validRelPath(req.path) || !req.path ||
        (req.previousPath !== undefined &&
          (!validRelPath(req.previousPath) || !req.previousPath)) ||
        (req.group !== 'staged' && req.group !== 'unstaged' &&
          req.group !== 'untracked') ||
        !validMode(req.permissionMode) ||
        (req.confirmed !== undefined && typeof req.confirmed !== 'boolean')) {
      throw new Error('Invalid changes request.')
    }
    return revertLocalGitChange({
      workspace: req.workspace, path: req.path,
      previousPath: req.previousPath, group: req.group,
      permissionMode: req.permissionMode, confirmed: req.confirmed
    })
  })
  ipcMain.handle('local-file-read', (event, request: unknown) => {
    if (!trusted(event)) throw new Error('Untrusted file request.')
    const req = request as { workspace?: unknown; path?: unknown } | null
    if (!req || !validWorkspace(req.workspace) || !validRelPath(req.path) || !req.path) {
      throw new Error('Invalid file request.')
    }
    return readWorkspaceFile(req.workspace, req.path)
  })
  ipcMain.handle('local-file-write', (event, request: unknown) => {
    if (!trusted(event)) throw new Error('Untrusted file request.')
    const req = request as {
      workspace?: unknown; path?: unknown; content?: unknown
      permissionMode?: unknown; confirmed?: unknown; expectedMtimeMs?: unknown
      create?: unknown
    } | null
    if (!req || !validWorkspace(req.workspace) || !validRelPath(req.path) || !req.path ||
        typeof req.content !== 'string' || req.content.length > 1_048_576 ||
        !validMode(req.permissionMode) ||
        (req.confirmed !== undefined && typeof req.confirmed !== 'boolean') ||
        (req.create !== undefined && typeof req.create !== 'boolean') ||
        (req.expectedMtimeMs !== undefined &&
          (typeof req.expectedMtimeMs !== 'number' || !Number.isFinite(req.expectedMtimeMs)))) {
      throw new Error('Invalid file request.')
    }
    return writeWorkspaceFile(req.workspace, req.path, req.content, {
      permissionMode: req.permissionMode,
      confirmed: req.confirmed,
      expectedMtimeMs: req.expectedMtimeMs,
      create: req.create
    })
  })
  // Files open menu: external editor (OS default association) and
  // reveal in the file manager. The user's own click, confined to
  // the bound workspace by resolveWorkspacePath (traversal and
  // symlink escapes rejected) — never an arbitrary path opener.
  const fileActionRequest = (request: unknown) => {
    const req = request as { workspace?: unknown; path?: unknown } | null
    if (!req || !validWorkspace(req.workspace) ||
        !validRelPath(req.path) || !req.path) {
      throw new Error('Invalid file request.')
    }
    return resolveWorkspacePath(req.workspace, req.path)
  }
  ipcMain.handle('local-file-open-external', async (event, request: unknown) => {
    if (!trusted(event)) throw new Error('Untrusted file request.')
    const target = fileActionRequest(request)
    const failure = await shell.openPath(target)
    if (failure) throw new Error(failure)
  })
  ipcMain.handle('local-file-reveal', (event, request: unknown) => {
    if (!trusted(event)) throw new Error('Untrusted file request.')
    shell.showItemInFolder(fileActionRequest(request))
  })
  ipcMain.handle('local-file-list-editors', (event) => {
    if (!trusted(event)) throw new Error('Untrusted file request.')
    return listExternalEditors()
  })
  ipcMain.handle('local-file-open-editor', async (event, request: unknown) => {
    if (!trusted(event)) throw new Error('Untrusted file request.')
    const req = request as { editor?: unknown } | null
    await openInExternalEditor(req?.editor, fileActionRequest(request))
  })

  // Right-sidebar Browser / iOS Simulator tabs + activity Create PR:
  // real host probes and owned processes (workspace-surfaces.ts).
  // Manual tier requires the UI confirmation flag for starting a dev
  // server and for creating a PR, same as the terminal surface.
  const devServers = new DevServerManager()
  const simulator = new SimulatorManager()
  const devRequest = (request: unknown) => {
    const req = request as {
      workspace?: unknown; permissionMode?: unknown; confirmed?: unknown; name?: unknown; detectedScript?: unknown
    } | null
    if (!req || !validWorkspace(req.workspace)
        || (req.name !== undefined && (typeof req.name !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(req.name)))
        || (req.detectedScript !== undefined && (typeof req.detectedScript !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(req.detectedScript) || req.name !== req.detectedScript))
        || !validMode(req.permissionMode)
        || (req.confirmed !== undefined
          && typeof req.confirmed !== 'boolean')) {
      throw new Error('Invalid dev server request.')
    }
    return {
      workspace: req.workspace, permissionMode: req.permissionMode,
      confirmed: req.confirmed, name: req.name as string | undefined, detectedScript: req.detectedScript as string | undefined
    }
  }
  const udidRequest = (value: unknown): string => {
    if (typeof value !== 'string' || value.length > 64) {
      throw new Error('Invalid simulator request.')
    }
    return value
  }
  ipcMain.handle('local-dev-server-info', (event, workspace: unknown) => {
    if (!trusted(event)) throw new Error('Untrusted dev server request.')
    if (!validWorkspace(workspace)) {
      throw new Error('Invalid dev server request.')
    }
    return devServers.info(workspace)
  })
  ipcMain.handle('local-dev-server-start', (event, request: unknown) => {
    if (!trusted(event)) throw new Error('Untrusted dev server request.')
    const options = devRequest(request)
    if (options.detectedScript) {
      saveDetectedDevServer(options.workspace, options.detectedScript, options)
    }
    return devServers.start(options)
  })
  ipcMain.handle('local-dev-server-save-all', (event, request: unknown) => {
    if (!trusted(event)) throw new Error('Untrusted dev server request.')
    const options = devRequest(request)
    const scripts = detectDevServerScripts(options.workspace).map(candidate => candidate.script)
    saveDetectedDevServers(options.workspace, scripts, options)
    return devServers.info(options.workspace)
  })
  ipcMain.handle('local-dev-server-stop', (event, request: unknown) => {
    if (!trusted(event)) throw new Error('Untrusted dev server request.')
    const value = typeof request === 'string' ? { workspace: request } : request as { workspace?: unknown; name?: unknown } | null
    if (!value || !validWorkspace(value.workspace)
        || (value.name !== undefined && (typeof value.name !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(value.name)))) {
      throw new Error('Invalid dev server request.')
    }
    return devServers.stop(value.workspace, value.name as string | undefined)
  })
  ipcMain.handle('local-dev-server-restart', (event, request: unknown) => {
    if (!trusted(event)) throw new Error('Untrusted dev server request.')
    return devServers.restart(devRequest(request))
  })
  ipcMain.handle('local-simulator-info', (event) => {
    if (!trusted(event)) throw new Error('Untrusted simulator request.')
    return simulator.info()
  })
  ipcMain.handle('local-simulator-boot', (event, udid: unknown) => {
    if (!trusted(event)) throw new Error('Untrusted simulator request.')
    return simulator.boot(udidRequest(udid))
  })
  ipcMain.handle('local-simulator-shutdown', (event, udid: unknown) => {
    if (!trusted(event)) throw new Error('Untrusted simulator request.')
    return simulator.shutdown(udidRequest(udid))
  })
  ipcMain.handle('local-simulator-open-app', (event) => {
    if (!trusted(event)) throw new Error('Untrusted simulator request.')
    return simulator.openApp()
  })
  ipcMain.handle('local-simulator-screenshot', (event, udid: unknown) => {
    if (!trusted(event)) throw new Error('Untrusted simulator request.')
    return simulator.screenshot(udidRequest(udid))
  })
  ipcMain.handle('local-simulator-record-start', (event, udid: unknown) => {
    if (!trusted(event)) throw new Error('Untrusted simulator request.')
    return simulator.startRecording(udidRequest(udid))
  })
  ipcMain.handle('local-simulator-record-stop', (event) => {
    if (!trusted(event)) throw new Error('Untrusted simulator request.')
    return simulator.stopRecording()
  })
  ipcMain.handle('local-simulator-erase', (event, udid: unknown) => {
    if (!trusted(event)) throw new Error('Untrusted simulator request.')
    return simulator.erase(udidRequest(udid))
  })
  ipcMain.handle('local-simulator-pbpaste', (event, udid: unknown) => {
    if (!trusted(event)) throw new Error('Untrusted simulator request.')
    return simulator.pasteboardGet(udidRequest(udid))
  })
  ipcMain.handle('local-simulator-pbcopy', (event, request: unknown) => {
    if (!trusted(event)) throw new Error('Untrusted simulator request.')
    const req = request as { udid?: unknown; text?: unknown } | null
    if (!req || typeof req.text !== 'string' || req.text.length > 100_000) {
      throw new Error('Invalid simulator request.')
    }
    return simulator.pasteboardSet(udidRequest(req.udid), req.text)
  })
  ipcMain.handle('local-browser-clear-data', async (event, partition: unknown) => {
    if (!trusted(event)) throw new Error('Untrusted browser request.')
    // Cookie tiers are distinct guest partitions; only the Ocean
    // browser partitions may be cleared, never an arbitrary one.
    const target = partition === undefined
      ? 'persist:ocean-browser' : partition
    if (target !== 'persist:ocean-browser' && target !== 'ocean-browser'
        && !(typeof target === 'string'
          && /^ocean-browser-ephemeral-[A-Za-z0-9-]{1,64}$/.test(target))) {
      throw new Error('Invalid browser partition.')
    }
    const guest = session.fromPartition(target)
    await guest.clearStorageData()
    await guest.clearCache()
  })
  ipcMain.handle('local-open-xcode', async (event) => {
    if (!trusted(event)) throw new Error('Untrusted simulator request.')
    if (process.platform !== 'darwin') {
      throw new Error('Xcode requires macOS.')
    }
    const { execFile } = await import('node:child_process')
    await new Promise<void>((resolve, reject) => {
      execFile('open', ['-a', 'Xcode'], (error) =>
        error ? reject(error) : resolve())
    })
  })
  ipcMain.handle('local-pr-status', (event, workspace: unknown) => {
    if (!trusted(event)) throw new Error('Untrusted PR request.')
    if (!validWorkspace(workspace)) throw new Error('Invalid PR request.')
    return prStatus(workspace)
  })
  ipcMain.handle('local-pr-create', (event, request: unknown) => {
    if (!trusted(event)) throw new Error('Untrusted PR request.')
    const req = request as {
      workspace?: unknown; title?: unknown; body?: unknown
      draft?: unknown; permissionMode?: unknown; confirmed?: unknown
    } | null
    if (!req || !validWorkspace(req.workspace)
        || typeof req.title !== 'string' || req.title.length > 300
        || (req.body !== undefined
          && (typeof req.body !== 'string' || req.body.length > 20_000))
        || (req.draft !== undefined && typeof req.draft !== 'boolean')
        || !validMode(req.permissionMode)
        || (req.confirmed !== undefined
          && typeof req.confirmed !== 'boolean')) {
      throw new Error('Invalid PR request.')
    }
    return createPr({
      workspace: req.workspace, title: req.title, body: req.body,
      draft: req.draft, permissionMode: req.permissionMode,
      confirmed: req.confirmed
    })
  })

  mainWindow.webContents.on('render-process-gone', () => {
    terminals.disposeAll()
    devServers.disposeAll()
    simulator.disposeAll()
    void workspaceHost.stop()
  })
  mainWindow.webContents.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument) void workspaceHost.stop()
  })
  mainWindow.on('closed', () => {
    if (process.platform !== 'win32') app.setBadgeCount(0)
    terminals.disposeAll()
    devServers.disposeAll()
    simulator.disposeAll()
    void workspaceHost.stop()
    ipcMain.removeHandler('workspace-host-session')
    ipcMain.removeHandler('workspace-host-info')
    ipcMain.removeHandler('attention-notify')
    ipcMain.removeHandler('attention-badge')
    ipcMain.removeHandler('app-check-update')
    ipcMain.removeHandler('app-open-external')
    ipcMain.removeHandler('workspace-host-local-chat')
    ipcMain.removeHandler('workspace-host-local-chat-cancel')
    ipcMain.removeHandler('workspace-host-local-status')
    ipcMain.removeHandler('workspace-host-local-memory-sensitive-topics')
    ipcMain.removeHandler('workspace-host-local-skills')
    ipcMain.removeHandler('workspace-host-local-workspace-trust')
    ipcMain.removeHandler('workspace-host-local-approval-response')
    ipcMain.removeHandler('workspace-host-local-branch')
    ipcMain.removeHandler('workspace-host-local-worktrees')
    ipcMain.removeHandler('workspace-host-local-worktree-remove')
    ipcMain.removeHandler('workspace-host-local-branches')
    ipcMain.removeHandler('workspace-host-local-session-worktree')
    ipcMain.removeHandler('workspace-host-local-rewind-list')
    ipcMain.removeHandler('workspace-host-local-rewind-preview')
    ipcMain.removeHandler('workspace-host-local-rewind-apply')
    ipcMain.removeHandler('local-terminal-start')
    ipcMain.removeHandler('local-terminal-write')
    ipcMain.removeHandler('local-terminal-resize')
    ipcMain.removeHandler('local-terminal-interrupt')
    ipcMain.removeHandler('local-terminal-kill')
    ipcMain.removeHandler('local-terminal-snapshot')
    ipcMain.removeHandler('local-file-list')
    ipcMain.removeHandler('local-file-search')
    ipcMain.removeHandler('local-file-search-cancel')
    ipcMain.removeHandler('local-git-changes')
    ipcMain.removeHandler('local-git-revert')
    ipcMain.removeHandler('local-file-read')
    ipcMain.removeHandler('local-file-write')
    ipcMain.removeHandler('local-file-open-external')
    ipcMain.removeHandler('local-file-reveal')
    ipcMain.removeHandler('local-file-list-editors')
    ipcMain.removeHandler('local-file-open-editor')
    ipcMain.removeHandler('local-dev-server-info')
    ipcMain.removeHandler('local-dev-server-start')
    ipcMain.removeHandler('local-dev-server-save-all')
    ipcMain.removeHandler('local-dev-server-stop')
    ipcMain.removeHandler('local-dev-server-restart')
    ipcMain.removeHandler('local-simulator-info')
    ipcMain.removeHandler('local-simulator-boot')
    ipcMain.removeHandler('local-simulator-shutdown')
    ipcMain.removeHandler('local-simulator-open-app')
    ipcMain.removeHandler('local-simulator-screenshot')
    ipcMain.removeHandler('local-simulator-record-start')
    ipcMain.removeHandler('local-simulator-record-stop')
    ipcMain.removeHandler('local-simulator-erase')
    ipcMain.removeHandler('local-simulator-pbpaste')
    ipcMain.removeHandler('local-simulator-pbcopy')
    ipcMain.removeHandler('local-browser-clear-data')
    ipcMain.removeHandler('local-open-xcode')
    ipcMain.removeHandler('local-pr-status')
    ipcMain.removeHandler('local-pr-create')
  })

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

// This method will be called when Electron has finished
// initialization and is ready to create browser windows.
// Some APIs can only be used after this event occurs.
if (!app.requestSingleInstanceLock()) app.quit()
else app.whenReady().then(() => {
  workspaceHost = new WorkspaceHost(
    new URL(__OCEAN_GATEWAY_URL__).href.replace(/\/$/, ''),
    app.getPath('userData'),
    join(__dirname, 'workspace-host.cjs')
  )
  let stopped = false
  app.on('before-quit', (event) => {
    if (stopped) return
    event.preventDefault()
    void workspaceHost.stop().then(() => {
      stopped = true
      app.quit()
    })
  })
  if (process.platform === 'darwin') {
    app.dock?.setIcon(icon)
    app.setAboutPanelOptions({
      applicationName: 'Ocean',
      applicationVersion: app.getVersion(),
      version: app.getVersion(),
      iconPath: join(__dirname, '../../resources/icon.png')
    })
  }

  // Set app user model id for windows
  electronApp.setAppUserModelId('com.ocean.desktop')

  // Default open or close DevTools by F12 in development
  // and ignore CommandOrControl + R in production.
  // see https://github.com/alex8088/electron-toolkit/tree/master/packages/utils
  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window)
  })

  // IPC test
  ipcMain.on('ping', () => console.log('pong'))

  // Native File System Operations for Local Projects
  ipcMain.handle('create-local-project', async (_, projectName: string) => {
    try {
      const oceanDir = join(os.homedir(), 'Documents', 'Ocean');
      if (!fs.existsSync(oceanDir)) {
        fs.mkdirSync(oceanDir, { recursive: true });
      }
      const projectPath = join(oceanDir, projectName);
      if (!fs.existsSync(projectPath)) {
        fs.mkdirSync(projectPath, { recursive: true });
      }
      return { success: true, path: projectPath };
    } catch (err: any) {
      console.error('Failed to create local project directory:', err);
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle('open-folder-picker', async () => {
    try {
      const result = await dialog.showOpenDialog({
        properties: ['openDirectory', 'createDirectory']
      });
      if (!result.canceled && result.filePaths.length > 0) {
        return { success: true, path: result.filePaths[0] };
      }
      return { success: false, canceled: true };
    } catch (err: any) {
      console.error('Failed to open folder picker:', err);
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle('reveal-in-finder', async (_, targetPath: string) => {
    try {
      if (fs.existsSync(targetPath)) {
        shell.showItemInFolder(targetPath);
        return { success: true };
      }
      return { success: false, error: 'Path does not exist' };
    } catch (err: any) {
      console.error('Failed to reveal in finder:', err);
      return { success: false, error: err.message };
    }
  });

  createWindow()

  app.on('activate', function () {
    // On macOS it's common to re-create a window in the app when the
    // dock icon is clicked and there are no other windows open.
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

// Quit when all windows are closed, except on macOS. There, it's common
// for applications and their menu bar to stay active until the user quits
// explicitly with Cmd + Q.
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

// In this file you can include the rest of your app's specific main process
// code. You can also put them in separate files and require them here.
