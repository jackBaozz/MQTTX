import { createApp } from 'vue'
import { createI18n } from 'vue-i18n'
import path from 'path'
import log4js from 'log4js'

import { ipcRenderer } from 'electron'
import Lang from './lang'
import element from './utils/element'
import ClipboardPlugin from './plugins/clipboard'
import clickOutside from './directives/clickOutside'
import { getOrCreateLogDir } from './utils/logger'
import logConfig from './plugins/logPlugin/logConfig.json'

// `db-ready` resolves once main has opened the database and run its migrations.
// Main keeps the only TypeORM connection; the renderer reaches the services
// through IPC (see database/rendererServices.ts), so it opens none of its own.
// Preload App.vue in parallel with main DB initialization; store/router/logPlugin
// read initial settings and must wait until `db-ready` resolves.
const appModulePromise = import('./App.vue')
ipcRenderer.invoke('db-ready').then(async () => {
  const [{ default: store }, { default: router }, { default: App }, { default: VueLog4js }] = await Promise.all([
    import('./store'),
    import('./router'),
    appModulePromise,
    import('./plugins/logPlugin'),
  ])

  const LOG_DIR = getOrCreateLogDir()
  const LOG_PATH = path.join(LOG_DIR, 'log')
  logConfig.appenders.fileOutput.filename = LOG_PATH
  const config: log4js.Configuration = logConfig

  const locale: Language = store.state.app.currentLang
  const i18n = createI18n({
    legacy: true,
    allowComposition: true,
    locale,
    fallbackLocale: 'en',
    messages: Lang,
  })

  const app = createApp(App)
  app.use(router)
  app.use(store)
  app.use(i18n)
  app.use(element)
  app.use(ClipboardPlugin)
  app.use(VueLog4js, config)
  app.directive('click-outside', clickOutside)

  // Longtask diagnostics: stalls over 250ms surface in the warn log so
  // performance regressions are traceable from real sessions.
  try {
    const perfMonitor = (await import('./utils/perfMonitor')).default
    const getLogger = log4js.getLogger as (() => { warn: (message: string) => void }) | undefined
    if (typeof getLogger === 'function') {
      perfMonitor.startLongtaskMonitor({ warn: (message: string) => getLogger().warn(message) })
    }
  } catch {
    // Diagnostics only; never block app startup.
  }

  app.mount('#app')
})
