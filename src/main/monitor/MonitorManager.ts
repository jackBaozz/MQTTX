import { BrowserWindow, type WebContents } from 'electron'
import monitorLabels from '@/lang/monitor'
import type { MqttClient } from 'mqtt'
import useServices from '@/database/useServices'
import { stopBackgroundClient } from '@/utils/connectionLifecycle'
import { connectMonitorClient } from '@/utils/monitorMqttOptions'
import {
  decryptMonitorPayload,
  encryptMonitorPayload,
  generateMonitorSalt,
  isEncryptedMonitorEnvelope,
  validateMonitorPassphrase,
} from '@/utils/monitorCrypto'
import {
  ConsumerConfig,
  ConsumerRuntimeState,
  ConsumerSourceConfig,
  ConsumerSourceRuntimeState,
  DEFAULT_PRODUCER_METRIC_TOGGLES,
  MONITOR_SCHEMA_VERSION,
  MonitorMetricsPayload,
  MonitorStatePayload,
  MonitorStatusPayload,
  MonitorTimelineMessage,
  MonitorUpdateEvent,
  MonitorWindowMinutes,
  NodeHistoryPoint,
  NodeRawMessage,
  NodeSnapshot,
  ProducerLogEntry,
  ProducerMetricToggles,
  ProducerRuntimeState,
  ProducerTaskConfig,
  buildMetricTopic,
  buildStatusTopic,
  buildSubscribeTopics,
  makeNodeKey,
  normalizeConsumerSource,
  normalizeConsumerTopicFilters,
  normalizeCustomTopicList,
  parseMonitorTopic,
  validateMetricsPayload,
  validateStatusPayload,
} from '@/utils/monitorProtocol'
import { MonitorStore } from './MonitorStore'
import { MonitorRingBuffer, MAX_MONITOR_FRAME_BYTES } from './MonitorRingBuffer'
import { DEFAULT_PRODUCER_LOG_LIMIT, ProducerLogBuffer, formatMetricsLogSummary } from './ProducerLogBuffer'
import { LocalCollector } from './collectors/localCollector'
import { PrometheusCollector } from './collectors/prometheusCollector'

const UPDATE_THROTTLE_MS = 1000
const STALE_SWEEP_INTERVAL_MS = 5000
const CLEANUP_TIMEOUT_MS = 1500
const INITIAL_CONNECT_WAIT_MS = 3000
const PROBE_TIMEOUT_MS = 5000
const PROBE_HARD_TIMEOUT_MS = 5500
const BATCH_PROBE_CONCURRENCY = 4
const MAX_PENDING_HISTORY_DELTAS_PER_NODE = 60

export const compactNodeSnapshot = (snapshot: NodeSnapshot): NodeSnapshot => {
  const keepRaw = snapshot.decryptState === 'locked' || snapshot.decryptState === 'failed'
  const hasDecrypted = snapshot.lastDecryptedPayload !== undefined
  const hasRawToStrip = !keepRaw && snapshot.lastRawPayload !== undefined
  if (!hasDecrypted && !hasRawToStrip) return snapshot
  const compact: NodeSnapshot = { ...snapshot }
  delete compact.lastDecryptedPayload
  if (!keepRaw) {
    delete compact.lastRawPayload
  }
  return compact
}

export interface MonitorManagerDeps {
  connectClient?: typeof connectMonitorClient
  getConnectionRecord?: (connectionId: string) => Promise<ConnectionModel | undefined>
}

export interface ConnectionProbeResult {
  ok: boolean
  durationMs: number
  error?: string
}

interface ProducerRunner {
  task: ProducerTaskConfig
  client: MqttClient
  timer: ReturnType<typeof setInterval> | null
  collector: LocalCollector | PrometheusCollector
  inFlight: boolean
  stopping: boolean
  sessionSalt?: Buffer
  runtime: ProducerRuntimeState
}

interface SourceRunner {
  sourceId: string
  label: string
  client: MqttClient
  config: ConsumerSourceConfig
  topics: string[]
  runtime: ConsumerSourceRuntimeState
  /** Legacy single-source runs keep unscoped node keys so existing callers behave identically. */
  unscoped?: boolean
}

export interface TestCollectorInput {
  source: 'local' | 'prometheus'
  nodeId: string
  intervalSec?: number
  scrapeUrl?: string
  metrics?: ProducerMetricToggles
  encryptionEnabled?: boolean
  encryptionKey?: string
}

const createStoppedProducerRuntime = (taskId: string): ProducerRuntimeState => ({
  taskId,
  status: 'stopped',
  publishedCount: 0,
  lastPublishedAt: null,
  lastError: null,
  lastPayload: null,
  lastWirePayload: null,
})

const createStoppedConsumerRuntime = (): ConsumerRuntimeState => ({
  status: 'stopped',
  receivedCount: 0,
  ignoredCount: 0,
  lastMessageAt: null,
  lastError: null,
  subscribedTopics: [],
})

const withTimeout = <T>(promise: Promise<T>, timeoutMs: number): Promise<T | undefined> =>
  new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), timeoutMs)
    promise
      .then((value) => {
        clearTimeout(timer)
        resolve(value)
      })
      .catch(() => {
        clearTimeout(timer)
        resolve(undefined)
      })
  })

const publishOnce = (
  client: MqttClient,
  topic: string,
  payload: string,
  options: { qos: 0 | 1 | 2; retain: boolean },
): Promise<void> =>
  new Promise((resolve, reject) => {
    if (!client.connected) {
      return reject(new Error('MQTT client is not connected'))
    }
    client.publish(topic, payload, options, (err) => {
      if (err) reject(err)
      else resolve()
    })
  })

const closeMqttClient = (client: MqttClient) => stopBackgroundClient(client, 600)

const scopeChanged = (previous: ConsumerSourceConfig, next: ConsumerSourceConfig) =>
  previous.connectionId !== next.connectionId ||
  JSON.stringify(previous.subscribeTopics) !== JSON.stringify(next.subscribeTopics)

const waitForInitialConnect = (
  client: MqttClient,
  isCancelled: () => boolean,
  timeoutMs = INITIAL_CONNECT_WAIT_MS,
): Promise<void> => {
  if (client.connected || isCancelled()) {
    return Promise.resolve()
  }
  return new Promise((resolve) => {
    let settled = false
    const cleanup = () => {
      clearTimeout(timer)
      client.removeListener('connect', finish)
      client.removeListener('error', finish)
      client.removeListener('disconnect', finish)
      client.removeListener('close', finish)
    }
    const finish = () => {
      if (settled) return
      settled = true
      cleanup()
      resolve()
    }
    const timer = setTimeout(finish, timeoutMs)
    client.once('connect', finish)
    client.once('error', finish)
    client.once('disconnect', finish)
    client.once('close', finish)
  })
}

const encodeWirePayload = (
  jsonObj: unknown,
  encryptionEnabled?: boolean,
  key?: string,
  sessionSalt?: Buffer,
): string => {
  const plaintext = JSON.stringify(jsonObj)
  if (!encryptionEnabled) return plaintext
  const envelope = encryptMonitorPayload(plaintext, key || '', sessionSalt)
  return JSON.stringify(envelope)
}

/**
 * Main-process singleton owning all producer collectors, consumer subscriptions,
 * derived MQTT clients, in-memory history ring buffer, connection probes, and throttled IPC pushes.
 */
export class MonitorManager {
  private store: MonitorStore
  private ringBuffer: MonitorRingBuffer
  private producerLogs: ProducerLogBuffer
  private logSeq = 0
  private producers = new Map<string, ProducerRunner>()
  private lastProducerRuntimes = new Map<string, ProducerRuntimeState>()
  private sourceRunners = new Map<string, SourceRunner>()
  private unscopedSourceIds = new Set<string>()
  private lastSourceRuntimes = new Map<string, ConsumerSourceRuntimeState>()
  private sourceSweepTimer: ReturnType<typeof setInterval> | null = null
  private dirtySources = false
  private dirtySourceConfigs = false
  private consumerRuntime: ConsumerRuntimeState = createStoppedConsumerRuntime()
  private broadcastTimer: ReturnType<typeof setTimeout> | null = null
  private dirtyProducers = false
  private dirtyNodes = false
  private dirtyHistoryReset = false
  private pendingHistoryDeltas = new Map<string, NodeHistoryPoint[]>()
  private cachedConsumerSources: ConsumerSourceConfig[] | null = null
  private cachedProducers: ProducerTaskConfig[] | null = null
  private subscribers = new Map<number, { webContents: WebContents; count: number; cleanup: () => void }>()
  private deps: MonitorManagerDeps

  constructor(
    store?: MonitorStore,
    ringBuffer?: MonitorRingBuffer,
    producerLogs?: ProducerLogBuffer,
    deps?: MonitorManagerDeps,
  ) {
    this.store = store ?? new MonitorStore()
    this.ringBuffer = ringBuffer ?? new MonitorRingBuffer()
    this.producerLogs = producerLogs ?? new ProducerLogBuffer()
    this.deps = deps || {}
  }

  private connectClient(...args: Parameters<typeof connectMonitorClient>): ReturnType<typeof connectMonitorClient> {
    return this.deps.connectClient ? this.deps.connectClient(...args) : connectMonitorClient(...args)
  }

  private async getConnectionRecord(connectionId: string): Promise<ConnectionModel | undefined> {
    if (this.deps.getConnectionRecord) return this.deps.getConnectionRecord(connectionId)
    const { connectionService } = useServices()
    return connectionService.get(connectionId, { remember: false })
  }

  private getConsumerSourcesCached(): ConsumerSourceConfig[] {
    if (this.cachedConsumerSources === null) {
      this.cachedConsumerSources = this.store.getConsumerSources()
    }
    return this.cachedConsumerSources
  }

  private getProducersCached(): ProducerTaskConfig[] {
    if (this.cachedProducers === null) {
      this.cachedProducers = this.store.getProducers()
    }
    return this.cachedProducers
  }

  private markHistoryReset(): void {
    this.dirtyHistoryReset = true
    this.pendingHistoryDeltas.clear()
  }

  private queueHistoryDelta(nodeKey: string, point: NodeHistoryPoint | undefined): void {
    if (!point || this.dirtyHistoryReset) return
    let bucket = this.pendingHistoryDeltas.get(nodeKey)
    if (!bucket) {
      bucket = []
      this.pendingHistoryDeltas.set(nodeKey, bucket)
    }
    bucket.push(point)
    if (bucket.length > MAX_PENDING_HISTORY_DELTAS_PER_NODE) {
      bucket.splice(0, bucket.length - MAX_PENDING_HISTORY_DELTAS_PER_NODE)
    }
  }

  private removeSubscriber(id: number): void {
    const entry = this.subscribers.get(id)
    if (!entry) return
    this.subscribers.delete(id)
    entry.cleanup()
  }

  public subscribeWindow(webContents: WebContents): void {
    if (!webContents || webContents.isDestroyed()) return
    const id = webContents.id
    const existing = this.subscribers.get(id)
    if (existing) {
      existing.count += 1
      return
    }
    const onGone = () => {
      this.removeSubscriber(id)
    }
    const cleanup = () => {
      try {
        webContents.removeListener('destroyed', onGone)
        webContents.removeListener('render-process-gone', onGone)
        webContents.removeListener('did-start-loading', onGone)
      } catch {
        // WebContents may already be torn down.
      }
    }
    webContents.once('destroyed', onGone)
    webContents.once('render-process-gone', onGone)
    webContents.once('did-start-loading', onGone)
    this.subscribers.set(id, { webContents, count: 1, cleanup })
  }

  public unsubscribeWindow(webContents: WebContents): void {
    if (!webContents) return
    const id = webContents.id
    const existing = this.subscribers.get(id)
    if (!existing) return
    existing.count -= 1
    if (existing.count <= 0) {
      this.removeSubscriber(id)
    }
  }

  public getSubscriberCount(): number {
    return this.subscribers.size
  }

  public getState(): MonitorStatePayload {
    const producerList = this.store.getProducers()
    this.cachedProducers = producerList
    const consumerSources = this.store.getConsumerSources()
    this.cachedConsumerSources = consumerSources
    const producerRuntimes: Record<string, ProducerRuntimeState> = {}
    for (const task of producerList) {
      const active = this.producers.get(task.id)
      producerRuntimes[task.id] = active
        ? { ...active.runtime }
        : (this.lastProducerRuntimes.get(task.id) ?? createStoppedProducerRuntime(task.id))
    }
    this.recomputeAggregateRuntime()
    return {
      consumerConfig: this.store.getConsumerConfig(),
      consumerRuntime: { ...this.consumerRuntime },
      consumerSources,
      consumerSourcesRuntime: this.getConsumerSourcesRuntime(),
      producers: producerList,
      producerRuntimes,
      nodes: this.ringBuffer.getSnapshots().map(compactNodeSnapshot),
    }
  }

  public getNodeHistory(
    nodeId: string,
    windowMinutes?: MonitorWindowMinutes,
    sourceId?: string,
    nodeKey?: string,
  ): NodeHistoryPoint[] {
    const minutes = windowMinutes ?? this.store.getConsumerConfig().windowMinutes
    if (nodeKey) return this.ringBuffer.getHistoryByKey(nodeKey, minutes)
    if (sourceId)
      return this.ringBuffer.getHistory(
        nodeId,
        minutes,
        Date.now(),
        this.unscopedSourceIds.has(sourceId) ? undefined : sourceId,
      )
    // Fallback: find matching node across sources when exact key has no points (e.g. legacy callers).
    const snapshots = this.ringBuffer.getSnapshots().filter((s) => s.nodeId === nodeId)
    if (snapshots.length === 1 && snapshots[0].key) {
      return this.ringBuffer.getHistoryByKey(snapshots[0].key, minutes)
    }
    return this.ringBuffer.getHistory(nodeId, minutes)
  }

  public getAllNodeHistories(windowMinutes?: MonitorWindowMinutes): Record<string, NodeHistoryPoint[]> {
    const minutes = windowMinutes ?? this.store.getConsumerConfig().windowMinutes
    return this.ringBuffer.getAllHistories(minutes)
  }

  public getNodeMessages(nodeId: string, sourceId?: string, nodeKey?: string): NodeRawMessage[] {
    if (nodeKey) return this.ringBuffer.getNodeMessagesByKey(nodeKey)
    if (sourceId)
      return this.ringBuffer.getNodeMessages(nodeId, this.unscopedSourceIds.has(sourceId) ? undefined : sourceId)
    const snapshots = this.ringBuffer.getSnapshots().filter((s) => s.nodeId === nodeId)
    if (snapshots.length === 1 && snapshots[0].key) {
      return this.ringBuffer.getNodeMessagesByKey(snapshots[0].key)
    }
    return this.ringBuffer.getNodeMessages(nodeId)
  }

  public getWindowMessages(windowMinutes?: MonitorWindowMinutes): MonitorTimelineMessage[] {
    const minutes = windowMinutes ?? this.store.getConsumerConfig().windowMinutes
    return this.ringBuffer.getWindowMessages(minutes)
  }

  public getProducerLogs(taskId: string, limit = DEFAULT_PRODUCER_LOG_LIMIT): ProducerLogEntry[] {
    return this.producerLogs.getRecent(taskId, limit)
  }

  public clearProducerLogs(taskId: string): void {
    this.producerLogs.clear(taskId)
  }

  private nextLogId(): string {
    this.logSeq += 1
    return `${Date.now()}-${this.logSeq}`
  }

  public saveConsumerConfig(partial: Partial<ConsumerConfig>): ConsumerConfig {
    const saved = this.store.saveConsumerConfig(partial)
    const changed = this.ringBuffer.reprocessEncryptedMessages(
      saved.decryptEnabled === true,
      saved.decryptKey || '',
      decryptMonitorPayload,
    )
    const legacy = this.getConsumerSourcesCached().find((s) => s.id === 'legacy')
    if (legacy) {
      legacy.decryptEnabled = saved.decryptEnabled === true
      legacy.decryptKey = saved.decryptKey || ''
      this.store.upsertConsumerSource(legacy)
      this.cachedConsumerSources = null
      this.dirtySourceConfigs = true
      if (this.reprocessSingleSource('legacy')) {
        this.markHistoryReset()
      }
    }
    if (changed) {
      this.dirtyNodes = true
      this.markHistoryReset()
    }
    this.dirtySources = true
    this.recomputeAggregateRuntime()
    this.scheduleBroadcast()
    return saved
  }

  public async saveProducerTask(task: ProducerTaskConfig): Promise<ProducerTaskConfig> {
    const wasRunning = this.producers.has(task.id)
    const saved = this.store.saveProducer(task)
    this.cachedProducers = null
    if (wasRunning) {
      await this.stopProducer(saved.id)
      await this.startProducer(saved.id)
    } else {
      this.dirtyProducers = true
      this.scheduleBroadcast()
    }
    return saved
  }

  public async deleteProducerTask(taskId: string): Promise<boolean> {
    if (this.producers.has(taskId)) {
      await this.stopProducer(taskId)
    }
    this.lastProducerRuntimes.delete(taskId)
    this.producerLogs.deleteTask(taskId)
    const deleted = this.store.deleteProducer(taskId)
    this.cachedProducers = null
    this.dirtyProducers = true
    this.scheduleBroadcast()
    return deleted
  }

  public async testConnection(connectionId: string): Promise<ConnectionProbeResult> {
    const started = Date.now()
    const record = await this.getConnectionRecord(connectionId)
    if (!record) {
      return { ok: false, durationMs: 0, error: 'Selected MQTT connection does not exist' }
    }

    return new Promise<ConnectionProbeResult>((resolve) => {
      let settled = false
      let client: MqttClient | null = null
      let hardTimer: ReturnType<typeof setTimeout> | null = null

      const finish = (result: ConnectionProbeResult) => {
        if (settled) return
        settled = true
        if (hardTimer) {
          clearTimeout(hardTimer)
          hardTimer = null
        }
        try {
          client?.end(true)
        } catch {
          // Ignore teardown errors on short-lived probe clients.
        }
        resolve(result)
      }

      hardTimer = setTimeout(() => {
        finish({
          ok: false,
          durationMs: Math.max(0, Date.now() - started),
          error: `Connection timed out after ${PROBE_TIMEOUT_MS}ms`,
        })
      }, PROBE_HARD_TIMEOUT_MS)

      try {
        const suffix = Math.random().toString(16).slice(2, 6)
        const connected = this.connectClient(record, {
          role: 'pub',
          taskKey: 'probe',
          clientIdSuffix: suffix,
          disableReconnect: true,
          connectTimeoutMs: PROBE_TIMEOUT_MS,
        })
        client = connected.client
        client.once('connect', () => {
          finish({ ok: true, durationMs: Math.max(0, Date.now() - started) })
        })
        client.once('error', (err) => {
          finish({
            ok: false,
            durationMs: Math.max(0, Date.now() - started),
            error: err instanceof Error ? err.message : String(err),
          })
        })
        client.once('close', () => {
          finish({
            ok: false,
            durationMs: Math.max(0, Date.now() - started),
            error: 'Connection closed before ACK',
          })
        })
      } catch (err) {
        finish({
          ok: false,
          durationMs: Math.max(0, Date.now() - started),
          error: err instanceof Error ? err.message : String(err),
        })
      }
    })
  }

  public async testConnections(connectionIds: string[]): Promise<Record<string, ConnectionProbeResult>> {
    const uniqueIds = Array.from(new Set(connectionIds.filter((id) => typeof id === 'string' && id.trim())))
    const results: Record<string, ConnectionProbeResult> = {}
    let cursor = 0

    const worker = async () => {
      while (cursor < uniqueIds.length) {
        const index = cursor++
        const id = uniqueIds[index]
        results[id] = await this.testConnection(id)
      }
    }

    const workers = Array.from({ length: Math.min(BATCH_PROBE_CONCURRENCY, uniqueIds.length) }, () => worker())
    await Promise.all(workers)
    return results
  }

  public async startProducer(taskId: string): Promise<ProducerRuntimeState> {
    const producerList = this.store.getProducers()
    this.cachedProducers = producerList
    const task = producerList.find((item) => item.id === taskId)
    if (!task) {
      throw new Error(`Producer task not found: ${taskId}`)
    }
    const previous = this.producers.get(taskId)
    if (previous) {
      if (previous.runtime.status !== 'error' || previous.client.connected || previous.client.reconnecting)
        return { ...previous.runtime }
      await this.stopProducer(taskId)
    }

    if (task.encryptionEnabled) {
      const err = validateMonitorPassphrase(task.encryptionKey)
      if (err) throw new Error(err)
    }

    const record = await this.getConnectionRecord(task.connectionId)
    if (!record) {
      throw new Error('Selected MQTT connection does not exist')
    }

    const concurrent = this.producers.get(taskId)
    if (concurrent) return { ...concurrent.runtime }
    const sessionSalt = task.encryptionEnabled ? generateMonitorSalt() : undefined
    const statusTopic = buildStatusTopic(task.topicPrefix, task.nodeId)
    const metricTopic = buildMetricTopic(task.topicPrefix, task.nodeId)
    const willPayload: MonitorStatusPayload = {
      schemaVersion: MONITOR_SCHEMA_VERSION,
      ts: Date.now(),
      nodeId: task.nodeId,
      status: 'offline',
      source: task.source,
    }
    const willWirePayload = encodeWirePayload(willPayload, task.encryptionEnabled, task.encryptionKey, sessionSalt)

    const { client } = this.connectClient(record, {
      role: 'pub',
      taskKey: task.id,
      will: {
        topic: statusTopic,
        payload: willWirePayload,
        qos: 1,
        retain: true,
      },
    })

    const runtime: ProducerRuntimeState = {
      taskId: task.id,
      status: 'connecting',
      publishedCount: 0,
      lastPublishedAt: null,
      lastError: null,
      lastPayload: null,
      lastWirePayload: null,
    }

    const collector = task.source === 'prometheus' ? new PrometheusCollector() : new LocalCollector()
    const runner: ProducerRunner = {
      task,
      client,
      timer: null,
      collector,
      inFlight: false,
      stopping: false,
      sessionSalt,
      runtime,
    }
    this.producers.set(task.id, runner)
    this.lastProducerRuntimes.set(task.id, runtime)
    this.dirtyProducers = true
    this.flushBroadcastNow()

    const runTick = async () => {
      if (runner.stopping || runner.inFlight || !runner.client.connected) return
      runner.inFlight = true
      try {
        const allToggles: ProducerMetricToggles = { ...DEFAULT_PRODUCER_METRIC_TOGGLES }
        const payload =
          runner.collector instanceof PrometheusCollector
            ? await runner.collector.collect({
                scrapeUrl: task.scrapeUrl!,
                nodeId: task.nodeId,
                intervalSec: task.intervalSec,
                toggles: allToggles,
              })
            : await runner.collector.collect({
                nodeId: task.nodeId,
                intervalSec: task.intervalSec,
                toggles: allToggles,
              })
        if (runner.stopping || !runner.client.connected) return
        const wirePayload = encodeWirePayload(payload, task.encryptionEnabled, task.encryptionKey, runner.sessionSalt)
        await publishOnce(runner.client, metricTopic, wirePayload, { qos: 0, retain: false })
        this.producerLogs.append(task.id, {
          id: this.nextLogId(),
          ts: payload.ts,
          topic: metricTopic,
          kind: 'metrics',
          qos: 0,
          retain: false,
          encrypted: Boolean(task.encryptionEnabled),
          status: 'success',
          bytes: Buffer.byteLength(wirePayload, 'utf8'),
          summary: formatMetricsLogSummary(payload),
          wirePayload,
          plainPayload: JSON.stringify(payload),
        })
        runner.runtime.publishedCount += 1
        runner.runtime.lastPublishedAt = payload.ts
        runner.runtime.lastPayload = payload
        runner.runtime.lastWirePayload = wirePayload
        runner.runtime.lastError = null
        runner.runtime.status = 'running'
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err)
        runner.runtime.lastError = errMsg
        this.producerLogs.append(task.id, {
          id: this.nextLogId(),
          ts: Date.now(),
          topic: metricTopic,
          kind: 'metrics',
          qos: 0,
          retain: false,
          encrypted: Boolean(task.encryptionEnabled),
          status: 'error',
          bytes: 0,
          summary: errMsg,
          wirePayload: '',
          plainPayload: '',
          error: errMsg,
        })
      } finally {
        runner.inFlight = false
        this.dirtyProducers = true
        if (runner.runtime.publishedCount === 1) {
          this.flushBroadcastNow()
        } else {
          this.scheduleBroadcast()
        }
      }
    }

    client.on('connect', () => {
      if (runner.stopping) return
      runner.runtime.status = 'running'
      runner.runtime.lastError = null
      const onlinePayload: MonitorStatusPayload = {
        schemaVersion: MONITOR_SCHEMA_VERSION,
        ts: Date.now(),
        nodeId: task.nodeId,
        status: 'online',
        source: task.source,
      }
      const onlineWire = encodeWirePayload(
        onlinePayload,
        task.encryptionEnabled,
        task.encryptionKey,
        runner.sessionSalt,
      )
      client.publish(statusTopic, onlineWire, { qos: 1, retain: true }, (err) => {
        this.producerLogs.append(task.id, {
          id: this.nextLogId(),
          ts: onlinePayload.ts,
          topic: statusTopic,
          kind: 'status',
          qos: 1,
          retain: true,
          encrypted: Boolean(task.encryptionEnabled),
          status: err ? 'error' : 'success',
          bytes: err ? 0 : Buffer.byteLength(onlineWire, 'utf8'),
          summary: err ? err.message : 'status: online',
          wirePayload: onlineWire,
          plainPayload: JSON.stringify(onlinePayload),
          ...(err ? { error: err.message } : {}),
        })
        if (err && !runner.stopping) {
          runner.runtime.lastError = err.message
          this.dirtyProducers = true
          this.flushBroadcastNow()
        }
      })
      if (!runner.timer) {
        runner.timer = setInterval(() => {
          runTick().catch(() => undefined)
        }, task.intervalSec * 1000)
      }
      runTick().catch(() => undefined)
      this.dirtyProducers = true
      this.flushBroadcastNow()
    })

    client.on('disconnect', (packet) => {
      if (runner.stopping) return
      const code = packet && typeof packet.reasonCode === 'number' ? packet.reasonCode : undefined
      runner.runtime.status = 'error'
      runner.runtime.lastError =
        code !== undefined ? `Broker disconnected (reason code ${code})` : 'Disconnected by broker'
      console.warn(`[Monitor] producer ${task.id} disconnected: ${runner.runtime.lastError}`)
      this.dirtyProducers = true
      this.flushBroadcastNow()
    })

    client.on('reconnect', () => {
      if (runner.stopping) return
      if (!runner.runtime.lastError) {
        runner.runtime.status = 'connecting'
      }
      this.dirtyProducers = true
      this.flushBroadcastNow()
    })

    client.on('offline', () => {
      if (runner.stopping) return
      if (!runner.runtime.lastError) {
        runner.runtime.status = 'connecting'
      }
      this.dirtyProducers = true
      this.flushBroadcastNow()
    })

    client.on('close', () => {
      if (runner.stopping) return
      if (!runner.client.connected && !runner.client.reconnecting && runner.runtime.status === 'connecting') {
        runner.runtime.status = 'error'
        runner.runtime.lastError = runner.runtime.lastError || 'Connection closed'
        this.dirtyProducers = true
        this.flushBroadcastNow()
      }
    })

    client.on('error', (err) => {
      if (runner.stopping) return
      runner.runtime.status = 'error'
      runner.runtime.lastError = err instanceof Error ? err.message : String(err)
      console.warn(`[Monitor] producer ${task.id} error: ${runner.runtime.lastError}`)
      this.dirtyProducers = true
      this.flushBroadcastNow()
    })

    await waitForInitialConnect(client, () => runner.stopping)
    return { ...runner.runtime }
  }

  public async stopProducer(taskId: string): Promise<ProducerRuntimeState> {
    const runner = this.producers.get(taskId)
    if (!runner) {
      const existing = this.lastProducerRuntimes.get(taskId) ?? createStoppedProducerRuntime(taskId)
      return { ...existing, status: 'stopped' }
    }
    runner.stopping = true
    if (runner.timer) {
      clearInterval(runner.timer)
      runner.timer = null
    }
    this.producers.delete(taskId)

    if (runner.client.connected) {
      const statusTopic = buildStatusTopic(runner.task.topicPrefix, runner.task.nodeId)
      const offlinePayload: MonitorStatusPayload = {
        schemaVersion: MONITOR_SCHEMA_VERSION,
        ts: Date.now(),
        nodeId: runner.task.nodeId,
        status: 'offline',
        source: runner.task.source,
      }
      const offlineWire = encodeWirePayload(
        offlinePayload,
        runner.task.encryptionEnabled,
        runner.task.encryptionKey,
        runner.sessionSalt,
      )
      const deadlineMs = 500
      // A successful publish resolves void. Tag it before racing the timeout.
      const result = await withTimeout(
        publishOnce(runner.client, statusTopic, offlineWire, { qos: 1, retain: true }).then(
          () => ({ ok: true as const }),
          (error: unknown) => ({ ok: false as const, error: error instanceof Error ? error.message : String(error) }),
        ),
        deadlineMs,
      )
      const failure = result?.ok ? undefined : (result?.error ?? `Offline publish timed out after ${deadlineMs} ms`)
      this.producerLogs.append(taskId, {
        id: this.nextLogId(),
        ts: offlinePayload.ts,
        topic: statusTopic,
        kind: 'status',
        qos: 1,
        retain: true,
        encrypted: Boolean(runner.task.encryptionEnabled),
        status: result?.ok ? 'success' : 'error',
        bytes: result?.ok ? Buffer.byteLength(offlineWire, 'utf8') : 0,
        summary: failure ?? 'status: offline',
        ...(failure !== undefined ? { error: failure } : {}),
        wirePayload: offlineWire,
        plainPayload: JSON.stringify(offlinePayload),
      })
    }
    await closeMqttClient(runner.client)
    if (runner.collector instanceof LocalCollector) {
      runner.collector.dispose()
    }

    runner.runtime.status = 'stopped'
    this.lastProducerRuntimes.set(taskId, { ...runner.runtime })
    this.dirtyProducers = true
    this.flushBroadcastNow()
    return { ...runner.runtime }
  }

  public getConsumerSourcesRuntime(): Record<string, ConsumerSourceRuntimeState> {
    const sources = this.getConsumerSourcesCached()
    const result: Record<string, ConsumerSourceRuntimeState> = {}
    for (const src of sources) {
      const active = this.sourceRunners.get(src.id)
      if (active) {
        result[src.id] = { ...active.runtime, enabled: src.enabled }
      } else {
        const last = this.lastSourceRuntimes.get(src.id)
        result[src.id] = last ? { ...last, enabled: src.enabled } : this.createStoppedSourceRuntime(src)
      }
    }
    for (const [id, active] of this.sourceRunners.entries()) {
      if (!result[id]) result[id] = { ...active.runtime }
    }
    return result
  }

  private createStoppedSourceRuntime(src: ConsumerSourceConfig): ConsumerSourceRuntimeState {
    const prev = this.lastSourceRuntimes.get(src.id)
    const connectionId = src.connectionId || prev?.connectionId || ''
    return {
      sourceId: src.id,
      connectionId,
      enabled: src.enabled,
      status: 'stopped',
      receivedCount: prev?.receivedCount ?? 0,
      ignoredCount: prev?.ignoredCount ?? 0,
      lastMessageAt: prev?.lastMessageAt ?? null,
      lastError: null,
      subscribedTopics: [],
    }
  }

  private ensureSourceSweepTimer(): void {
    if (this.sourceSweepTimer) return
    this.sourceSweepTimer = setInterval(() => {
      if (this.ringBuffer.refreshOnlineStates()) {
        this.dirtyNodes = true
        this.scheduleBroadcast()
      }
    }, STALE_SWEEP_INTERVAL_MS)
  }

  private stopSourceSweepTimerIfIdle(): void {
    if (this.sourceRunners.size === 0 && this.sourceSweepTimer) {
      clearInterval(this.sourceSweepTimer)
      this.sourceSweepTimer = null
    }
  }

  public recomputeAggregateRuntime(): ConsumerRuntimeState {
    const sources = this.getConsumerSourcesCached()
    const enabledSources = sources.filter((s) => s.enabled)
    const activeEntries: ConsumerSourceRuntimeState[] = []
    for (const src of enabledSources) {
      const runner = this.sourceRunners.get(src.id)
      if (runner) activeEntries.push(runner.runtime)
      else {
        const last = this.lastSourceRuntimes.get(src.id)
        if (last) activeEntries.push(last)
      }
    }
    // Include any active runners not in current enabled list (rare transient state).
    for (const runner of this.sourceRunners.values()) {
      if (!activeEntries.includes(runner.runtime)) activeEntries.push(runner.runtime)
    }

    const anyRunning = activeEntries.some((r) => r.status === 'running')
    const anyConnecting = activeEntries.some((r) => r.status === 'connecting')
    const anyError = activeEntries.some((r) => r.status === 'error')
    let status: ConsumerRuntimeState['status'] = 'stopped'
    if (anyRunning) status = 'running'
    else if (anyConnecting) status = 'connecting'
    else if (anyError) status = 'error'

    let receivedCount = 0
    let ignoredCount = 0
    let lastMessageAt: number | null = null
    let lastError: string | null = null
    const topicSet = new Set<string>()
    for (const r of activeEntries) {
      receivedCount += r.receivedCount
      ignoredCount += r.ignoredCount
      if (r.lastMessageAt !== null && (lastMessageAt === null || r.lastMessageAt > lastMessageAt)) {
        lastMessageAt = r.lastMessageAt
      }
      if (!lastError && r.lastError && r.status === 'error') lastError = r.lastError
      for (const t of r.subscribedTopics || []) topicSet.add(t)
    }

    this.consumerRuntime = {
      status,
      receivedCount,
      ignoredCount,
      lastMessageAt,
      lastError,
      subscribedTopics: Array.from(topicSet),
    }
    return this.consumerRuntime
  }

  public async saveConsumerSources(
    sources: ConsumerSourceConfig[],
    options?: { restartActive?: boolean },
  ): Promise<ConsumerSourceConfig[]> {
    const previous = this.store.getConsumerSources()
    const prevIds = new Set(previous.map((s) => s.id))
    const saved = this.store.saveConsumerSources(sources)
    this.cachedConsumerSources = saved
    this.dirtySourceConfigs = true
    const nextIds = new Set(saved.map((s) => s.id))
    for (const existingId of prevIds) {
      if (!nextIds.has(existingId)) {
        await this.stopConsumerSource(existingId)
        this.ringBuffer.clearBySource(existingId)
        this.markHistoryReset()
        this.unscopedSourceIds.delete(existingId)
        this.lastSourceRuntimes.delete(existingId)
      }
    }

    for (const next of saved) {
      const old = previous.find((s) => s.id === next.id)
      if (old && scopeChanged(old, next)) await this.resetSourceScope(next.id)
    }

    // Reprocess decryption settings for all sources.
    if (
      this.ringBuffer.reprocessWithKeyResolver((sourceId) => {
        if (!sourceId) return null
        const found = saved.find((s) => s.id === sourceId)
        if (!found) return null
        return { enabled: found.decryptEnabled === true, key: found.decryptKey || '' }
      }, decryptMonitorPayload)
    ) {
      this.markHistoryReset()
    }

    if (options?.restartActive !== false) {
      await this.reconcileRunningSources(saved)
    } else {
      this.dirtySources = true
      this.recomputeAggregateRuntime()
      this.flushBroadcastNow()
    }
    this.dirtyNodes = true
    this.flushBroadcastNow()
    return saved
  }

  public async upsertConsumerSource(
    source: ConsumerSourceConfig,
    options?: { restartIfRunning?: boolean },
  ): Promise<ConsumerSourceConfig[]> {
    const normalized = normalizeConsumerSource(source)
    if (!normalized.id || normalized.id.length > 64 || !/^[a-zA-Z0-9_-]+$/.test(normalized.id)) {
      normalized.id = `src-${Date.now().toString(36)}`
    }
    if (!normalized.connectionId) throw new Error('MQTT connection is required')
    if (normalized.subscribeTopics.length === 0) throw new Error('At least one subscribe topic is required')
    if (normalized.decryptEnabled && /\s/.test(normalized.decryptKey || '')) {
      throw new Error('Encryption key cannot contain spaces or whitespace')
    }

    const existingStored = this.store.getConsumerSources().find((s) => s.id === normalized.id)
    const isRunning = this.sourceRunners.has(normalized.id)
    // Preserve running state on edit: editing a stopped source keeps it stopped; editing a running source keeps it running.
    normalized.enabled = existingStored ? isRunning : normalized.enabled
    this.store.upsertConsumerSource(normalized)
    const saved = this.store.getConsumerSources()
    this.cachedConsumerSources = saved
    this.dirtySourceConfigs = true

    if (existingStored && scopeChanged(existingStored, normalized)) {
      await this.resetSourceScope(normalized.id)
      if (normalized.enabled && options?.restartIfRunning !== false) await this.startConsumerSource(normalized.id)
    } else if (normalized.enabled) {
      if (isRunning && options?.restartIfRunning !== false) {
        const runner = this.sourceRunners.get(normalized.id)!
        const needsReconnect =
          runner.config.connectionId !== normalized.connectionId ||
          JSON.stringify(runner.topics) !== JSON.stringify(normalized.subscribeTopics)
        if (needsReconnect) {
          await this.restartConsumerSource(normalized.id)
        } else {
          // Topic & broker unchanged: hot-apply label & decryption key without dropping the MQTT session.
          runner.config = normalized
          runner.label = normalized.label || runner.label
          this.dirtyNodes = true
        }
      } else if (!isRunning) {
        await this.startConsumerSource(normalized.id)
      }
    }
    if (this.reprocessSingleSource(normalized.id)) {
      this.markHistoryReset()
    }
    this.dirtySources = true
    this.dirtyNodes = true
    this.recomputeAggregateRuntime()
    this.flushBroadcastNow()
    return saved
  }

  private async resetSourceScope(id: string): Promise<void> {
    const unscoped = this.unscopedSourceIds.has(id)
    this.ringBuffer.clearBySource(unscoped ? undefined : id)
    this.markHistoryReset()
    this.dirtyNodes = true
    if (this.sourceRunners.has(id)) await this.stopConsumerSource(id)
    this.lastSourceRuntimes.delete(id)
  }

  private reprocessSingleSource(sourceId: string): boolean {
    return this.ringBuffer.reprocessWithKeyResolver((sid) => {
      if (sid !== sourceId) return null
      const src = this.getConsumerSourcesCached().find((s) => s.id === sourceId)
      if (!src) return null
      return { enabled: src.decryptEnabled === true, key: src.decryptKey || '' }
    }, decryptMonitorPayload)
  }

  public async deleteConsumerSource(sourceId: string): Promise<ConsumerSourceConfig[]> {
    await this.stopConsumerSource(sourceId)
    this.store.deleteConsumerSource(sourceId)
    const remaining = this.store.getConsumerSources()
    this.cachedConsumerSources = remaining
    this.dirtySourceConfigs = true
    this.ringBuffer.clearBySource(sourceId)
    this.markHistoryReset()
    this.lastSourceRuntimes.delete(sourceId)
    this.recomputeAggregateRuntime()
    this.dirtySources = true
    this.dirtyNodes = true
    this.flushBroadcastNow()
    return remaining
  }

  public async startConsumerSource(
    sourceId: string,
    override?: ConsumerSourceConfig,
  ): Promise<ConsumerSourceRuntimeState> {
    const stored = this.store.getConsumerSources().find((s) => s.id === sourceId)
    const rawConfig = override || stored
    if (!rawConfig) throw new Error(`Monitor source not found: ${sourceId}`)
    const source = normalizeConsumerSource({ ...rawConfig, enabled: true })
    if (!source.connectionId) throw new Error('MQTT connection is required')
    if (!source.subscribeTopics.length) throw new Error('At least one subscribe topic is required')
    if (source.decryptEnabled && /\s/.test(source.decryptKey || '')) {
      throw new Error('Encryption key cannot contain spaces or whitespace')
    }

    const existingRunner = this.sourceRunners.get(source.id)
    if (stored && scopeChanged(stored, source)) {
      await this.resetSourceScope(source.id)
    } else if (existingRunner) {
      await this.stopConsumerSource(source.id)
    }

    if (!stored || !stored.enabled || override) {
      this.store.upsertConsumerSource(source)
      this.cachedConsumerSources = null
      this.dirtySourceConfigs = true
    }

    const record = await this.getConnectionRecord(source.connectionId)
    if (!record) throw new Error('Selected MQTT connection does not exist')
    const label = source.label || (record.name ? `${record.name}@${record.host}` : source.connectionId)
    const topics = buildSubscribeTopics(source.subscribeTopics)

    const { client } = this.connectClient(record, {
      role: 'sub',
      taskKey: source.id,
    })

    const runtime: ConsumerSourceRuntimeState = {
      sourceId: source.id,
      connectionId: source.connectionId,
      enabled: source.enabled,
      status: 'connecting',
      receivedCount: 0,
      ignoredCount: 0,
      lastMessageAt: null,
      lastError: null,
      subscribedTopics: [],
    }
    const runner: SourceRunner = {
      sourceId: source.id,
      label,
      client,
      config: source,
      topics: source.subscribeTopics,
      runtime,
    }
    this.sourceRunners.set(source.id, runner)
    let subscriptionAttempt = 0
    this.lastSourceRuntimes.set(source.id, runtime)
    this.ensureSourceSweepTimer()
    this.dirtySources = true
    this.recomputeAggregateRuntime()
    this.flushBroadcastNow()

    client.on('connect', () => {
      if (this.sourceRunners.get(source.id) !== runner) return
      runner.runtime.status = 'connecting'
      runner.runtime.lastError = null
      runner.runtime.subscribedTopics = []
      const attempt = ++subscriptionAttempt
      client.subscribe(topics, { qos: 0 }, (err, granted) => {
        if (this.sourceRunners.get(source.id) !== runner || attempt !== subscriptionAttempt) return
        const accepted = new Set((granted ?? []).filter((g) => g.qos >= 0 && g.qos <= 2).map((g) => g.topic))
        const rejected = topics.filter((topic) => !accepted.has(topic))
        runner.runtime.subscribedTopics = topics.filter((topic) => accepted.has(topic))
        if (err || rejected.length) {
          runner.runtime.status = 'error'
          const lang =
            (global as typeof global & { sharedData?: { currentLang?: Language } }).sharedData?.currentLang ?? 'en'
          const text = monitorLabels.subscriptionDenied[lang] ?? monitorLabels.subscriptionDenied.en
          runner.runtime.lastError = err?.message ?? text.replace('{topics}', () => rejected.join(', '))
        } else {
          runner.runtime.status = 'running'
        }
        this.dirtySources = true
        this.recomputeAggregateRuntime()
        this.flushBroadcastNow()
      })
      this.dirtySources = true
      this.recomputeAggregateRuntime()
      this.flushBroadcastNow()
    })

    client.on('message', (topic, message) => {
      if (this.sourceRunners.get(source.id) !== runner) return
      this.handleSourceMessage(runner, topic, message)
    })

    const handleStatusError = (errMsg: string) => {
      if (this.sourceRunners.get(source.id) !== runner) return
      runner.runtime.status = 'error'
      runner.runtime.lastError = errMsg
      console.warn(`[Monitor] source ${source.id} error: ${errMsg}`)
      this.dirtySources = true
      this.recomputeAggregateRuntime()
      this.flushBroadcastNow()
    }

    client.on('disconnect', (packet) => {
      const code = packet && typeof packet.reasonCode === 'number' ? packet.reasonCode : undefined
      handleStatusError(code !== undefined ? `Broker disconnected (reason code ${code})` : 'Disconnected by broker')
    })
    client.on('error', (err) => {
      handleStatusError(err instanceof Error ? err.message : String(err))
    })
    client.on('reconnect', () => {
      if (this.sourceRunners.get(source.id) !== runner) return
      if (!runner.runtime.lastError) runner.runtime.status = 'connecting'
      this.dirtySources = true
      this.recomputeAggregateRuntime()
      this.flushBroadcastNow()
    })
    client.on('offline', () => {
      if (this.sourceRunners.get(source.id) !== runner) return
      if (!runner.runtime.lastError) runner.runtime.status = 'connecting'
      this.dirtySources = true
      this.recomputeAggregateRuntime()
      this.flushBroadcastNow()
    })
    client.on('close', () => {
      if (this.sourceRunners.get(source.id) !== runner) return
      subscriptionAttempt++
      runner.runtime.subscribedTopics = []
      if (!runner.client.connected && !runner.client.reconnecting && runner.runtime.status !== 'error') {
        runner.runtime.status = 'error'
        runner.runtime.lastError = runner.runtime.lastError || 'Connection closed'
      }
      this.dirtySources = true
      this.recomputeAggregateRuntime()
      this.flushBroadcastNow()
    })

    await waitForInitialConnect(client, () => this.sourceRunners.get(source.id) !== runner)
    return { ...runner.runtime }
  }

  public async restartConsumerSource(sourceId: string): Promise<ConsumerSourceRuntimeState> {
    await this.stopConsumerSource(sourceId)
    const stored = this.store.getConsumerSources().find((s) => s.id === sourceId)
    if (!stored || !stored.enabled) {
      return (
        this.lastSourceRuntimes.get(sourceId) ||
        this.createStoppedSourceRuntime(stored || ({ id: sourceId } as ConsumerSourceConfig))
      )
    }
    return this.startConsumerSource(sourceId)
  }

  public async stopConsumerSource(sourceId: string): Promise<ConsumerSourceRuntimeState> {
    const runner = this.sourceRunners.get(sourceId)
    const stored = this.store.getConsumerSources().find((s) => s.id === sourceId)
    if (runner) {
      this.sourceRunners.delete(sourceId)
      await closeMqttClient(runner.client)
      runner.runtime.status = 'stopped'
      this.lastSourceRuntimes.set(sourceId, { ...runner.runtime, subscribedTopics: [] })
    }
    this.stopSourceSweepTimerIfIdle()
    this.markHistoryReset()
    this.dirtySources = true
    const result =
      this.lastSourceRuntimes.get(sourceId) ||
      this.createStoppedSourceRuntime(stored || ({ id: sourceId } as ConsumerSourceConfig))
    this.recomputeAggregateRuntime()
    this.flushBroadcastNow()
    return { ...result }
  }

  public async startAllConsumerSources(sourceIds?: string[]): Promise<ConsumerRuntimeState> {
    // Starting/stopping the global monitor never mutates saved `enabled` preferences unless sourceIds is given.
    const allSources = this.store.getConsumerSources()
    this.cachedConsumerSources = allSources

    // Enable only the explicitly requested sources without mutating other sources' preferences.
    if (sourceIds) {
      const targetSet = new Set(sourceIds)
      let mutated = false
      for (const s of allSources) {
        if (targetSet.has(s.id)) {
          if (!s.enabled) {
            s.enabled = true
            this.store.upsertConsumerSource(s)
            mutated = true
          }
        }
      }
      if (mutated) {
        this.cachedConsumerSources = null
        this.dirtySourceConfigs = true
      }
    }

    const currentSources = this.getConsumerSourcesCached()
    const targetSet = sourceIds ? new Set(sourceIds) : null
    const toStop = Array.from(this.sourceRunners.keys()).filter((id) => {
      const src = currentSources.find((s) => s.id === id)
      if (targetSet) {
        // Subset start: never stop other running sources.
        return false
      }
      return !src || !src.enabled
    })
    await Promise.all(toStop.map((id) => this.stopConsumerSource(id)))

    const toStart = currentSources.filter(
      (s) => (targetSet ? targetSet.has(s.id) : s.enabled) && !this.sourceRunners.has(s.id),
    )
    const results = await Promise.allSettled(toStart.map((s) => this.startConsumerSource(s.id)))
    const errors = results
      .map((r, idx) => (r.status === 'rejected' ? `${toStart[idx].id}: ${r.reason?.message || r.reason}` : ''))
      .filter(Boolean)
    this.recomputeAggregateRuntime()
    if (errors.length && this.sourceRunners.size === 0) {
      throw new Error(errors.join('; '))
    } else if (errors.length) {
      this.consumerRuntime.lastError = errors.join('; ')
    }
    this.dirtySources = true
    this.flushBroadcastNow()
    return this.consumerRuntime
  }

  public async stopAllConsumerSources(sourceIds?: string[]): Promise<ConsumerRuntimeState> {
    if (sourceIds && sourceIds.length) {
      await Promise.all(sourceIds.map((id) => this.stopConsumerSource(id)))
      for (const id of sourceIds) {
        this.ringBuffer.clearBySource(id)
      }
      this.markHistoryReset()
      this.dirtyNodes = true
      const allSources = this.store.getConsumerSources()
      let mutated = false
      for (const s of allSources) {
        if (sourceIds.includes(s.id) && s.enabled) {
          s.enabled = false
          this.store.upsertConsumerSource(s)
          mutated = true
        }
      }
      if (mutated) {
        this.cachedConsumerSources = null
        this.dirtySourceConfigs = true
      }
      this.recomputeAggregateRuntime()
      this.dirtySources = true
      this.flushBroadcastNow()
      return this.consumerRuntime
    }
    // Stop running clients without overwriting each source's saved `enabled` preference,
    // so pressing "Start Monitor" later resumes the configured sources.
    const runningIds = Array.from(this.sourceRunners.keys())
    await Promise.all(runningIds.map((id) => this.stopConsumerSource(id)))
    for (const id of runningIds) {
      this.ringBuffer.clearBySource(id)
    }
    this.markHistoryReset()
    this.dirtyNodes = true
    this.stopSourceSweepTimerIfIdle()
    this.recomputeAggregateRuntime()
    this.dirtySources = true
    this.flushBroadcastNow()
    return this.consumerRuntime
  }

  private async reconcileRunningSources(saved: ConsumerSourceConfig[]): Promise<void> {
    const targetEnabledIds = new Set(saved.filter((s) => s.enabled).map((s) => s.id))
    const toStop: string[] = []
    for (const [id, runner] of this.sourceRunners.entries()) {
      const next = saved.find((s) => s.id === id)
      if (
        !targetEnabledIds.has(id) ||
        !next ||
        runner.config.connectionId !== next.connectionId ||
        JSON.stringify(runner.topics) !== JSON.stringify(next.subscribeTopics)
      ) {
        toStop.push(id)
      }
    }
    await Promise.all(toStop.map((id) => this.stopConsumerSource(id)))
    const toStart = saved.filter((s) => s.enabled && !this.sourceRunners.has(s.id))
    const results = await Promise.allSettled(toStart.map((s) => this.startConsumerSource(s.id)))
    const errors = results
      .map((r, i) => (r.status === 'rejected' ? `${toStart[i].id}: ${r.reason?.message || r.reason}` : ''))
      .filter(Boolean)
    this.recomputeAggregateRuntime()
    if (errors.length && this.sourceRunners.size === 0) {
      throw new Error(errors.join('; '))
    }
    if (errors.length) this.consumerRuntime.lastError = errors.join('; ')
    this.dirtySources = true
    this.dirtyNodes = true
    this.flushBroadcastNow()
  }

  private handleSourceMessage(runner: SourceRunner, topic: string, message: Buffer): void {
    const scopeSourceId = runner.unscoped || this.unscopedSourceIds.has(runner.sourceId) ? undefined : runner.sourceId
    const markIgnored = () => {
      runner.runtime.ignoredCount += 1
      this.dirtySources = true
      this.scheduleBroadcast()
    }
    if (message.length > MAX_MONITOR_FRAME_BYTES) {
      markIgnored()
      return
    }
    const rawPayload = message.toString('utf8')
    const parsedTopic = parseMonitorTopic(topic, runner.topics)
    if (!parsedTopic) {
      markIgnored()
      return
    }
    let json: unknown
    try {
      json = JSON.parse(rawPayload)
    } catch {
      markIgnored()
      return
    }
    const now = Date.now()

    if (isEncryptedMonitorEnvelope(json)) {
      const liveSource = this.getConsumerSourcesCached().find((s) => s.id === runner.sourceId)
      const decryptEnabled = liveSource ? liveSource.decryptEnabled === true : runner.config.decryptEnabled === true
      const key = liveSource ? liveSource.decryptKey || '' : runner.config.decryptKey || ''

      if (!decryptEnabled || !key) {
        this.recordLockedOrFailed(runner, scopeSourceId, parsedTopic, topic, rawPayload, 'locked', undefined, now)
        return
      }

      let decryptedStr: string | null = null
      let decryptedJson: unknown = null
      let lastErr = ''
      try {
        const attempt = decryptMonitorPayload(json, key)
        const parsed = JSON.parse(attempt)
        decryptedStr = attempt
        decryptedJson = parsed
      } catch (err) {
        lastErr = err instanceof Error ? err.message : String(err)
      }

      if (decryptedStr === null) {
        this.recordLockedOrFailed(
          runner,
          scopeSourceId,
          parsedTopic,
          topic,
          rawPayload,
          'failed',
          lastErr || 'Decryption failed',
          now,
        )
        return
      }

      const rawMeta = {
        encrypted: true,
        decryptState: 'decrypted' as const,
        rawPayload,
        decryptedPayload: decryptedStr,
      }
      if (parsedTopic.kind === 'metrics') {
        const metrics = validateMetricsPayload(decryptedJson)
        if (!metrics || metrics.nodeId !== parsedTopic.nodeId) {
          markIgnored()
          return
        }
        this.ringBuffer.recordMessage(
          parsedTopic.nodeId,
          {
            ts: metrics.ts,
            topic,
            kind: 'metrics',
            encrypted: true,
            decryptState: 'decrypted',
            rawPayload,
            decryptedPayload: decryptedStr,
          },
          scopeSourceId,
          runner.label,
          now,
        )
        this.ringBuffer.upsertMetrics(metrics, now, rawMeta, scopeSourceId, runner.label)
        const nodeKey = makeNodeKey(scopeSourceId, metrics.nodeId)
        this.queueHistoryDelta(nodeKey, this.ringBuffer.getLatestHistoryPointByKey(nodeKey))
      } else {
        const status = validateStatusPayload(decryptedJson)
        if (!status || status.nodeId !== parsedTopic.nodeId) {
          markIgnored()
          return
        }
        this.ringBuffer.recordMessage(
          parsedTopic.nodeId,
          {
            ts: status.ts,
            topic,
            kind: 'status',
            encrypted: true,
            decryptState: 'decrypted',
            rawPayload,
            decryptedPayload: decryptedStr,
          },
          scopeSourceId,
          runner.label,
          now,
        )
        this.ringBuffer.upsertStatus(status, now, rawMeta, scopeSourceId, runner.label)
      }
    } else {
      const rawMeta = {
        encrypted: false,
        decryptState: 'plaintext' as const,
        rawPayload,
        decryptedPayload: rawPayload,
      }
      if (parsedTopic.kind === 'metrics') {
        const metrics = validateMetricsPayload(json)
        if (!metrics || metrics.nodeId !== parsedTopic.nodeId) {
          markIgnored()
          return
        }
        this.ringBuffer.recordMessage(
          parsedTopic.nodeId,
          {
            ts: metrics.ts,
            topic,
            kind: 'metrics',
            encrypted: false,
            decryptState: 'plaintext',
            rawPayload,
            decryptedPayload: rawPayload,
          },
          scopeSourceId,
          runner.label,
          now,
        )
        this.ringBuffer.upsertMetrics(metrics, now, rawMeta, scopeSourceId, runner.label)
        const nodeKey = makeNodeKey(scopeSourceId, metrics.nodeId)
        this.queueHistoryDelta(nodeKey, this.ringBuffer.getLatestHistoryPointByKey(nodeKey))
      } else {
        const status = validateStatusPayload(json)
        if (!status || status.nodeId !== parsedTopic.nodeId) {
          markIgnored()
          return
        }
        this.ringBuffer.recordMessage(
          parsedTopic.nodeId,
          {
            ts: status.ts,
            topic,
            kind: 'status',
            encrypted: false,
            decryptState: 'plaintext',
            rawPayload,
            decryptedPayload: rawPayload,
          },
          scopeSourceId,
          runner.label,
          now,
        )
        this.ringBuffer.upsertStatus(status, now, rawMeta, scopeSourceId, runner.label)
      }
    }

    runner.runtime.receivedCount += 1
    runner.runtime.lastMessageAt = now
    this.dirtySources = true
    this.dirtyNodes = true
    if (runner.runtime.receivedCount === 1) {
      this.flushBroadcastNow()
    } else {
      this.scheduleBroadcast()
    }
  }

  private recordLockedOrFailed(
    runner: SourceRunner,
    scopeSourceId: string | undefined,
    parsedTopic: { nodeId: string; kind: 'metrics' | 'status' },
    topic: string,
    rawPayload: string,
    decryptState: 'locked' | 'failed',
    errMsg: string | undefined,
    now: number,
  ): void {
    this.ringBuffer.recordMessage(
      parsedTopic.nodeId,
      {
        ts: now,
        topic,
        kind: parsedTopic.kind,
        encrypted: true,
        decryptState,
        rawPayload,
        ...(errMsg ? { decryptError: errMsg } : {}),
      },
      scopeSourceId,
      runner.label,
      now,
    )
    this.ringBuffer.upsertEncryptedState(
      parsedTopic.nodeId,
      rawPayload,
      decryptState,
      errMsg,
      now,
      scopeSourceId,
      runner.label,
    )
    this.markHistoryReset()
    runner.runtime.receivedCount += 1
    runner.runtime.lastMessageAt = now
    this.dirtySources = true
    this.dirtyNodes = true
    if (runner.runtime.receivedCount === 1) {
      this.flushBroadcastNow()
    } else {
      this.scheduleBroadcast()
    }
  }

  public async startConsumer(override?: Partial<ConsumerConfig>): Promise<ConsumerRuntimeState> {
    if (override) {
      this.store.saveConsumerConfig(override)
    }
    const config = this.store.getConsumerConfig()
    if (!config.connectionId) {
      throw new Error('MQTT connection is required')
    }
    const filters =
      config.subscribeTopics !== undefined
        ? normalizeCustomTopicList(config.subscribeTopics)
        : normalizeConsumerTopicFilters(config.topicPrefix)
    if (filters.length === 0) {
      throw new Error('At least one subscribe topic is required')
    }

    // Stop all source runners so single-source legacy semantics hold for callers of startConsumer.
    await this.stopAllConsumerSources()

    // Reuse persisted source with same id 'legacy' so it is tracked in the unified engine.
    const legacySource = normalizeConsumerSource({
      id: 'legacy',
      connectionId: config.connectionId,
      subscribeTopics: filters,
      customTopics: config.customTopics || [],
      decryptEnabled: config.decryptEnabled === true,
      decryptKey: config.decryptKey || '',
      enabled: true,
    })
    this.ringBuffer.clearBySource(undefined)
    this.markHistoryReset()
    this.store.upsertConsumerSource(legacySource)
    this.cachedConsumerSources = null
    this.dirtySourceConfigs = true
    this.unscopedSourceIds.add('legacy')
    await this.startConsumerSource('legacy')
    return this.recomputeAggregateRuntime()
  }

  public async stopConsumer(): Promise<ConsumerRuntimeState> {
    await this.stopAllConsumerSources()
    this.ringBuffer.clearBySource(undefined)
    this.markHistoryReset()
    this.store.deleteConsumerSource('legacy')
    this.cachedConsumerSources = null
    this.dirtySourceConfigs = true
    this.unscopedSourceIds.delete('legacy')
    this.recomputeAggregateRuntime()
    this.dirtySources = true
    this.flushBroadcastNow()
    return { ...this.consumerRuntime }
  }

  public async testCollector(
    input: TestCollectorInput,
  ): Promise<{ payload: MonitorMetricsPayload; wirePayload: string; durationMs: number }> {
    const started = Date.now()
    if (input.encryptionEnabled) {
      const err = validateMonitorPassphrase(input.encryptionKey)
      if (err) throw new Error(err)
    }
    const toggles: ProducerMetricToggles = { ...DEFAULT_PRODUCER_METRIC_TOGGLES }
    let payload: MonitorMetricsPayload
    if (input.source === 'prometheus') {
      if (!input.scrapeUrl) throw new Error('Scrape URL is required')
      const collector = new PrometheusCollector()
      payload = await collector.collect({
        scrapeUrl: input.scrapeUrl,
        nodeId: input.nodeId || 'test-node',
        intervalSec: input.intervalSec,
        toggles,
      })
    } else {
      const collector = new LocalCollector()
      try {
        payload = await collector.collect({
          nodeId: input.nodeId || 'local-node',
          intervalSec: input.intervalSec,
          toggles,
        })
      } finally {
        collector.dispose()
      }
    }
    const wirePayload = encodeWirePayload(payload, input.encryptionEnabled, input.encryptionKey)
    return { payload, wirePayload, durationMs: Math.max(0, Date.now() - started) }
  }

  public async cleanup(): Promise<void> {
    if (this.broadcastTimer) {
      clearTimeout(this.broadcastTimer)
      this.broadcastTimer = null
    }
    for (const id of Array.from(this.subscribers.keys())) {
      this.removeSubscriber(id)
    }
    const producerIds = Array.from(this.producers.keys())
    const tasks: Promise<unknown>[] = producerIds.map((id) => this.stopProducer(id))
    tasks.push(this.stopAllConsumerSources())
    this.stopSourceSweepTimerIfIdle()
    await withTimeout(Promise.allSettled(tasks), CLEANUP_TIMEOUT_MS)
  }

  private scheduleBroadcast() {
    if (this.broadcastTimer) return
    this.broadcastTimer = setTimeout(() => {
      this.broadcastTimer = null
      this.flushBroadcast()
    }, UPDATE_THROTTLE_MS)
  }

  private flushBroadcastNow() {
    if (this.broadcastTimer) {
      clearTimeout(this.broadcastTimer)
      this.broadcastTimer = null
    }
    this.flushBroadcast()
  }

  private flushBroadcast() {
    if (
      !this.dirtySources &&
      !this.dirtySourceConfigs &&
      !this.dirtyProducers &&
      !this.dirtyNodes &&
      !this.dirtyHistoryReset
    )
      return
    if (this.subscribers.size === 0) {
      this.dirtySources = false
      this.dirtySourceConfigs = false
      this.dirtyProducers = false
      this.dirtyNodes = false
      this.dirtyHistoryReset = false
      this.pendingHistoryDeltas.clear()
      return
    }
    const payload: MonitorUpdateEvent = {}
    if (this.dirtySources || this.dirtySourceConfigs) {
      this.recomputeAggregateRuntime()
      payload.consumerRuntime = { ...this.consumerRuntime }
      payload.consumerSourcesRuntime = this.getConsumerSourcesRuntime()
      if (this.dirtySourceConfigs) {
        payload.consumerSources = this.getConsumerSourcesCached()
      }
      this.dirtySources = false
      this.dirtySourceConfigs = false
    }
    if (this.dirtyProducers) {
      const runtimes: Record<string, ProducerRuntimeState> = {}
      for (const task of this.getProducersCached()) {
        const active = this.producers.get(task.id)
        runtimes[task.id] = active
          ? { ...active.runtime }
          : (this.lastProducerRuntimes.get(task.id) ?? createStoppedProducerRuntime(task.id))
      }
      payload.producerRuntimes = runtimes
      this.dirtyProducers = false
    }
    if (this.dirtyNodes) {
      payload.nodes = this.ringBuffer.getSnapshots().map(compactNodeSnapshot)
      this.dirtyNodes = false
    }
    if (this.dirtyHistoryReset) {
      payload.historyReset = true
      this.dirtyHistoryReset = false
      this.pendingHistoryDeltas.clear()
    } else if (this.pendingHistoryDeltas.size > 0) {
      payload.historyDeltas = Object.fromEntries(this.pendingHistoryDeltas)
      this.pendingHistoryDeltas.clear()
    }

    for (const entry of Array.from(this.subscribers.values())) {
      try {
        if (entry.webContents.isDestroyed()) {
          this.removeSubscriber(entry.webContents.id)
          continue
        }
        const owner =
          typeof BrowserWindow?.fromWebContents === 'function' ? BrowserWindow.fromWebContents(entry.webContents) : null
        if (owner && !owner.isDestroyed() && !owner.isVisible()) continue
        entry.webContents.send('monitor:update', payload)
      } catch {
        // Window closed between check and send.
      }
    }
  }
}

export const monitorManager = new MonitorManager()
