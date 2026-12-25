import log4js from 'log4js'
import type { App } from 'vue'
import store from '@/store'

// Plugin object
const VueLog4js = {
  // Required method initially called when instantiated
  install(app: App, options?: log4js.Configuration) {
    // Configure Log4js
    const config = options || {
      appenders: { out: { type: 'stdout' } },
      categories: { default: { appenders: ['out'], level: 'info' } },
    }

    config.categories.default.level = store.getters.logLevel

    // Production builds write to the log file; echoing every line to stdout as
    // well doubles the serialization and I/O cost of hot paths (per-message logs).
    const isDevelopment = process.env.NODE_ENV !== 'production'
    if (!isDevelopment) {
      const appenders = config.categories.default.appenders.filter((name) => name !== 'consoleOutput')
      config.categories.default.appenders = appenders
    }

    log4js.configure(config)

    const $log = log4js.getLogger()

    // Attach logger to app global properties
    app.config.globalProperties.$log = $log
    app.config.globalProperties.$logRegsity = log4js.getLogger
  },
}

export default VueLog4js
