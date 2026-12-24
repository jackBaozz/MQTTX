import 'reflect-metadata'
import Vue from 'vue'
import VueI18n from 'vue-i18n'
import VueClipboard from 'vue-clipboard2'
import VueRx from 'vue-rx'

import ElementLocale from 'element-ui/lib/locale'

import { appGetBootstrap, dbReady } from './platform/ipc'
import { PlatformLogPlugin, platformLogger } from './platform/logger'
import { initPlatformStore } from './platform/store'
import { isTauri } from './platform/tauri'
import { initWindowDrag } from './platform/windowDrag'
import { setBootstrapSnapshot } from './utils/bootstrap'
import Lang from './lang'
import element from './utils/element'

// Load bootstrap state and initialize the platform store before requiring `./store`,
// which reads the initial settings snapshot at module import time.
const bootstrapApp = async (): Promise<void> => {
  if (isTauri()) {
    const snapshot = await appGetBootstrap()
    const sharedData = snapshot?.sharedData && typeof snapshot.sharedData === 'object' ? { ...snapshot.sharedData } : {}
    setBootstrapSnapshot({ ...snapshot, sharedData })
    initWindowDrag()
    await initPlatformStore(snapshot.store)
    try {
      await dbReady()
    } catch (error) {
      if (!sharedData.connectDatabaseFailMessage) {
        sharedData.connectDatabaseFailMessage = error instanceof Error ? error.message : String(error)
        setBootstrapSnapshot({ ...snapshot, sharedData })
      }
    }
  } else {
    await initPlatformStore()
  }

  // Store and route imports read settings, so load them only after bootstrap is ready.
  const store = require('./store').default
  const router = require('./router').default
  const App = require('./App.vue').default

  // Clipboard
  VueClipboard.config.appendToBody = false
  VueClipboard.config.autoSetContainer = true

  Vue.use(element)
  Vue.use(VueI18n)
  Vue.use(VueClipboard)
  Vue.use(PlatformLogPlugin, { level: store.state.app.logLevel || 'info' })
  Vue.use(VueRx)

  const locale: Language = store.state.app.currentLang
  const vueI18n: VueI18n = new VueI18n({
    locale,
    messages: Lang,
  })
  const { i18n }: any = ElementLocale
  i18n((key: any, value: any) => vueI18n.t(key, value))

  Vue.config.productionTip = false

  // Longtask diagnostics: stalls over 250ms surface in the warn log so
  // performance regressions are traceable from real sessions.
  try {
    const perfMonitor = require('./utils/perfMonitor').default
    perfMonitor.startLongtaskMonitor({ warn: (message: string) => platformLogger.warn(message) })
  } catch {
    // Diagnostics only; never block app startup.
  }

  new Vue({
    router,
    store,
    i18n: vueI18n,
    render: (h) => h(App),
  }).$mount('#app')
}

void bootstrapApp()
