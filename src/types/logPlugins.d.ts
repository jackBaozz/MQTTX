import { getLogger } from 'log4js'

declare module 'vue' {
  interface ComponentCustomProperties {
    $log: {
      trace(message: string): void
      debug(message: string): void
      info(message: string): void
      warn(message: string): void
      error(message: string): void
      fatal(message: string): void
      /** Level gate from the underlying log4js Logger; guards hot-path log strings. */
      isDebugEnabled(): boolean
      isInfoEnabled(): boolean
    }
    $logRegsity: typeof getLogger
  }
}
