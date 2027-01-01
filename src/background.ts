import 'reflect-metadata' // Required by TypoORM.
;('use strict')
import { app, protocol, BrowserWindow, ipcMain, shell, Menu } from 'electron'
import { createProtocol } from './main/protocol'
import { quitAndRenameLogger } from './utils/logger'
import { defaultWindowSize, restoreWindowState, saveWindowState } from './utils/windowStateManager'
import rebuildDatabase from './database/rebuildDatabase'
import { createUpdateWindow, autoDownload } from './main/updateDownloader'
import { migrateDataIfNeeded } from './main/appDataPath'
import { getCurrentLang } from './main/updateChecker'
import getMenuTemplate from './main/getMenuTemplate'
import newWindow from './main/newWindow'
import { isAllowedExternalUrl } from './main/externalUrl'
import { onSystemThemeChanged } from './main/systemTheme'
import useConnection, { initOptionModel } from '@/database/useConnection'
import useServices from '@/database/useServices'
import { dialog } from 'electron'
import ORMConfig from './database/database.config'
import version from '@/version'
import { initialize } from '@electron/remote/main'
import {
  detectSystemLanguage,
  getEnableHardwareAccelerationSetting,
  getLanguagePreferenceSetting,
  getLowGraphicsPreferenceSetting,
  normalizeLanguagePreference,
  resolveEffectiveLanguage,
} from '@/utils/settings'
import { registerDatabaseBridge, drainDatabaseBridge, startHistoryRetention } from './main/databaseBridge'
import { lowGraphicsOverride, normalizeLowGraphicsPreference } from '@/utils/lowGraphics'
import { decryptAPIKey, encryptAPIKey, migrateAPIKey } from '@/utils/apiKey'
import { initializeCloud } from './main/cloud'
import { cleanupMonitor, registerMonitorIpc } from './main/monitor/registerMonitorIpc'
import './main/pathReady'

console.log('[ENV] Node.js version:', process.versions.node)
console.log('[ENV] Electron version:', process.versions.electron)
console.log('[ENV] Chrome version:', process.versions.chrome)
console.log('[ENV] Architecture:', process.arch)
if (process.platform === 'darwin' && app.runningUnderARM64Translation) {
  console.warn(
    '[ENV] Running x64 build under Rosetta 2 on Apple Silicon; install the arm64 package for native performance.',
  )
}

declare const __static: string

const Store = require('electron-store')
const electronStore = new Store()
let theme: Theme = 'light'
let autoCheckUpdate = true
const isDevelopment: boolean = process.env.NODE_ENV !== 'production'
const isMac: boolean = process.platform === 'darwin'

const getHardwareAccelerationSetting = (): boolean => {
  return getEnableHardwareAccelerationSetting(electronStore)
}

const getSystemLocale = (): string => {
  const preferred = typeof app.getPreferredSystemLanguages === 'function' ? app.getPreferredSystemLanguages() : []
  if (preferred.length > 0 && preferred[0]) return preferred[0]
  if (typeof app.getLocale === 'function') {
    const locale = app.getLocale()
    if (locale) return locale
  }
  return Intl.DateTimeFormat().resolvedOptions().locale || 'en'
}

const enableHardwareAccelerationBySetting = getHardwareAccelerationSetting()
const lowGraphicsPreference = getLowGraphicsPreferenceSetting(electronStore)
// Server/operator escape hatch: drop GPU compositing even when the setting is on.
const disableGPUByEnv = process.env.MQTTX_DISABLE_GPU === '1'
/**
 * Low-graphics mode (see utils/lowGraphics.ts).
 *
 * Main only knows what is certain: the hardware-acceleration setting and the
 * command-line / environment overrides. Whether a window ends up on a software
 * GPU is detected inside the renderer (from the WebGL renderer string, see
 * detectSoftwareRenderer) and reported back through `setting: lowGraphicsDetected`,
 * because `app.getGPUFeatureStatus()` in main describes the in-process GPU and
 * not what the windows render with.
 *
 * The effective value lives on `global` (like `sharedData`) so the IPC handler
 * only depends on globals and every window sees the same value. All writes go
 * through `setLowGraphicsMode` so the two can never drift apart.
 */
const setLowGraphicsMode = (enabled: boolean, detected = enabled): void => {
  // Attached at runtime, like global.sharedData. `lowGraphicsMode` is what the app
  // renders with; `lowGraphicsDetected` is the renderer-reported GPU result, so a
  // window can recompute when its preference returns to 'auto'.
  // @ts-ignore - see above
  Object.assign(global, {
    lowGraphicsMode: enabled,
    lowGraphicsDetected: detected,
    lowGraphicsOverride: cliOrEnvOverride,
  })
}
const cliOrEnvOverride: boolean | undefined = disableGPUByEnv ? true : lowGraphicsOverride()
let currentLowGraphicsPreference = lowGraphicsPreference
const resolveEffectiveLowGraphics = (detected: boolean): boolean => {
  if (cliOrEnvOverride !== undefined) return cliOrEnvOverride
  if (currentLowGraphicsPreference === 'on') return true
  if (currentLowGraphicsPreference === 'off') return false
  return detected
}
// Before any window reports in: a forced preference or the hardware-acceleration
// setting decides; otherwise assume a GPU until the renderer says otherwise.
const initialDetected = !enableHardwareAccelerationBySetting
setLowGraphicsMode(resolveEffectiveLowGraphics(initialDetected), initialDetected)

/** Applies a renderer's GPU detection result: the effective value follows it unless forced. */
const applyDetectedLowGraphics = (detected: boolean): void => {
  const effectiveDetected = !enableHardwareAccelerationBySetting || detected
  // @ts-ignore - attached at runtime, see setLowGraphicsMode
  global.lowGraphicsDetected = effectiveDetected
  // @ts-ignore - attached at runtime
  const current = global.lowGraphicsMode as boolean
  const next = resolveEffectiveLowGraphics(effectiveDetected)
  if (next === current) return
  setLowGraphicsMode(next, effectiveDetected)
  console.log(`[GPU] Low-graphics mode: ${next} (software GPU detected: ${effectiveDetected})`)
}

// Hardware acceleration must be configured before the app is ready, so this
// setting is read from electron-store instead of the database settings table.
// Call app.disableHardwareAcceleration() when enableHardwareAcceleration is false
if (!enableHardwareAccelerationBySetting) {
  app.disableHardwareAcceleration()
  console.log('[GPU] Hardware acceleration disabled')
} else {
  console.log('[GPU] Hardware acceleration enabled')
}
// Server/operator escape hatch: drop GPU compositing even when the setting is
// on (e.g. a VM whose GPU is reported as hardware but is really emulated).
// Part of the same precedence chain as the other switches, so detection cannot
// turn it back off.
if (disableGPUByEnv) {
  app.commandLine.appendSwitch('disable-gpu-compositing')
}
// Linux containers often mount /dev/shm as a tiny tmpfs; Chromium crashes there
// unless it falls back to /tmp. Opt-in: it slows rendering slightly.
if (process.env.MQTTX_DISABLE_DEV_SHM_USAGE === '1') {
  app.commandLine.appendSwitch('disable-dev-shm-usage')
}

// Keep a global reference of the window object, if you don't, the window will
// be closed automatically when the JavaScript object is garbage collected.
let win: BrowserWindow | null

let menu: Menu | null
let dbReady: Promise<void>
ipcMain.handle('db-ready', () => dbReady)
ipcMain.on('get-shared-data', (event) => {
  // @ts-ignore - global.sharedData is attached during database initialization.
  const shared = global.sharedData
  // @ts-ignore - attached at runtime by setLowGraphicsMode
  const { lowGraphicsMode, lowGraphicsDetected, lowGraphicsOverride: override } = global
  // Reading both from `global` keeps this handler dependent on globals only, and
  // every window (main and newWindow) sees the values detected after `ready`.
  event.returnValue = {
    ...shared,
    lowGraphicsMode: lowGraphicsMode === true,
    lowGraphicsOverride: override,
    lowGraphicsDetected: lowGraphicsDetected === true,
  }
})

// Scheme must be registered before the app is ready
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { secure: true, standard: true } }])

const { ConnectionInit, ConnectionDestroy } = useConnection()

// Flag to track if connections have been destroyed
let connectionsDestroyed = false

function handleIpcMessages() {
  // Renderers call the database services through this; main keeps the only connection.
  registerDatabaseBridge()
  registerMonitorIpc()
  ipcMain.on('setting', (event: Electron.IpcMainEvent, ...args: any[]) => {
    // Broadcast to every window: theme, language and low-graphics are app-wide
    // settings, so all open windows (main + newWindow) must follow together.
    // Sending to the sender alone is included, so the previous behaviour is kept.
    const [settingType, value, effective] = args
    // 'lowGraphics' carries the preference (for the renderers) and the effective
    // value (for main, which only needs to know whether the mode is on).
    if (settingType === 'lowGraphicsDetected') {
      applyDetectedLowGraphics(value === true)
    } else if (settingType === 'lowGraphics') {
      currentLowGraphicsPreference = normalizeLowGraphicsPreference(value)
      // @ts-ignore - attached at runtime by setLowGraphicsMode
      const detected = global.lowGraphicsDetected === true
      setLowGraphicsMode(resolveEffectiveLowGraphics(detected), detected)
    }
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) window.webContents.send('setting', ...args)
    }
    if (settingType === 'lang') {
      // @ts-ignore - global.sharedData is attached during database initialization.
      if (global.sharedData && typeof global.sharedData === 'object') {
        // @ts-ignore - global.sharedData is attached during database initialization.
        global.sharedData.currentLang = value
        if (args[2] !== undefined) {
          // @ts-ignore - global.sharedData is attached during database initialization.
          global.sharedData.langPreference = normalizeLanguagePreference(args[2])
        }
      }
      if (win) {
        menu = Menu.buildFromTemplate(getMenuTemplate(win, value))
        Menu.setApplicationMenu(menu)
      }
    }
  })
  ipcMain.on('clickUpdate', (event: Electron.IpcMainEvent) => {
    event.sender.send('clickUpdate')
  })
  ipcMain.on('streamExportData', async (event: Electron.IpcMainEvent, ...args: any[]) => {
    const [filename, format, connectionId] = args
    if (win) {
      const { streamExportData } = await import('./main/streamExportData')
      await streamExportData(win, {
        filename,
        format,
        connectionId,
        onProgress: (progress: number) => {
          event.sender.send('exportProgress', progress)
        },
      })
    }
  })

  ipcMain.handle(
    'exportConnectionPackage',
    async (
      event,
      options: { filename: string; payload: string },
    ): Promise<{ status: 'saved' | 'cancelled' | 'error'; filePath?: string; error?: string }> => {
      const targetWindow = BrowserWindow.fromWebContents(event.sender) ?? win
      if (!targetWindow || targetWindow.isDestroyed()) {
        return { status: 'error', error: 'No active window' }
      }
      try {
        const result = await dialog.showSaveDialog(targetWindow, {
          title: 'Save file',
          defaultPath: options.filename,
          filters: [
            { name: 'MQTTX Connection Package', extensions: ['json'] },
            { name: 'All Files', extensions: ['*'] },
          ],
        })
        if (result.canceled || !result.filePath) {
          return { status: 'cancelled' }
        }
        await require('fs').promises.writeFile(result.filePath, options.payload, 'utf8')
        return { status: 'saved', filePath: result.filePath }
      } catch (err) {
        return { status: 'error', error: err instanceof Error ? err.message : String(err) }
      }
    },
  )
  ipcMain.on('exportTextData', (event: Electron.IpcMainEvent, ...args: any[]) => {
    const [filename, content, type] = args
    if (win) {
      // Simple text file saver for single message exports
      dialog
        .showSaveDialog(win, {
          title: 'Save file',
          defaultPath: `${filename}.${type}`,
        })
        .then((result) => {
          if (result.filePath) {
            require('fs').writeFile(result.filePath, content, 'utf8', (err: any) => {
              if (err) {
                dialog.showMessageBox({
                  type: 'error',
                  title: 'System',
                  message: `An error occurred creating the file ${err.message}`,
                })
              } else {
                event.sender.send('saved')
              }
            })
          }
        })
    }
  })
  ipcMain.on('newWindow', (event: Electron.IpcMainEvent, ...args: any[]) => {
    if (win) {
      const id = args[0]
      newWindow(id, { isMac, theme, static: __static, path: '/new_window' })
    }
  })
  ipcMain.on('getWindowSize', (event: Electron.IpcMainEvent, ...args: any[]) => {
    if (win) {
      event.sender.send('getWindowSize', win.getBounds())
    }
  })
  ipcMain.on('startDownloadProgress', (event, updateDetail) => {
    getCurrentLang().then((lang) => {
      autoDownload(event, updateDetail, lang)
    })
  })
  ipcMain.on('showMsg', (event) => {
    dialog.showMessageBox({
      type: 'info',
      title: '',
      buttons: ['OK'],
      message: 'There are currently no updates available.',
    })
  })
  ipcMain.on('rebuildDatabase', async (event) => {
    try {
      // Close every connection before wiping: an open handle (or a live WAL)
      // would corrupt the freshly rebuilt database on relaunch.
      connectionsDestroyed = true
      await ConnectionDestroy()
      rebuildDatabase(ORMConfig.database as string)
      app.relaunch()
      app.exit()
    } catch (error) {
      const err = error as unknown as Error
      dialog.showMessageBox({
        type: 'error',
        title: 'Rebuild Database Error',
        message: 'An error occurred while rebuilding the database.',
        detail: err.message,
      })
    }
  })
  ipcMain.handle('window:setAlwaysOnTop', (event, enabled: unknown) => {
    const targetWin = BrowserWindow.fromWebContents(event.sender)
    if (!targetWin || targetWin.isDestroyed()) return false
    const next = Boolean(enabled)
    if (next) {
      // 'floating' level keeps the pinned window above other apps on macOS & Windows without stealing focus.
      targetWin.setAlwaysOnTop(true, 'floating')
    } else {
      targetWin.setAlwaysOnTop(false)
    }
    targetWin.webContents.send('window:alwaysOnTopChanged', next)
    return next
  })
  ipcMain.handle('window:getAlwaysOnTop', (event) => {
    const targetWin = BrowserWindow.fromWebContents(event.sender)
    if (!targetWin || targetWin.isDestroyed()) return false
    return targetWin.isAlwaysOnTop()
  })
  ipcMain.handle('apiKey:encrypt', (_, plain: string) => encryptAPIKey(plain))
  ipcMain.handle('apiKey:decrypt', (_, stored: string) => decryptAPIKey(stored))
}

// handle event when APP quit
let quitPromise: Promise<void> | undefined
let readyToQuit = false
function beforeAppQuit() {
  quitPromise ??= Promise.resolve().then(cleanupAndQuit)
  return quitPromise
}

async function cleanupAndQuit() {
  // Reject new IPC writes and let queued transactions settle before SQLite closes.
  await Promise.allSettled([drainDatabaseBridge(), cleanupMonitor()])

  // close all SQLite connection - only if not already destroyed.
  // Await the close so WAL sidecar files are checkpointed before the app exits.
  if (!connectionsDestroyed) {
    connectionsDestroyed = true
    await ConnectionDestroy()
  }

  try {
    quitAndRenameLogger()
  } catch (error) {
    console.error('Failed to close application log', error)
  }
  readyToQuit = true
  app.quit()
}

async function initializeDatabase() {
  // Check and migrate data if needed (fixes Windows %APPDATA% redirect issue)
  try {
    const migrationResult = await migrateDataIfNeeded('MQTTX.db')
    if (migrationResult.migrated) {
      console.log('[Migration] Data migration completed successfully')
    } else if (!migrationResult.success) {
      console.warn('[Migration] Data migration failed but will continue:', migrationResult.error)
    }
  } catch (migrationError) {
    console.warn('[Migration] Data migration error, continuing with startup:', migrationError)
  }

  // Init tables and connect to local database.
  try {
    await ConnectionInit({ doMigrations: true } as initOptionModel)
    const { settingService } = useServices()
    await settingService.set()
    const setting = await settingService.get()
    let storedAPIKey = setting?.openAIAPIKey
    try {
      const migrated = storedAPIKey ? migrateAPIKey(storedAPIKey) : null
      if (migrated) {
        await settingService.update({ openAIAPIKey: migrated })
        storedAPIKey = migrated
      }
    } catch (migrationError) {
      // A keychain failure must not block startup; the legacy value stays readable
      console.warn('[Settings] Failed to migrate the AI API key to safeStorage:', migrationError)
    }
    startHistoryRetention()
    const langPreference = getLanguagePreferenceSetting(electronStore)
    const systemLocale = getSystemLocale()
    const systemLang = detectSystemLanguage(systemLocale)
    const effectiveLang = resolveEffectiveLanguage(langPreference, systemLocale)
    if (setting) {
      if (setting.currentLang !== effectiveLang) {
        await settingService.update({ currentLang: effectiveLang })
        setting.currentLang = effectiveLang
      }
      theme = setting.currentTheme
      autoCheckUpdate = setting.autoCheck
      //@ts-ignore - global.sharedData is attached at runtime during app init
      global.sharedData = {
        currentTheme: setting.currentTheme,
        currentLang: effectiveLang,
        langPreference,
        systemLang,
        autoCheck: setting.autoCheck,
        autoResub: setting.autoResub,
        maxReconnectTimes: setting.maxReconnectTimes,
        syncOsTheme: setting.syncOsTheme,
        multiTopics: setting.multiTopics,
        jsonHighlight: setting.jsonHighlight,
        enableAgent: setting.enableAgent,
        openAIAPIHost: setting.openAIAPIHost,
        openAIAPIKey: storedAPIKey,
        model: setting.model,
        logLevel: setting.logLevel,
        ignoreQoS0Message: setting.ignoreQoS0Message,
        topicWhitespaceDetection: electronStore.get('settings.topicWhitespaceDetection', false),
        decompressGzip: electronStore.get('settings.decompressGzip', false),
        enableHardwareAcceleration: enableHardwareAccelerationBySetting,
      }
    }
  } catch (error) {
    const err = error as unknown as Error
    console.error('ConnectionInit error:', err.toString())
    const langPreference = getLanguagePreferenceSetting(electronStore)
    const systemLocale = getSystemLocale()
    const systemLang = detectSystemLanguage(systemLocale)
    const effectiveLang = resolveEffectiveLanguage(langPreference, systemLocale)
    //@ts-ignore - global.sharedData is attached at runtime during app init
    global.sharedData = {
      connectDatabaseFailMessage: err.message,
      currentTheme: 'light',
      currentLang: effectiveLang,
      langPreference,
      systemLang,
      syncOsTheme: false,
      topicWhitespaceDetection: electronStore.get('settings.topicWhitespaceDetection', false),
      decompressGzip: electronStore.get('settings.decompressGzip', false),
      enableHardwareAcceleration: enableHardwareAccelerationBySetting,
    }
  }
}

async function createWindow() {
  const getBackgroundColor = () => (theme === 'dark' ? '#232323' : theme === 'night' ? '#212328' : '#ffffff')
  // Load the renderer while migrations and settings initialize; reveal it with the saved theme.
  win = new BrowserWindow({
    ...defaultWindowSize,
    show: false,
    webPreferences: {
      devTools: true,
      webSecurity: false,
      nodeIntegration: true,
      contextIsolation: false,
      backgroundThrottling: false,
    },
    titleBarStyle: isMac ? 'hidden' : 'default',
    backgroundColor: getBackgroundColor(),
    icon: `${__static}/icons/${process.platform === 'win32' ? 'app.ico' : '512x512.png'}`,
  })

  initialize()
  if (win) {
    require('@electron/remote/main').enable(win.webContents)
  }

  if (process.env.WEBPACK_DEV_SERVER_URL) {
    // Load the url of the dev server if in development mode
    win.loadURL(process.env.WEBPACK_DEV_SERVER_URL as string)
    if (!process.env.IS_TEST) {
      win.webContents.openDevTools()
    }
  } else {
    createProtocol('app')
    // Load the index.html when not in development
    win.loadURL('app://./index.html')
  }

  win.on('close', (e) => {
    if (readyToQuit) return
    // When the window is in full-screen mode, exit full-screen before closing.
    // This ensures that we save the normal (non-full-screen) window bounds.
    // Otherwise, the saved state would be the full-screen bounds,
    // causing the window to restore to full-screen dimensions (covering the entire screen)
    // after leaving full-screen mode in a subsequent launch.
    const mainWindow = win!
    if (mainWindow.isFullScreen()) {
      e.preventDefault()
      mainWindow.once('leave-full-screen', () => {
        saveWindowState(mainWindow)
        mainWindow.close()
      })
      mainWindow.setFullScreen(false)
    } else {
      saveWindowState(mainWindow)
      e.preventDefault()
      console.log('App closed')
      beforeAppQuit()
    }
  })
  await dbReady
  if (!win || win.isDestroyed()) return
  win.setBackgroundColor(getBackgroundColor())
  // Restore window state
  restoreWindowState(win)

  // Theme change
  onSystemThemeChanged(async (theme) => {
    // @ts-ignore - global.sharedData is attached during database initialization.
    if (global.sharedData.syncOsTheme) {
      win?.webContents.send('setting', 'theme', theme)
    }
  })
  // Menu Manger
  // @ts-ignore - global.sharedData is attached at runtime during app init
  const templateMenu = getMenuTemplate(win, global.sharedData.currentLang)
  menu = Menu.buildFromTemplate(templateMenu)
  Menu.setApplicationMenu(menu)

  win.show()
  if (electronStore.get('isVersion') !== version) {
    createUpdateWindow()
    electronStore.set('isVersion', version)
  }
}

// This method will be called when Electron has finished
// initialization and is ready to create browser windows.
// Some APIs can only be used after this event occurs.
app.on('ready', async () => {
  dbReady = initializeDatabase()
  handleIpcMessages()
  initializeCloud()
  // Install Vue Devtools on development mode
  if (isDevelopment && !process.env.IS_TEST) {
    try {
      const installExtension = require('electron-devtools-installer').default
      await installExtension('iaajmlceplecbljialhhkmedjlpdblhp')
      console.log('Vue Devtools installed successfully')
    } catch (e) {
      console.error('Vue Devtools failed to install:', e)
    }
  }
  createWindow()
})

// Quit when all windows are closed.
app.on('window-all-closed', () => {
  // On macOS it is common for applications and their menu bar
  // to stay active until the user quits explicitly with Cmd + Q
  if (!isMac) {
    beforeAppQuit()
  }
})

app.on('activate', () => {
  // On macOS it's common to re-create a window in the app when the
  // dock icon is clicked and there are no other windows open.
  if (win === null) {
    createWindow()
  }
})

// Disabled create new window
app.on('web-contents-created', (event, contents) => {
  contents.setWindowOpenHandler(({ url }) => {
    if (isAllowedExternalUrl(url)) {
      shell.openExternal(url)
    } else {
      console.log(`Blocked opening of unsafe URL: ${url}`)
    }

    return { action: 'deny' }
  })

  // Only same-document (hash) navigation stays in the app window
  contents.on('will-navigate', (event, url) => {
    if (url.split('#')[0] === contents.getURL().split('#')[0]) {
      return
    }

    event.preventDefault()
    if (isAllowedExternalUrl(url)) {
      shell.openExternal(url)
    } else {
      console.log(`Blocked navigation to unsafe URL: ${url}`)
    }
  })
})

// Exit cleanly on request from parent process in development mode.
if (isDevelopment) {
  if (process.platform === 'win32') {
    process.on('message', (data) => {
      if (data === 'graceful-exit') {
        beforeAppQuit()
      }
    })
  } else {
    process.on('SIGTERM', () => {
      beforeAppQuit()
    })
  }
}
