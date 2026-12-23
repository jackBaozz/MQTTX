import { invoke, isTauri, listen } from './tauri'

export type PlatformLogLevel = 'trace' | 'debug' | 'info' | 'warn' | 'error' | 'fatal'

const LEVEL_PRIORITY: Record<PlatformLogLevel, number> = {
  trace: 10,
  debug: 20,
  info: 30,
  warn: 40,
  error: 50,
  fatal: 60,
}

const normalizeLevel = (raw: unknown): PlatformLogLevel => {
  if (typeof raw === 'string') {
    const lower = raw.trim().toLowerCase() as PlatformLogLevel
    if (lower in LEVEL_PRIORITY) return lower
  }
  return 'info'
}

const formatMessage = (args: unknown[]): string =>
  args
    .map((arg) => {
      if (typeof arg === 'string') return arg
      if (arg instanceof Error) return arg.stack || `${arg.name}: ${arg.message}`
      try {
        return JSON.stringify(arg)
      } catch {
        return String(arg)
      }
    })
    .join(' ')

const logToConsole = (level: PlatformLogLevel, message: string): void => {
  if (process.env.NODE_ENV === 'production' || typeof console === 'undefined') return
  switch (level) {
    case 'trace':
    case 'debug':
      console.debug(message)
      break
    case 'info':
      console.info(message)
      break
    case 'warn':
      console.warn(message)
      break
    case 'error':
    case 'fatal':
      console.error(message)
      break
  }
}

export interface PlatformLogger {
  level: PlatformLogLevel
  trace(...args: unknown[]): void
  debug(...args: unknown[]): void
  info(...args: unknown[]): void
  warn(...args: unknown[]): void
  error(...args: unknown[]): void
  fatal(...args: unknown[]): void
  isDebugEnabled(): boolean
  isInfoEnabled(): boolean
}

let currentLevel: PlatformLogLevel = 'info'

const emitLog = (level: PlatformLogLevel, args: unknown[]): void => {
  if (LEVEL_PRIORITY[level] < LEVEL_PRIORITY[currentLevel]) return
  const message = formatMessage(args)
  logToConsole(level, message)
  if (isTauri()) {
    void invoke<void>('log_write', { level, message }).catch(() => undefined)
  }
}

export const platformLogger: PlatformLogger = {
  get level(): PlatformLogLevel {
    return currentLevel
  },
  set level(next: PlatformLogLevel) {
    currentLevel = normalizeLevel(next)
    if (isTauri()) {
      void invoke<void>('log_set_level', { level: currentLevel }).catch(() => undefined)
    }
  },
  trace(...args: unknown[]): void {
    emitLog('trace', args)
  },
  debug(...args: unknown[]): void {
    emitLog('debug', args)
  },
  info(...args: unknown[]): void {
    emitLog('info', args)
  },
  warn(...args: unknown[]): void {
    emitLog('warn', args)
  },
  error(...args: unknown[]): void {
    emitLog('error', args)
  },
  fatal(...args: unknown[]): void {
    emitLog('fatal', args)
  },
  isDebugEnabled(): boolean {
    return LEVEL_PRIORITY.debug >= LEVEL_PRIORITY[currentLevel]
  },
  isInfoEnabled(): boolean {
    return LEVEL_PRIORITY.info >= LEVEL_PRIORITY[currentLevel]
  },
}

export const getLogger = (_category?: string): PlatformLogger => platformLogger

export const readLogTail = (maxBytes = 512 * 1024): Promise<string> =>
  isTauri() ? invoke<string>('log_read_tail', { maxBytes }) : Promise.resolve('')

export interface LogAppendPayload {
  chunk: string
}

export const watchLogFile = async (onChunk: (chunk: string) => void): Promise<() => void> => {
  if (!isTauri()) {
    return () => undefined
  }
  const unlisten = await listen<LogAppendPayload>('log:append', (payload) => {
    if (typeof payload?.chunk === 'string') {
      onChunk(payload.chunk)
    }
  })
  await invoke<void>('log_watch_start')
  let stopped = false
  return () => {
    if (stopped) return
    stopped = true
    unlisten()
    void invoke<void>('log_watch_stop').catch(() => undefined)
  }
}

export interface PlatformLogPluginOptions {
  level?: string
  categories?: {
    default?: {
      level?: string
    }
  }
}

interface VueConstructorLike {
  prototype: {
    $log?: PlatformLogger
    $logRegsity?: (category?: string) => PlatformLogger
  }
}

export const PlatformLogPlugin = {
  install(Vue: VueConstructorLike, options?: PlatformLogPluginOptions): void {
    const initialLevel = options?.level ?? options?.categories?.default?.level
    if (initialLevel) {
      platformLogger.level = normalizeLevel(initialLevel)
    }
    Vue.prototype.$log = platformLogger
    Vue.prototype.$logRegsity = getLogger
  },
}
