import { ipcRenderer } from 'electron'
import { toRaw } from 'vue'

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
  connectionService: { import: 1, importJsonFile: 1 },
  connectionTransferService: { importPackage: 2 },
}

/** Progress callbacks of in-flight calls, keyed by the id sent with the token. */
const progressCallbacks = new Map<number, (progress: unknown) => void>()
let nextCallbackId = 1

let subscribed = false
/**
 * Subscribes on first use only. This module is also bundled into the main process
 * (through useServices), where `ipcRenderer` is undefined, so nothing may touch it
 * at module load; the listener is needed once a renderer actually builds a proxy.
 */
const subscribeToProgress = (): void => {
  if (subscribed) return
  subscribed = true
  ipcRenderer.on(PROGRESS_CHANNEL, (_event, id: number, progress: unknown) => progressCallbacks.get(id)?.(progress))
}

/** Registers a callback and returns the token the bridge unwraps into it. */
const registerCallback = (callback: (progress: unknown) => void): { [CALLBACK_TOKEN]: number } => {
  const id = nextCallbackId++
  progressCallbacks.set(id, callback)
  return { [CALLBACK_TOKEN]: id }
}

/**
 * Deeply unwraps Vue 3 reactive Proxies so Electron IPC structured clone succeeds.
 * Preserves Buffers, TypedArrays, Dates, RegExps, Maps, Sets, and circular references.
 */
const cloneForIpc = (value: unknown, seen = new WeakMap<object, unknown>()): unknown => {
  if (value === null || typeof value !== 'object') return value
  const raw = toRaw(value)
  if (raw === null || typeof raw !== 'object') return raw
  if (Buffer.isBuffer(raw) || ArrayBuffer.isView(raw) || raw instanceof ArrayBuffer) return raw
  if (raw instanceof Date || raw instanceof RegExp) return raw
  if (seen.has(raw)) return seen.get(raw)
  if (Array.isArray(raw)) {
    const out: unknown[] = []
    seen.set(raw, out)
    for (const item of raw) out.push(cloneForIpc(item, seen))
    return out
  }
  if (raw instanceof Map) {
    const out = new Map()
    seen.set(raw, out)
    raw.forEach((v, k) => out.set(cloneForIpc(k, seen), cloneForIpc(v, seen)))
    return out
  }
  if (raw instanceof Set) {
    const out = new Set()
    seen.set(raw, out)
    raw.forEach((v) => out.add(cloneForIpc(v, seen)))
    return out
  }
  const out: Record<string, unknown> = {}
  seen.set(raw, out)
  for (const key of Object.keys(raw)) {
    out[key] = cloneForIpc((raw as Record<string, unknown>)[key], seen)
  }
  return out
}

/**
 * Calls a service method in main. A function at a known callback position is
 * replaced by a token and wired to the `db:progress` events main sends back for
 * that call, so overlapping calls each keep their own callback. A function
 * anywhere else is a programming error and is rejected loudly, since silently
 * dropping it would look like a hanging call.
 */
export const callService = <T>(serviceName: string, method: string, args: unknown[]): Promise<T> => {
  subscribeToProgress()
  const callbackPosition = CALLBACK_POSITIONS[serviceName]?.[method]
  let callbackId: number | undefined
  const serialized = args.map((arg, index) => {
    if (typeof arg !== 'function') return cloneForIpc(arg)
    if (index !== callbackPosition) {
      throw new Error(`Function argument passed to ${serviceName}.${method} at position ${index}; cannot cross IPC`)
    }
    const token = registerCallback(arg as (progress: unknown) => void)
    callbackId = token[CALLBACK_TOKEN]
    return token
  })
  return ipcRenderer.invoke(CALL_CHANNEL, serviceName, method, serialized).finally(() => {
    if (callbackId !== undefined) progressCallbacks.delete(callbackId)
  }) as Promise<T>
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
