import { dbCall, onDbProgress } from '@/platform/ipc'

/**
 * Renderer-side stand-in for the database services backed by Tauri IPC (`db_call`).
 *
 * Every method returns a Promise that resolves through `db_call` in the Rust
 * backend, where the SQLite database lives. The shape matches `useServices()`
 * exactly, so call sites do not change.
 *
 * A function argument cannot be serialized; imports report progress through one.
 * Such an argument is replaced by a token and the backend emits `db:progress`.
 */

export const PROGRESS_CHANNEL = 'db:progress'

/** Sentinel the backend recognises in place of a callback. */
export const CALLBACK_TOKEN = '__mqttx_db_callback__'

/** Argument positions that take a callback; must match the Tauri backend. */
export const CALLBACK_POSITIONS: Record<string, Record<string, number>> = {
  connectionService: { import: 1 },
  connectionTransferService: { importPackage: 2 },
}

/** Progress callbacks of in-flight calls, keyed by the id sent with the token. */
const progressCallbacks = new Map<number, (progress: unknown) => void>()
let nextCallbackId = 1

let subscribed = false
const subscribeToProgress = (): void => {
  if (subscribed) return
  subscribed = true
  void onDbProgress(({ id, progress }) => progressCallbacks.get(id)?.(progress)).catch(() => {
    subscribed = false
  })
}

/** Registers a callback and returns the token the backend unwraps into it. */
const registerCallback = (callback: (progress: unknown) => void): { [CALLBACK_TOKEN]: number } => {
  const id = nextCallbackId++
  progressCallbacks.set(id, callback)
  return { [CALLBACK_TOKEN]: id }
}

/**
 * Calls a service method through Tauri `db_call`. A function at a known callback
 * position is replaced by a token and wired to `db:progress` events emitted for
 * that call, so overlapping calls each keep their own callback. A function
 * anywhere else is a programming error and is rejected loudly.
 */
export const callService = <T>(serviceName: string, method: string, args: unknown[]): Promise<T> => {
  subscribeToProgress()
  const callbackPosition = CALLBACK_POSITIONS[serviceName]?.[method]
  let callbackId: number | undefined
  const serialized = args.map((arg, index) => {
    if (typeof arg !== 'function') return arg
    if (index !== callbackPosition) {
      throw new Error(`Function argument passed to ${serviceName}.${method} at position ${index}; cannot cross IPC`)
    }
    const token = registerCallback(arg as (progress: unknown) => void)
    callbackId = token[CALLBACK_TOKEN]
    return token
  })
  return dbCall<T>(serviceName, method, serialized).finally(() => {
    if (callbackId !== undefined) progressCallbacks.delete(callbackId)
  })
}

export const createServiceProxy = <T>(serviceName: string): T => {
  subscribeToProgress()
  return new Proxy(Object.create(null), {
    get: (_target, method) => {
      if (typeof method !== 'string') return undefined
      return (...args: unknown[]) => callService(serviceName, method, args)
    },
  }) as T
}
