import { expect } from 'chai'
import { readFileSync } from 'fs'
import { createRequire } from 'module'
import { resolve } from 'path'
import { runInNewContext } from 'vm'

const nodeRequire = createRequire(import.meta.url)
const ts = nodeRequire(resolve('node_modules/typescript'))
const source = ts.transpileModule(readFileSync(resolve('src/main.ts'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
}).outputText

describe('renderer database readiness', () => {
  it('waits for main before importing settings consumers, without opening its own database', async () => {
    let releaseMain!: () => void
    let releaseRenderer!: () => void
    const mainReady = new Promise<void>((resolve) => (releaseMain = resolve))
    const rendererReady = new Promise<void>((resolve) => (releaseRenderer = resolve))
    const events: string[] = []
    let mounted!: () => void
    const mounting = new Promise<void>((resolve) => (mounted = resolve))
    const vueMock = {
      createApp() {
        return {
          use() {
            return this
          },
          directive() {
            return this
          },
          mount() {
            events.push('mount')
            mounted()
          },
        }
      },
    }
    const modules: Record<string, unknown> = {
      vue: vueMock,
      path: nodeRequire('path'),
      electron: {
        ipcRenderer: {
          invoke(channel: string) {
            expect(channel).to.equal('db-ready')
            return mainReady
          },
        },
      },
      // Imported only if the renderer still tried to open its own connection.
      './database/useConnection': () => {
        events.push('renderer-db')
        return { ConnectionInit: () => rendererReady }
      },
      './store': { __esModule: true, default: { state: { app: { currentLang: 'en' } }, dispatch: async () => {} } },
      './router': { __esModule: true, default: {} },
      './App.vue': { __esModule: true, default: {} },
      './plugins/logPlugin': { __esModule: true, default: {} },
      './plugins/clipboard': { __esModule: true, default: {} },
      './directives/clickOutside': { __esModule: true, default: {} },
      './utils/element': { __esModule: true, default: {} },
      './utils/logger': { getOrCreateLogDir: () => '/logs' },
      './utils/perfMonitor': { __esModule: true, default: { startLongtaskMonitor() {} } },
      './plugins/logPlugin/logConfig.json': { appenders: { fileOutput: {} } },
      './lang': { __esModule: true, default: {} },
      log4js: { getLogger: undefined },
      'vue-i18n': { createI18n: () => ({}) },
    }
    runInNewContext(source, {
      exports: {},
      console,
      Promise,
      require(id: string) {
        if (['./store', './router', './App.vue', './plugins/logPlugin'].includes(id)) events.push(id)
        return modules[id] || {}
      },
    })
    expect(events).to.deep.equal([])
    releaseMain()
    await mounting
    // The renderer never touches the ORM: settings consumers load straight after
    // main reports the database ready, and the services are reached over IPC.
    expect(events).to.deep.equal(['./store', './router', './App.vue', './plugins/logPlugin', 'mount'])
  })
})
