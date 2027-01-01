import '../mocks/browserStorage'
import { expect } from 'chai'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import { runInNewContext } from 'vm'
import { reactive, markRaw } from 'vue'
import { createRequire } from 'module'
import * as data from '@/utils/data'
import * as reasoning from '@/utils/ai/reasoning'
import * as settings from '@/utils/settings'
import * as lowGraphics from '@/utils/lowGraphics'

const nodeRequire = createRequire(import.meta.url)
const ts = nodeRequire(resolve('node_modules/typescript'))
const compile = (text: string) =>
  ts.transpileModule(text, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019, esModuleInterop: true },
  }).outputText
const storeSource = compile(readFileSync(resolve('src/store/modules/app.ts'), 'utf8'))
const mainSource = ts.createSourceFile(
  'background.ts',
  readFileSync(resolve('src/background.ts'), 'utf8'),
  ts.ScriptTarget.Latest,
  true,
)

function mainStatement(predicate: (node: any) => boolean): string {
  let found: any
  const visit = (node: any) => {
    if (ts.isExpressionStatement(node) && predicate(node.expression)) found = node
    ts.forEachChild(node, visit)
  }
  visit(mainSource)
  expect(found, 'main IPC registration').not.to.equal(undefined)
  return compile(found.getText(mainSource))
}

describe('shared settings across renderer lifetimes', () => {
  it('shares one shutdown across overlapping close events and waits for pending database work', async () => {
    const source = mainSource.getFullText()
    const body = source.slice(source.indexOf('let quitPromise:'), source.indexOf('async function initializeDatabase'))
    let drain!: () => void
    const pending = new Promise<void>((resolve) => {
      drain = resolve
    })
    const steps: string[] = []
    const context: any = {
      connectionsDestroyed: false,
      drainDatabaseBridge: () => pending,
      cleanupMonitor: async () => {
        steps.push('monitor')
      },
      ConnectionDestroy: async () => {
        steps.push('database')
      },
      quitAndRenameLogger: () => steps.push('log'),
      app: { quit: () => steps.push('quit') },
    }
    runInNewContext(compile(body), context)
    const first = context.beforeAppQuit()
    expect(context.beforeAppQuit()).to.equal(first)
    await Promise.resolve()
    expect(steps).to.deep.equal(['monitor'])
    drain()
    await first
    expect(steps).to.deep.equal(['monitor', 'database', 'log', 'quit'])
  })

  it('reads one value snapshot, writes to main, and initializes later readers with current settings', async () => {
    const sharedData = { currentTheme: 'light', currentLang: 'en', syncOsTheme: false, autoResub: false }
    const handlers = new Map<string, (event: any) => void>()
    runInNewContext(
      mainStatement(
        (node) =>
          ts.isCallExpression(node) &&
          node.expression.getText(mainSource) === 'ipcMain.on' &&
          node.arguments[0]?.text === 'get-shared-data',
      ),
      {
        ipcMain: { on: (channel: string, handler: (event: any) => void) => handlers.set(channel, handler) },
        // `lowGraphicsMode` is detected after `ready` and published on `global`
        // alongside `sharedData`; absent means "hardware accelerated" (false).
        global: { sharedData },
      },
    )
    let reads = 0
    let remoteReads = 0
    let writes = 0
    const remote = new Proxy(sharedData, {
      get(target, key) {
        remoteReads++
        return Reflect.get(target, key)
      },
      set(target, key, value) {
        writes++
        return Reflect.set(target, key, value)
      },
    })
    const persisted: unknown[] = []
    const storeWrites: Array<[string, unknown]> = []
    const sentMessages: Array<[string, ...unknown[]]> = []
    const modules: Record<string, unknown> = {
      vue: { reactive, markRaw },
      log4js: { getLogger: () => ({ level: 'info' }) },
      '@/utils/data': data,
      '@/utils/ai/reasoning': reasoning,
      '@/utils/settings': settings,
      '@/utils/lowGraphics': lowGraphics,
      '@/database/useServices': () => ({
        settingService: { update: async (payload: unknown) => persisted.push(payload) },
      }),
      '@electron/remote': { getGlobal: () => remote },
      electron: {
        ipcRenderer: {
          sendSync(channel: string) {
            expect(channel).to.equal('get-shared-data')
            reads++
            const event = { returnValue: undefined as unknown }
            handlers.get(channel)!(event)
            return event.returnValue
          },
          send(channel: string, ...args: unknown[]) {
            sentMessages.push([channel, ...args])
          },
        },
      },
      'electron-store': class {
        get(_key: string, fallback: unknown) {
          return fallback
        }
        set(key: string, value: unknown) {
          storeWrites.push([key, value])
        }
      },
    }
    const loadStore = () => {
      const exports: any = {}
      runInNewContext(storeSource, {
        exports,
        localStorage,
        require: (id: string) => {
          if (!(id in modules)) throw new Error(`Unexpected import ${id}`)
          return modules[id]
        },
      })
      return exports.default
    }
    const first = loadStore()
    expect(reads).to.equal(1)
    expect(remoteReads).to.equal(0)
    expect(first.state.currentTheme).to.equal('light')
    // Without a detected software GPU the renderer initializes in normal (non
    // low-graphics) mode, the preference follows detection, and the shared object
    // itself is not mutated by the handler's merge.
    expect(first.state.lowGraphicsDetected).to.equal(false)
    expect(first.state.lowGraphicsPreference).to.equal('auto')
    expect(sharedData).to.not.have.property('lowGraphicsMode')
    const commit = (name: string, value: unknown) => first.mutations[name](first.state, value)
    await first.actions.TOGGLE_THEME({ commit }, { currentTheme: 'dark' })
    await first.actions.TOGGLE_LANG({ commit }, { currentLang: 'zh' })
    await first.actions.TOGGLE_SYNC_OS_THEME({ commit }, { syncOsTheme: true })
    await first.actions.TOGGLE_AUTO_RESUB({ commit }, { autoResub: true })
    expect(sharedData).to.deep.equal({ currentTheme: 'dark', currentLang: 'zh', syncOsTheme: true, autoResub: true })
    expect(writes).to.equal(4)
    expect(persisted).to.have.length(4)
    const later = loadStore()
    expect(reads).to.equal(2)
    expect(remoteReads).to.equal(0)
    expect(later.state).to.include(sharedData)
  })

  it('exposes low-graphics getters, updates preference safely, and syncs main global state', () => {
    const gettersSource = compile(readFileSync(resolve('src/store/getter.ts'), 'utf8'))
    const gettersExports: any = {}
    runInNewContext(gettersSource, {
      exports: gettersExports,
      require: (id: string) => {
        if (id === '@/utils/lowGraphics') return lowGraphics
        throw new Error(`Unexpected import ${id}`)
      },
    })
    const getters = gettersExports.default
    expect(
      getters.lowGraphicsMode({
        app: { lowGraphicsOverride: true, lowGraphicsPreference: 'off', lowGraphicsDetected: false },
      }),
    ).to.equal(true)
    expect(
      getters.lowGraphicsMode({
        app: { lowGraphicsOverride: false, lowGraphicsPreference: 'on', lowGraphicsDetected: true },
      }),
    ).to.equal(false)
    expect(getters.lowGraphicsPreference).to.be.a('function')
    expect(getters.lowGraphicsDetected).to.be.a('function')
    expect(
      getters.lowGraphicsPreference({ app: { lowGraphicsPreference: 'on', lowGraphicsDetected: false } }),
    ).to.equal('on')
    expect(getters.lowGraphicsDetected({ app: { lowGraphicsPreference: 'auto', lowGraphicsDetected: true } })).to.equal(
      true,
    )
    expect(getters.lowGraphicsMode({ app: { lowGraphicsPreference: 'on', lowGraphicsDetected: false } })).to.equal(true)
    expect(getters.lowGraphicsMode({ app: { lowGraphicsPreference: 'off', lowGraphicsDetected: true } })).to.equal(
      false,
    )

    const storeWrites: Array<[string, unknown]> = []
    const sentMessages: Array<[string, ...unknown[]]> = []
    const modules: Record<string, unknown> = {
      vue: { reactive, markRaw },
      log4js: { getLogger: () => ({ level: 'info' }) },
      '@/utils/data': data,
      '@/utils/ai/reasoning': reasoning,
      '@/utils/settings': settings,
      '@/utils/lowGraphics': lowGraphics,
      '@/database/useServices': () => ({ settingService: { update: async () => {} } }),
      '@electron/remote': { getGlobal: () => ({}) },
      electron: {
        ipcRenderer: {
          sendSync: () => ({ currentTheme: 'light', currentLang: 'en', lowGraphicsDetected: false }),
          send: (channel: string, ...args: unknown[]) => sentMessages.push([channel, ...args]),
        },
      },
      'electron-store': class {
        store = { settings: { lowGraphicsPreference: 'auto', maxPayloadDisplaySize: 65536 } }
        get() {
          throw new Error('should read from initial store snapshot instead of calling get()')
        }
        set(key: string, value: unknown) {
          storeWrites.push([key, value])
        }
      },
    }
    const exports: any = {}
    runInNewContext(storeSource, {
      exports,
      localStorage,
      require: (id: string) => {
        if (!(id in modules)) throw new Error(`Unexpected import ${id}`)
        return modules[id]
      },
    })
    const appStore = exports.default
    expect(appStore.state.maxPayloadDisplaySize).to.equal(65536)
    expect(appStore.state.lowGraphicsPreference).to.equal('auto')
    const commit = (name: string, value: unknown) => appStore.mutations[name](appStore.state, value)
    appStore.actions.SET_LOW_GRAPHICS_PREFERENCE({ commit, state: appStore.state }, { preference: 'on' })
    expect(appStore.state.lowGraphicsPreference).to.equal('on')
    expect(storeWrites).to.deep.equal([['settings.lowGraphicsPreference', 'on']])
    expect(sentMessages).to.deep.equal([['setting', 'lowGraphics', 'on', true]])

    appStore.state.lowGraphicsDetected = true
    appStore.actions.SET_LOW_GRAPHICS_PREFERENCE({ commit, state: appStore.state }, { preference: 'off' })
    expect(appStore.state.lowGraphicsPreference).to.equal('off')
    expect(sentMessages[1]).to.deep.equal(['setting', 'lowGraphics', 'off', false])

    // Main process 'setting' handler updates global.lowGraphicsMode while keeping global.lowGraphicsDetected.
    const settingHandlers = new Map<string, (event: any, ...args: any[]) => void>()
    const mainGlobal: Record<string, unknown> = { lowGraphicsMode: true, lowGraphicsDetected: true }
    let currentLowGraphicsPreference: lowGraphics.LowGraphicsPreference = 'auto'
    const resolveEffectiveLowGraphics = (detected: boolean): boolean => {
      if (currentLowGraphicsPreference === 'on') return true
      if (currentLowGraphicsPreference === 'off') return false
      return detected
    }
    const setLowGraphicsMode = (enabled: boolean, detected = enabled): void => {
      Object.assign(mainGlobal, { lowGraphicsMode: enabled, lowGraphicsDetected: detected })
    }
    const settingFn = mainSource.statements.find(
      (stmt: any) => ts.isFunctionDeclaration(stmt) && stmt.name?.text === 'handleIpcMessages',
    )
    expect(settingFn, 'handleIpcMessages').not.to.equal(undefined)
    let onSettingStmt: any
    const findSetting = (node: any) => {
      if (
        ts.isExpressionStatement(node) &&
        ts.isCallExpression(node.expression) &&
        node.expression.expression.getText(mainSource) === 'ipcMain.on' &&
        node.expression.arguments[0]?.text === 'setting'
      ) {
        onSettingStmt = node
      }
      ts.forEachChild(node, findSetting)
    }
    findSetting(settingFn)
    expect(onSettingStmt, 'ipcMain.on setting').not.to.equal(undefined)
    runInNewContext(compile(onSettingStmt.getText(mainSource)), {
      ipcMain: { on: (ch: string, fn: (event: any, ...args: any[]) => void) => settingHandlers.set(ch, fn) },
      BrowserWindow: { getAllWindows: () => [] },
      Menu: { buildFromTemplate: () => ({}), setApplicationMenu: () => {} },
      getMenuTemplate: () => [],
      win: null,
      menu: null,
      global: mainGlobal,
      normalizeLowGraphicsPreference: lowGraphics.normalizeLowGraphicsPreference,
      setLowGraphicsMode,
      resolveEffectiveLowGraphics,
      applyDetectedLowGraphics: () => {},
      get currentLowGraphicsPreference() {
        return currentLowGraphicsPreference
      },
      set currentLowGraphicsPreference(val: lowGraphics.LowGraphicsPreference) {
        currentLowGraphicsPreference = val
      },
    })
    const handler = settingHandlers.get('setting')!
    handler({}, 'lowGraphics', 'off', false)
    expect(mainGlobal.lowGraphicsMode).to.equal(false)
    expect(mainGlobal.lowGraphicsDetected).to.equal(true)
    handler({}, 'lowGraphics', 'auto', true)
    expect(mainGlobal.lowGraphicsMode).to.equal(true)
    expect(mainGlobal.lowGraphicsDetected).to.equal(true)
  })

  it('defaults langPreference to system and resolves SET_LANG_PREFERENCE against systemLang', async () => {
    const storeWrites: Array<[string, unknown]> = []
    const persisted: unknown[] = []
    const remoteData: Record<string, unknown> = {}
    const modules: Record<string, unknown> = {
      vue: { reactive, markRaw },
      log4js: { getLogger: () => ({ level: 'info' }) },
      '@/utils/data': data,
      '@/utils/ai/reasoning': reasoning,
      '@/utils/settings': settings,
      '@/utils/lowGraphics': lowGraphics,
      '@/database/useServices': () => ({
        settingService: { update: async (payload: unknown) => persisted.push(payload) },
      }),
      '@electron/remote': { getGlobal: () => remoteData },
      electron: {
        ipcRenderer: {
          sendSync: () => ({ currentTheme: 'light', currentLang: 'zh', systemLang: 'zh' }),
          send: () => {},
        },
      },
      'electron-store': class {
        store = { settings: {} }
        get() {
          return undefined
        }
        set(key: string, value: unknown) {
          storeWrites.push([key, value])
        }
      },
    }
    const exports: any = {}
    runInNewContext(storeSource, {
      exports,
      localStorage,
      require: (id: string) => {
        if (!(id in modules)) throw new Error(`Unexpected import ${id}`)
        return modules[id]
      },
    })
    const appStore = exports.default
    expect(appStore.state.langPreference).to.equal('system')
    expect(appStore.state.systemLang).to.equal('zh')

    const commit = (name: string, value: unknown) => appStore.mutations[name](appStore.state, value)
    const dispatch = (name: string, payload: unknown) =>
      appStore.actions[name]({ commit, dispatch, state: appStore.state }, payload)

    expect(await dispatch('SET_LANG_PREFERENCE', { langPreference: 'ja' })).to.equal('ja')
    expect(appStore.state.langPreference).to.equal('ja')
    expect(appStore.state.currentLang).to.equal('ja')
    expect(remoteData.langPreference).to.equal('ja')
    expect(remoteData.currentLang).to.equal('ja')
    expect(storeWrites[0]).to.deep.equal([settings.LANG_PREFERENCE_SETTING_KEY, 'ja'])
    expect(persisted[0]).to.deep.equal({ currentLang: 'ja' })

    expect(await dispatch('SET_LANG_PREFERENCE', { langPreference: 'system' })).to.equal('zh')
    expect(appStore.state.langPreference).to.equal('system')
    expect(appStore.state.currentLang).to.equal('zh')
    expect(remoteData.langPreference).to.equal('system')
    expect(remoteData.currentLang).to.equal('zh')
    expect(storeWrites[1]).to.deep.equal([settings.LANG_PREFERENCE_SETTING_KEY, 'system'])
    expect(persisted[1]).to.deep.equal({ currentLang: 'zh' })
  })
})
