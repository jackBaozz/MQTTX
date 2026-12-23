import type { getLogger } from '@/platform/logger'

declare module 'vue/types/vue' {
  interface Vue {
    $log: {
      trace(...args: unknown[]): void
      debug(...args: unknown[]): void
      info(...args: unknown[]): void
      warn(...args: unknown[]): void
      error(...args: unknown[]): void
      fatal(...args: unknown[]): void
      /** Level gate from the underlying PlatformLogger; guards hot-path log strings. */
      isDebugEnabled(): boolean
      isInfoEnabled(): boolean
    }
    $logRegsity: typeof getLogger
  }
}
