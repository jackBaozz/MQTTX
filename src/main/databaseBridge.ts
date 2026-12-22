import { ipcMain } from 'electron'
import useServices from '@/database/useServices'

/**
 * Database bridge. The main process is the only one holding a TypeORM connection
 * (see initializeDatabase in background.ts); renderers reach the services through
 * `db:call` instead of opening their own SQLite handle. That removes the
 * main + every-window contention for MQTTX.db and takes every transaction off
 * the UI thread.
 *
 * The renderer-side proxy keeps the `useServices()` shape, so call sites are
 * untouched. Functions cannot cross IPC, so a callback argument is swapped for
 * one that posts each progress value back to the calling window on `db:progress`.
 */

const CALL_CHANNEL = 'db:call'
export const PROGRESS_CHANNEL = 'db:progress'
/** The object the renderer sends in place of a callback argument. */
const CALLBACK_TOKEN = '__mqttx_db_callback__'

/**
 * Argument positions that take a callback, per method. Unwrapping is restricted
 * to these so a token-shaped object inside user data (an imported file, a
 * payload) is delivered as data and never executed as a callback.
 */
const CALLBACK_POSITIONS: Partial<Record<ServiceName, Record<string, number>>> = {
  connectionService: { import: 1 },
}

const isCallbackToken = (value: unknown): value is { [CALLBACK_TOKEN]: true } =>
  typeof value === 'object' && value !== null && CALLBACK_TOKEN in value

type Services = ReturnType<typeof useServices>
type ServiceName = keyof Services

const isFunction = (value: unknown): value is (...args: unknown[]) => unknown => typeof value === 'function'

/**
 * Private service methods. `private` is TypeScript-only, so these still exist on
 * the prototype at runtime and would otherwise be callable from a window. Listed
 * per service so a same-named public method elsewhere is not blocked by accident.
 * Regenerate with the TypeScript AST (ts.getCombinedModifierFlags) when services change.
 */
const BLOCKED_METHODS: Partial<Record<ServiceName, readonly string[]>> = {
  collectionService: ['buildTreeLayer', 'travelModel'],
  connectionService: ['assertNoImportConflicts', 'importOneConnection', 'saveConnection'],
  topicNodeService: [
    'createTopicNodeEntity',
    'establishNodeEntityRelationships',
    'groupedMessagesByConnectionID',
    'groupedEntitiesByConnectionID',
  ],
}

/**
 * The callable surface, built once from the live service instances: their own
 * prototype methods minus the blocked ones. Anything not in this map is rejected,
 * so a method added to a service later is not exposed to windows until it is
 * reachable through `useServices()` and not private.
 */
const buildAllowList = (): Map<ServiceName, Set<string>> => {
  const allow = new Map<ServiceName, Set<string>>()
  const services = useServices()
  for (const name of Object.keys(services) as ServiceName[]) {
    const instance = services[name] as unknown as Record<string, unknown>
    const proto = Object.getPrototypeOf(instance)
    const blocked = BLOCKED_METHODS[name] ?? []
    const methods = Object.getOwnPropertyNames(proto).filter(
      (method) => method !== 'constructor' && !blocked.includes(method) && isFunction(instance[method]),
    )
    allow.set(name, new Set(methods))
  }
  return allow
}

let allowList: Map<ServiceName, Set<string>> | undefined

/** Installs the `db:call` handler. Register once; a second registration throws. */
export const registerDatabaseBridge = (): void => {
  ipcMain.handle(CALL_CHANNEL, async (event, serviceName: unknown, method: unknown, args: unknown[]) => {
    allowList = allowList ?? buildAllowList()
    const allowedMethods = typeof serviceName === 'string' ? allowList.get(serviceName as ServiceName) : undefined
    if (!allowedMethods || typeof method !== 'string' || !allowedMethods.has(method) || !Array.isArray(args)) {
      throw new Error(`Invalid database call: ${String(serviceName)}.${String(method)}`)
    }
    const service = useServices()[serviceName as ServiceName] as unknown as Record<string, unknown>
    const target = service[method]
    if (!isFunction(target)) {
      throw new Error(`Unknown database method: ${String(serviceName)}.${method}`)
    }
    const sender = event.sender
    const callbackPosition = CALLBACK_POSITIONS[serviceName as ServiceName]?.[method]
    const callArgs = args.map((arg, index) =>
      index === callbackPosition && isCallbackToken(arg)
        ? (progress: unknown) => {
            if (!sender.isDestroyed()) sender.send(PROGRESS_CHANNEL, progress)
          }
        : arg,
    )
    return target.apply(service, callArgs)
  })
}
