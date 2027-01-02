import { BrowserWindow, ipcMain } from 'electron'
import useServices from '@/database/useServices'
import ConnectionService from '@/database/services/ConnectionService'
import ConnectionTransferService from '@/database/services/ConnectionTransferService'
import WillService from '@/database/services/WillService'
import SettingService from '@/database/services/SettingService'
import CollectionService from '@/database/services/CollectionService'
import SubscriptionService from '@/database/services/SubscriptionService'
import HistoryMessageHeaderService from '@/database/services/HistoryMessageHeaderService'
import HistoryMessagePayloadService from '@/database/services/HistoryMessagePayloaderService'
import MessageService from '@/database/services/MessageService'
import ScriptService from '@/database/services/ScriptService'
import AgentMessageService from '@/database/services/AgentMessageService'
import AgentConversationService from '@/database/services/AgentConversationService'
import TopicNodeService from '@/database/services/TopicNodeService'
import DashboardService from '@/database/services/DashboardService'
import WidgetService from '@/database/services/WidgetService'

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
  connectionService: { import: 1, importJsonFile: 1 },
  connectionTransferService: { importPackage: 2 },
}

const isCallbackToken = (value: unknown): value is { [CALLBACK_TOKEN]: number } =>
  typeof value === 'object' && value !== null && typeof (value as Record<string, unknown>)[CALLBACK_TOKEN] === 'number'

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
  connectionTransferService: [
    'normalizeIncomingPackage',
    'hasCertificatePath',
    'readCertificatesForEntity',
    'readSingleCertificate',
    'loadCollectionsForConnections',
    'orderCollectionsParentFirst',
    'loadLocalSnapshot',
    'buildWillEntity',
    'persistWillForOverwrite',
    'buildConnectionEntityFields',
    'replaceSubscriptions',
    'applyCertificates',
    'rollbackCertFiles',
    'generateUniqueId',
  ],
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
/**
 * Built from the service *classes*, not instances: the prototype already carries
 * the method names, so the allow list can reject a call before any service is
 * constructed (and before a database connection has to exist).
 */
const buildAllowList = (): Map<ServiceName, Set<string>> => {
  const allow = new Map<ServiceName, Set<string>>()
  const classes = {
    connectionService: ConnectionService,
    connectionTransferService: ConnectionTransferService,
    willService: WillService,
    settingService: SettingService,
    collectionService: CollectionService,
    subscriptionService: SubscriptionService,
    historyMessageHeaderService: HistoryMessageHeaderService,
    historyMessagePayloadService: HistoryMessagePayloadService,
    messageService: MessageService,
    scriptService: ScriptService,
    agentMessageService: AgentMessageService,
    agentConversationService: AgentConversationService,
    topicNodeService: TopicNodeService,
    dashboardService: DashboardService,
    widgetService: WidgetService,
  } as const
  for (const name of Object.keys(classes) as ServiceName[]) {
    const proto = classes[name].prototype as unknown as Record<string, unknown>
    const blocked = BLOCKED_METHODS[name] ?? []
    const methods = Object.getOwnPropertyNames(proto).filter(
      (method) => method !== 'constructor' && !blocked.includes(method) && typeof proto[method] === 'function',
    )
    allow.set(name, new Set(methods))
  }
  return allow
}

let allowList: Map<ServiceName, Set<string>> | undefined

// TypeORM shares one SQLite query runner across windows. Even an ordinary
// save can open or join a transaction, and reads must not see uncommitted data.
let databaseTail = Promise.resolve()
const serialized = <T>(task: () => Promise<T>): Promise<T> => {
  const result = databaseTail.then(task)
  databaseTail = result.then(
    () => undefined,
    () => undefined,
  )
  return result
}

let closing = false
let cleanupRunning = false
let retentionTimer: ReturnType<typeof setInterval> | undefined
let initialRetentionTimer: ReturnType<typeof setTimeout> | undefined

// Yield to pending writes and reads between small transactions on the shared SQLite runner.
async function cleanupHistory() {
  if (closing || cleanupRunning) return
  cleanupRunning = true
  try {
    const { messageService } = useServices()
    const connections = await serialized(() => messageService.historyConnections())
    for (const connection of connections) {
      if (!connection.days) continue
      let removed = 0
      while (!closing) {
        const n = await serialized(() => messageService.pruneHistory(connection.id))
        removed += n
        if (n < 500) break
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      if (removed && !closing) {
        for (const win of BrowserWindow.getAllWindows()) {
          if (!win.isDestroyed()) win.webContents.send('history:pruned', connection.id)
        }
      }
    }
  } catch (error) {
    console.error('Message history cleanup failed', error)
  } finally {
    cleanupRunning = false
  }
}
export function startHistoryRetention(initialDelayMs = 15000) {
  if (retentionTimer || initialRetentionTimer) return
  retentionTimer = setInterval(cleanupHistory, 3600000)
  if (initialDelayMs <= 0) {
    void cleanupHistory()
  } else {
    initialRetentionTimer = setTimeout(() => {
      initialRetentionTimer = undefined
      void cleanupHistory()
    }, initialDelayMs)
  }
}

export const drainDatabaseBridge = () => {
  closing = true
  if (initialRetentionTimer) {
    clearTimeout(initialRetentionTimer)
    initialRetentionTimer = undefined
  }
  if (retentionTimer) {
    clearInterval(retentionTimer)
    retentionTimer = undefined
  }
  return databaseTail
}

/** Installs the `db:call` handler. Register once; a second registration throws. */
export const registerDatabaseBridge = (): void => {
  ipcMain.handle(CALL_CHANNEL, async (event, serviceName: unknown, method: unknown, args: unknown[]) => {
    if (closing) throw new Error('Database is closing')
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
    // `sender` is the calling window. Guard it: a callback that cannot reach its
    // window must not turn a successful database operation into a rejection.
    const sender = event?.sender
    const notify = (progress: unknown, id: number): void => {
      try {
        if (sender && !sender.isDestroyed()) sender.send(PROGRESS_CHANNEL, id, progress)
      } catch {
        // The window went away mid-call; the operation itself still completes.
      }
    }
    const callbackPosition = CALLBACK_POSITIONS[serviceName as ServiceName]?.[method]
    const callArgs = args.map((arg, index) =>
      index === callbackPosition && isCallbackToken(arg)
        ? // Echo the call's own id so overlapping imports each update their own progress.
          (progress: unknown) => notify(progress, arg[CALLBACK_TOKEN])
        : arg,
    )
    const invoke = () => target.apply(service, callArgs) as Promise<unknown>
    return serialized(invoke)
  })
}
