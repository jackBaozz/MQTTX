import { ipcRenderer } from 'electron'

/**
 * Renderer-side stand-in for the services (see main/databaseBridge.ts).
 *
 * Every method returns a Promise that resolves through `db:call` in the main
 * process, where the real service and the only TypeORM connection live. The
 * shape matches `useServices()` exactly, so call sites do not change.
 *
 * A function argument cannot be serialized; the one place that passes one is the
 * connection import, which reports progress through it. Such an argument is
 * replaced by a token and the bridge posts progress back on `db:progress`.
 */

const CALL_CHANNEL = 'db:call'
export const PROGRESS_CHANNEL = 'db:progress'

/** Sentinel the bridge recognises in place of a callback. */
const CALLBACK_TOKEN = '__mqttx_db_callback__'

/** Argument positions that take a callback; must match the bridge in main. */
const CALLBACK_POSITIONS: Record<string, Record<string, number>> = {
  connectionService: { import: 1 },
}

/** Progress of an in-flight import, delivered by main on `db:progress`. */
let progressListener: ((progress: unknown) => void) | undefined

/**
 * Subscribes on first use only. This module is also bundled into the main process
 * (through useServices), where `ipcRenderer` is undefined, so nothing may touch it
 * at module load; the listener is needed once a renderer actually builds a proxy.
 */
let subscribed = false
const subscribeToProgress = (): void => {
  if (subscribed) return
  subscribed = true
  ipcRenderer.on(PROGRESS_CHANNEL, (_event, progress: unknown) => progressListener?.(progress))
}

/**
 * Calls a service method in main. A function at a known callback position is
 * replaced by a token and wired to the `db:progress` events main sends back.
 * A function anywhere else is a programming error and is rejected loudly, since
 * silently dropping it would look like a hanging call.
 */
export const callService = <T>(serviceName: string, method: string, args: unknown[]): Promise<T> => {
  const callbackPosition = CALLBACK_POSITIONS[serviceName]?.[method]
  const serialized = args.map((arg, index) => {
    if (typeof arg !== 'function') return arg
    if (index !== callbackPosition) {
      throw new Error(`Function argument passed to ${serviceName}.${method} at position ${index}; cannot cross IPC`)
    }
    progressListener = arg as (progress: unknown) => void
    return { [CALLBACK_TOKEN]: true }
  })
  return ipcRenderer.invoke(CALL_CHANNEL, serviceName, method, serialized).finally(() => {
    progressListener = undefined
  }) as Promise<T>
}

/**
 * A stand-in typed as the real service: every method resolves through main with
 * the same return type, so callers keep their types and call sites are unchanged.
 */
export const createServiceProxy = <T>(serviceName: string): T => {
  subscribeToProgress()
  return new Proxy(Object.create(null), {
    get: (_target, method) => {
      if (typeof method !== 'string') return undefined
      return (...args: unknown[]) => callService(serviceName, method, args)
    },
  }) as T
}
