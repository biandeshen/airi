import type { BrowserWindow } from 'electron'

import type { FileLoggerHandle } from './app/file-logger'

import process, { env, platform } from 'node:process'

import { dirname, join } from 'node:path'
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import messages from '@proj-airi/i18n/locales'

import { electronApp, optimizer } from '@electron-toolkit/utils'
import { Format, LogLevel, setGlobalFormat, setGlobalHookPostLog, setGlobalLogLevel, useLogg } from '@guiiai/logg'
import { createContext } from '@moeru/eventa/adapters/electron/main'
import { hasSelectedScreenCaptureSource, initScreenCaptureForMain } from '@proj-airi/electron-screen-capture/main'
import { app, ipcMain, session } from 'electron'
import { noop } from 'es-toolkit'
import { createLoggLogger, injeca, lifecycle } from 'injeca'
import { isLinux } from 'std-env'

import icon from '../../resources/icon.png?asset'

import { openDebugger, setupDebugger } from './app/debugger'
import { nullFileLoggerHandle, setupFileLogger } from './app/file-logger'
import { installSingleInstanceGuard } from './app/single-instance'
import { createArtistryConfig } from './configs/artistry'
import { createGlobalAppConfig } from './configs/global'
import { emitAppBeforeQuit, emitAppReady, emitAppWindowAllClosed } from './libs/bootkit/lifecycle'
import { setElectronMainDirname } from './libs/electron/location'
import { createI18n } from './libs/i18n'
import { createWindowAuthManagerService } from './services/airi/auth'
import { setupServerChannel } from './services/airi/channel-server'
import { setupGodotStageManager } from './services/airi/godot-stage'
import { setupBuiltInServer } from './services/airi/http-server'
import { setupMcpStdioManager } from './services/airi/mcp-servers'
import { setupExtensionHost } from './services/airi/plugins'
import { setupArtistryBridge } from './services/airi/widgets/artistry-bridge'
import { setupAutoUpdater } from './services/electron/auto-updater'
import { setupGlobalShortcutService } from './services/electron/global-shortcut'
import { setupMediaPermissionHandlers } from './services/electron/media-permissions'
import { setupTray } from './tray'
import { setupAboutWindowReusable } from './windows/about'
import { setupBeatSync } from './windows/beat-sync'
import { setupCaptionWindowManager } from './windows/caption'
import { setupChatWindowReusableFunc } from './windows/chat'
import { isDesktopOverlayEnabled, setupDesktopOverlayWindow } from './windows/desktop-overlay'
import { setupDevtoolsWindow } from './windows/devtools'
import { setupEditorWindowManager } from './windows/editor'
import { setupHomeWindowManager } from './windows/home'
import { setupMainWindow } from './windows/main'
import { setupNoticeWindowManager } from './windows/notice'
import { setupOnboardingWindowManager } from './windows/onboarding'
import { setupSettingsWindowReusableFunc } from './windows/settings'
import { setupSpotlightWindowManager } from './windows/spotlight'
import { setupWidgetsWindowManager } from './windows/widgets'
import { createWorldStateElectronService, setupWorldStateService } from './world-state'
import { AutonomousScheduler } from './autonomous-scheduler'
import { createChatStateService } from './chat-state'
import { createChatCommandService } from './chat-command'
import { DecisionAI } from './decision-ai'
import { ExecutionAI } from './execution-ai'
import type { LlmConfig } from './execution-ai'
import { WorldEngine } from './world-engine'

// TODO: once we refactored eventa to support window-namespaced contexts,
// we can remove the setMaxListeners call below since eventa will be able to dispatch and
// manage events within eventa's context system.
ipcMain.setMaxListeners(100)

setElectronMainDirname(dirname(fileURLToPath(import.meta.url)))
setGlobalFormat(Format.Pretty)
setGlobalLogLevel(LogLevel.Log)
setupDebugger()

const log = useLogg('main').useGlobalConfig()

const appUserDataPath = env.APP_USER_DATA_PATH?.trim()
if (appUserDataPath) {
  app.setPath('userData', appUserDataPath)
}

// Thanks to [@blurymind](https://github.com/blurymind),
//
// When running Electron on Linux, navigator.gpu.requestAdapter() fails.
// In order to enable WebGPU and process the shaders fast enough, we need the following
// command line switches to be set.
//
// https://github.com/electron/electron/issues/41763#issuecomment-2051725363
// https://github.com/electron/electron/issues/41763#issuecomment-3143338995
if (isLinux) {
  app.commandLine.appendSwitch('enable-features', 'SharedArrayBuffer')
  app.commandLine.appendSwitch('enable-unsafe-webgpu')
  app.commandLine.appendSwitch('enable-features', 'Vulkan')

  // NOTICE: we need UseOzonePlatform, WaylandWindowDecorations for working on Wayland.
  // Partially related to https://github.com/electron/electron/issues/41551, since X11 is deprecating now,
  // we can safely remove the feature flags for Electron once they made it default supported.
  // Fixes: https://github.com/moeru-ai/airi/issues/757
  // Ref: https://github.com/mmaura/poe2linuxcompanion/blob/90664607a147ea5ccea28df6139bd95fb0ebab0e/electron/main/index.ts#L28-L46
  if (env.XDG_SESSION_TYPE === 'wayland') {
    app.commandLine.appendSwitch('enable-features', 'GlobalShortcutsPortal')

    app.commandLine.appendSwitch('enable-features', 'UseOzonePlatform')
    app.commandLine.appendSwitch('enable-features', 'WaylandWindowDecorations')
  }
}

app.dock?.setIcon(icon)
electronApp.setAppUserModelId('ai.moeru.airi')

// Track the real user-facing AIRI window because the process also owns hidden utility windows.
// The second-instance handler should restore the main UI instead of accidentally surfacing internals.
let userFacingMainWindow: BrowserWindow | undefined
const shouldStartMainProcess = installSingleInstanceGuard({ app, getWindow: () => userFacingMainWindow })

if (shouldStartMainProcess) {
  initScreenCaptureForMain()
}

let fileLogger: FileLoggerHandle = nullFileLoggerHandle
let skipFileLogging = false

app.whenReady().then(async () => {
  if (!shouldStartMainProcess) {
    return
  }

  setupMediaPermissionHandlers(session.defaultSession, hasSelectedScreenCaptureSource)

  // Initialize file logger and register the hook
  fileLogger = await setupFileLogger()

  // Register the global hook for file logging
  setGlobalHookPostLog((_, formatted) => {
    if (skipFileLogging || fileLogger.logFileFd === null)
      return
    void fileLogger.appendLog(formatted)
  })

  injeca.setLogger(createLoggLogger(useLogg('injeca').useGlobalConfig()))

  const appConfig = injeca.provide('configs:app', () => createGlobalAppConfig())
  const artistryConfig = injeca.provide('configs:artistry', () => createArtistryConfig())
  const electronApp = injeca.provide('host:electron:app', () => app)
  const autoUpdater = injeca.provide('services:auto-updater', {
    dependsOn: { appConfig },
    build: ({ dependsOn }) => setupAutoUpdater({
      enabled: import.meta.env.VITE_DISTRIBUTION !== 'steam',
      getStoredUpdateLane: () => dependsOn.appConfig.get()?.updateChannel,
      setStoredUpdateLane: (lane) => {
        const currentConfig = dependsOn.appConfig.get()
        dependsOn.appConfig.update({
          language: currentConfig?.language ?? 'en',
          updateChannel: lane,
        })
      },
    }),
  })

  const i18n = injeca.provide('libs:i18n', {
    dependsOn: { appConfig },
    build: ({ dependsOn }) => createI18n({ messages, locale: dependsOn.appConfig.get()?.language }),
  })

  const serverChannel = injeca.provide('modules:channel-server', {
    dependsOn: { app: electronApp, lifecycle },
    build: async ({ dependsOn }) => setupServerChannel(dependsOn),
  })

  const airiHttpServer = injeca.provide('modules:airi-http-server', {
    build: async () => setupBuiltInServer({ servers: [] }),
  })

  const godotStageManager = injeca.provide('modules:godot-stage-manager', {
    build: async () => setupGodotStageManager(),
  })

  const mcpStdioManager = injeca.provide('modules:mcp-stdio-manager', {
    build: async () => setupMcpStdioManager(),
  })

  const widgetsManager = injeca.provide('windows:widgets', {
    dependsOn: { serverChannel, i18n },
    build: ({ dependsOn }) => setupWidgetsWindowManager(dependsOn),
  })

  const pluginHost = injeca.provide('modules:plugin-host', {
    dependsOn: { serverChannel, widgetsManager },
    build: ({ dependsOn }) => setupExtensionHost(dependsOn),
  })

  const windowAuthManager = injeca.provide('services:window-auth-manager', () => createWindowAuthManagerService())

  const globalShortcut = injeca.provide('services:global-shortcut', () => setupGlobalShortcutService())

  // BeatSync will create a background window to capture and process audio.
  const beatSync = injeca.provide('windows:beat-sync', () => setupBeatSync())

  const devtoolsMarkdownStressWindow = injeca.provide('windows:devtools:markdown-stress', () => setupDevtoolsWindow())

  const onboardingWindowManager = injeca.provide('windows:onboarding', {
    dependsOn: { serverChannel, i18n, windowAuthManager },
    build: ({ dependsOn }) => setupOnboardingWindowManager(dependsOn),
  })

  const noticeWindow = injeca.provide('windows:notice', {
    dependsOn: { i18n, serverChannel },
    build: ({ dependsOn }) => setupNoticeWindowManager(dependsOn),
  })

  const aboutWindow = injeca.provide('windows:about', {
    dependsOn: { autoUpdater, i18n, serverChannel },
    build: ({ dependsOn }) => setupAboutWindowReusable(dependsOn),
  })

  const chatWindow = injeca.provide('windows:chat', {
    dependsOn: { widgetsManager, serverChannel, mcpStdioManager, i18n },
    build: ({ dependsOn }) => setupChatWindowReusableFunc(dependsOn),
  })

  const spotlightWindow = injeca.provide('windows:spotlight', {
    dependsOn: { serverChannel, i18n, chatWindow, globalShortcut, appConfig },
    build: ({ dependsOn }) => setupSpotlightWindowManager(dependsOn),
  })

  const editorWindow = injeca.provide('windows:editor', {
    dependsOn: { serverChannel, i18n },
    build: ({ dependsOn }) => setupEditorWindowManager(dependsOn),
  })

  const homeWindow = injeca.provide('windows:home', {
    dependsOn: { serverChannel, i18n },
    build: ({ dependsOn }) => setupHomeWindowManager(dependsOn),
  })

  const settingsWindow = injeca.provide('windows:settings', {
    dependsOn: { widgetsManager, beatSync, autoUpdater, devtoolsWindow: devtoolsMarkdownStressWindow, serverChannel, godotStageManager, mcpStdioManager, i18n, windowAuthManager, globalShortcut, spotlightWindow },
    build: async ({ dependsOn }) =>
      setupSettingsWindowReusableFunc({
        ...dependsOn,
        getMainWindow: () => userFacingMainWindow,
      }),
  })

  const mainWindow = injeca.provide('windows:main', {
    dependsOn: { editorWindow, homeWindow, settingsWindow, chatWindow, widgetsManager, noticeWindow, beatSync, autoUpdater, serverChannel, godotStageManager, mcpStdioManager, i18n, onboardingWindowManager, windowAuthManager },
    build: async ({ dependsOn }) => setupMainWindow({
      ...dependsOn,
      onWindowCreated: (window) => {
        userFacingMainWindow = window
      },
    }),
  })

  const captionWindow = injeca.provide('windows:caption', {
    dependsOn: { mainWindow, serverChannel, i18n },
    build: async ({ dependsOn }) => setupCaptionWindowManager(dependsOn),
  })

  const tray = injeca.provide('app:tray', {
    dependsOn: { mainWindow, settingsWindow, captionWindow, widgetsWindow: widgetsManager, serverChannel, beatSyncBgWindow: beatSync, aboutWindow, i18n },
    build: async ({ dependsOn }) => setupTray(dependsOn),
  })

  // Desktop grounding overlay — gated by AIRI_DESKTOP_OVERLAY=1
  if (isDesktopOverlayEnabled()) {
    const desktopOverlay = injeca.provide('windows:desktop-overlay', {
      dependsOn: { mcpStdioManager, serverChannel, i18n },
      build: async ({ dependsOn }) => setupDesktopOverlayWindow(dependsOn),
    })

    // NOTICE: Separate invoke ensures the overlay is eagerly built.
    // Without this, injeca.start() would skip it because no other
    // provider depends on 'windows:desktop-overlay'.
    injeca.invoke({
      dependsOn: { desktopOverlay },
      callback: noop,
    })
  }

  // 世界状态存储（P1-T1）：主进程单一权威源，通过 eventa 广播给主窗口
  const worldState = injeca.provide('modules:world-state', {
    dependsOn: { serverChannel, mainWindow },
    build: ({ dependsOn }) => {
      const service = setupWorldStateService()
      const { context } = createContext(ipcMain, dependsOn.mainWindow)
      createWorldStateElectronService({ context, service, window: dependsOn.mainWindow })
      return service
    },
  })

  // NOTICE: Separate invoke ensures world-state is eagerly built.
  // Without this, injeca.start() would skip it because no other provider depends on it.
  injeca.invoke({
    dependsOn: { worldState },
    callback: noop,
  })

  // 世界切换时自动控制窗口显示/隐藏（P2-T3）：
  // 切到私有世界 → 打开家园窗口 + 隐藏桌面桌宠
  // 切回用户世界 → 显示桌面桌宠 + 隐藏家园窗口
  injeca.invoke({
    dependsOn: { worldState, homeWindow, mainWindow },
    callback: ({ worldState, homeWindow, mainWindow }) => {
      let lastWorld = worldState.getState().currentWorld
      worldState.subscribe((state) => {
        if (state.currentWorld === lastWorld) {
          return
        }
        lastWorld = state.currentWorld
        if (state.currentWorld === 'private') {
          // 切到私有世界：打开家园窗口，隐藏桌面桌宠
          void homeWindow.openWindow()
          if (!mainWindow.isDestroyed()) {
            mainWindow.hide()
          }
        }
        else {
          // 切回用户世界：显示桌面桌宠，隐藏家园窗口
          if (!mainWindow.isDestroyed()) {
            mainWindow.show()
          }
          void homeWindow.hide()
        }
      })
    },
  })

  // 编辑器窗口也注册 world-state service（P1-T10）：
  // invoke handler 注册在 ipcMain 上是全局的，任何窗口都能调；
  // 但 state-changed 事件广播是 per-window 的，editorWindow 需要独立注册才能收到推送
  injeca.invoke({
    dependsOn: { worldState, editorWindow },
    callback: async ({ worldState, editorWindow }) => {
      const win = await editorWindow.getWindow()
      const { context } = createContext(ipcMain, win)
      createWorldStateElectronService({ context, service: worldState, window: win })
    },
  })

  // 家园窗口也注册 world-state service（P2-T3）：
  // homeWindow 需要独立注册才能收到 state-changed 推送
  injeca.invoke({
    dependsOn: { worldState, homeWindow },
    callback: async ({ worldState, homeWindow }) => {
      const win = await homeWindow.getWindow()
      const { context } = createContext(ipcMain, win)
      createWorldStateElectronService({ context, service: worldState, window: win })
    },
  })

  // LLM 配置文件路径（onboarding 配置完成后持久化到文件，主进程读取）
  const llmConfigPath = join(app.getPath('userData'), 'llm-config.json')

  // 从配置文件读 LLM 配置，fallback 到环境变量
  function getLlmConfig(): LlmConfig {
    try {
      const data = readFileSync(llmConfigPath, 'utf8')
      const config = JSON.parse(data)
      return {
        baseURL: config.baseURL || env.OPENAI_BASE_URL || 'https://api.openai.com/v1',
        apiKey: config.apiKey || env.OPENAI_API_KEY || '',
        model: config.model || env.OPENAI_MODEL || 'gpt-4o-mini',
      }
    }
    catch {
      return {
        baseURL: env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1',
        apiKey: env.OPENAI_API_KEY ?? '',
        model: env.OPENAI_MODEL ?? 'gpt-4o-mini',
      }
    }
  }

  // AI 实例引用（配置更新时热更新）
  let decisionAIRef: DecisionAI | null = null
  let executionAIRef: ExecutionAI | null = null

  // 执行 AI（P1-T3）：收到主 AI 指令 → 读物品描述 → 推断执行计划
  const executionAI = injeca.provide('modules:execution-ai', {
    build: () => {
      executionAIRef = new ExecutionAI({ config: getLlmConfig() })
      return executionAIRef
    },
  })

  // 主 AI 决策器（P1-T5）：读世界状态摘要 → 决定干什么 → 输出指令词
  const decisionAI = injeca.provide('modules:decision-ai', {
    build: () => {
      decisionAIRef = new DecisionAI({ config: getLlmConfig() })
      return decisionAIRef
    },
  })

  // LLM 配置更新 handler（onboarding 配置完成后从渲染进程调用，热更新 AI 实例）
  ipcMain.handle('eventa:invoke:electron:llm-config:update', async (_event, payload: { baseURL: string, apiKey: string, model: string }) => {
    try {
      writeFileSync(llmConfigPath, JSON.stringify(payload, null, 2), 'utf8')
      decisionAIRef?.updateConfig(payload)
      executionAIRef?.updateConfig(payload)
      console.log('[llm-config] Updated:', { model: payload.model, baseURL: payload.baseURL })
      return { success: true }
    }
    catch (e) {
      console.error('[llm-config] Update failed:', e)
      return { success: false }
    }
  })

  // LLM 配置读取 handler（渲染进程启动时从主进程拉取配置，注入 Pinia stores）
  // 仅在配置文件或环境变量有效时返回，否则返回 null 让渲染进程跳过注入
  ipcMain.handle('eventa:invoke:electron:llm-config:get', async () => {
    try {
      const config = getLlmConfig()
      if (!config.apiKey || !config.model)
        return null
      return { baseURL: config.baseURL, apiKey: config.apiKey, model: config.model }
    }
    catch (e) {
      console.error('[llm-config] Get failed:', e)
      return null
    }
  })

  // 世界引擎（P1-T4）：应用执行计划 → 改数据 → 记日志 → 处理延时产出
  const worldEngine = injeca.provide('modules:world-engine', {
    dependsOn: { worldState },
    build: ({ dependsOn }) => new WorldEngine(dependsOn.worldState),
  })

  // 对话状态服务（P1-T5 + P1-T6）：渲染进程通知主进程对话状态；
  // sending 变 true 且桌宠活动中时，调 worldEngine.interruptActivity() 中断
  const chatState = injeca.provide('modules:chat-state', {
    dependsOn: { mainWindow, worldState, worldEngine },
    build: ({ dependsOn }) => {
      const { context } = createContext(ipcMain, dependsOn.mainWindow)
      return createChatStateService(context, {
        worldState: dependsOn.worldState,
        worldEngine: dependsOn.worldEngine,
      })
    },
  })

  // 对话指令服务（P1-T13）：用户消息 → ExecutionAI → WorldEngine，跳过 DecisionAI
  const chatCommand = injeca.provide('modules:chat-command', {
    dependsOn: { mainWindow, worldState, executionAI, worldEngine },
    build: ({ dependsOn }) => {
      const { context } = createContext(ipcMain, dependsOn.mainWindow)
      return createChatCommandService(context, {
        worldState: dependsOn.worldState,
        executionAI: dependsOn.executionAI,
        worldEngine: dependsOn.worldEngine,
      })
    },
  })

  // 自主行为调度器（P1-T5）：主 AI 决策 → 执行 AI 推断 → 世界引擎执行
  const autonomousScheduler = injeca.provide('modules:autonomous-scheduler', {
    dependsOn: { worldState, worldEngine, executionAI, decisionAI, chatState },
    build: ({ dependsOn }) => new AutonomousScheduler({
      worldState: dependsOn.worldState,
      worldEngine: dependsOn.worldEngine,
      executionAI: dependsOn.executionAI,
      decisionAI: dependsOn.decisionAI,
      chatSendingProvider: () => dependsOn.chatState.isSending(),
    }),
  })

  // 启动自主行为调度器
  injeca.invoke({
    dependsOn: { autonomousScheduler },
    callback: ({ autonomousScheduler }) => {
      autonomousScheduler.start()
    },
  })

  // eager build chat-command（P1-T13）：确保 eventa handler 被注册
  injeca.invoke({
    dependsOn: { chatCommand },
    callback: noop,
  })

  injeca.invoke({
    dependsOn: { mainWindow, tray, serverChannel, airiHttpServer, godotStageManager, pluginHost, mcpStdioManager, onboardingWindow: onboardingWindowManager, widgetsWindow: widgetsManager, spotlightWindow, artistryConfig },
    callback: async (deps) => {
      const { context } = createContext(ipcMain)
      await setupArtistryBridge({
        widgetsManager: deps.widgetsWindow,
        context,
        artistryConfig: deps.artistryConfig,
      })
    },
  })

  injeca.start().catch(err => console.error(err))

  // Lifecycle
  emitAppReady()

  // Extra
  openDebugger()

  // Default open or close DevTools by F12 in development
  // and ignore CommandOrControl + R in production.
  // see https://github.com/alex8088/electron-toolkit/tree/master/packages/utils
  app.on('browser-window-created', (_, window) => optimizer.watchWindowShortcuts(window))
}).catch((err) => {
  log.withError(err).error('Error during app initialization')
})

// Quit when all windows are closed, except on macOS. There, it's common
// for applications and their menu bar to stay active until the user quits
// explicitly with Cmd + Q.
app.on('window-all-closed', () => {
  emitAppWindowAllClosed()

  if (platform !== 'darwin') {
    app.quit()
  }
})

let appExiting = false

// Clean up server and intervals when app quits
async function handleAppExit() {
  if (appExiting)
    return

  appExiting = true

  let exitedNormally = true

  /**
   * Safely execute fn and log any errors that occur, marking the exit as abnormal
   * if an error is caught.
   *
   * @param operation - A verb phrase describing the operation.
   * @param fn - Any function to execute. It can be either sync or async.
   * @returns A promise that resolves when the operation is complete.
   */
  async function logIfError(operation: string, fn: () => unknown): Promise<void> {
    try {
      await fn()
    }
    catch (error) {
      exitedNormally = false
      log.withError(error).error(`[app-exit] Failed to ${operation}:`)
    }
  }

  await Promise.all([
    logIfError('execute onAppBeforeQuit hooks', () => emitAppBeforeQuit()),
    logIfError('stop injeca', () => injeca.stop()),
  ])

  // Prevent the global log hook from trying to write to the file after close() is called,
  // which would cause a recursive failure if close() itself throws.
  skipFileLogging = true
  await logIfError('flush file logs', () => fileLogger.close()) // Ensure all logs are flushed

  if (!exitedNormally) {
    app.exit(1)
  }
  else {
    app.quit()
  }
}

process.on('SIGINT', () => handleAppExit())

app.on('before-quit', (event) => {
  if (appExiting)
    return

  event.preventDefault()
  handleAppExit()
})
