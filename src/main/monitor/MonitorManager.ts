import { BrowserWindow } from 'electron'
import type { MqttClient } from 'mqtt'
import useServices from '@/database/useServices'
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
  normalizeConsumerTopicFilters,
  normalizeCustomTopicList,
  parseMonitorTopic,
  validateMetricsPayload,
  validateStatusPayload,
} from '@/utils/monitorProtocol'
import { MonitorStore } from './MonitorStore'
import { MonitorRingBuffer } from './MonitorRingBuffer'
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

interface ConsumerRunner {
  client: MqttClient
  config: ConsumerConfig
  runtime: ConsumerRuntimeState
  sweepTimer: ReturnType<typeof setInterval> | null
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

const closeMqttClient = (client: MqttClient): Promise<void> =>
  new Promise((resolve) => {
    let done = false
    const finish = () => {
      if (done) return
      done = true
      resolve()
    }
    const timer = setTimeout(() => {
      try {
        client.end(true, finish)
      } catch {
        finish()
      }
    }, 600)
    try {
      client.end(false, () => {
        clearTimeout(timer)
        finish()
      })
    } catch {
      clearTimeout(timer)
      finish()
    }
  })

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
  private consumer: ConsumerRunner | null = null
  private consumerRuntime: ConsumerRuntimeState = createStoppedConsumerRuntime()
  private broadcastTimer: ReturnType<typeof setTimeout> | null = null
  private dirtyConsumer = false
  private dirtyProducers = false
  private dirtyNodes = false

  constructor(store?: MonitorStore, ringBuffer?: MonitorRingBuffer, producerLogs?: ProducerLogBuffer) {
    this.store = store ?? new MonitorStore()
    this.ringBuffer = ringBuffer ?? new MonitorRingBuffer()
    this.producerLogs = producerLogs ?? new ProducerLogBuffer()
  }

  public getState(): MonitorStatePayload {
    const producerList = this.store.getProducers()
    const producerRuntimes: Record<string, ProducerRuntimeState> = {}
    for (const task of producerList) {
      const active = this.producers.get(task.id)
      producerRuntimes[task.id] = active
        ? { ...active.runtime }
        : (this.lastProducerRuntimes.get(task.id) ?? createStoppedProducerRuntime(task.id))
    }
    return {
      consumerConfig: this.store.getConsumerConfig(),
      consumerRuntime: { ...this.consumerRuntime },
      producers: producerList,
      producerRuntimes,
      nodes: this.ringBuffer.getSnapshots(),
    }
  }

  public getNodeHistory(nodeId: string, windowMinutes?: MonitorWindowMinutes): NodeHistoryPoint[] {
    const minutes = windowMinutes ?? this.store.getConsumerConfig().windowMinutes
    return this.ringBuffer.getHistory(nodeId, minutes)
  }

  public getNodeMessages(nodeId: string): NodeRawMessage[] {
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
    if (changed) {
      this.dirtyNodes = true
      this.scheduleBroadcast()
    }
    return saved
  }

  public async saveProducerTask(task: ProducerTaskConfig): Promise<ProducerTaskConfig> {
    const wasRunning = this.producers.has(task.id)
    const saved = this.store.saveProducer(task)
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
    this.dirtyProducers = true
    this.scheduleBroadcast()
    return deleted
  }

  public async testConnection(connectionId: string): Promise<ConnectionProbeResult> {
    const started = Date.now()
    const { connectionService } = useServices()
    const record = await connectionService.get(connectionId, { remember: false })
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
        const connected = connectMonitorClient(record, {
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
    const task = this.store.getProducers().find((item) => item.id === taskId)
    if (!task) {
      throw new Error(`Producer task not found: ${taskId}`)
    }
    if (this.producers.has(taskId)) {
      return { ...this.producers.get(taskId)!.runtime }
    }

    if (task.encryptionEnabled) {
      const err = validateMonitorPassphrase(task.encryptionKey)
      if (err) throw new Error(err)
    }

    const { connectionService } = useServices()
    const record = await connectionService.get(task.connectionId, { remember: false })
    if (!record) {
      throw new Error('Selected MQTT connection does not exist')
    }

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

    const { client } = connectMonitorClient(record, {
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
        const allToggles: ProducerMetricToggles = { cpu: true, memory: true, disks: true, network: true }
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
      await withTimeout(publishOnce(runner.client, statusTopic, offlineWire, { qos: 1, retain: true }), 500)
      this.producerLogs.append(taskId, {
        id: this.nextLogId(),
        ts: offlinePayload.ts,
        topic: statusTopic,
        kind: 'status',
        qos: 1,
        retain: true,
        encrypted: Boolean(runner.task.encryptionEnabled),
        status: 'success',
        bytes: Buffer.byteLength(offlineWire, 'utf8'),
        summary: 'status: offline',
        wirePayload: offlineWire,
        plainPayload: JSON.stringify(offlinePayload),
      })
    }
    await closeMqttClient(runner.client)

    runner.runtime.status = 'stopped'
    this.lastProducerRuntimes.set(taskId, { ...runner.runtime })
    this.dirtyProducers = true
    this.flushBroadcastNow()
    return { ...runner.runtime }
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
    if (this.consumer) {
      await this.stopConsumer()
    }

    const { connectionService } = useServices()
    const record = await connectionService.get(config.connectionId, { remember: false })
    if (!record) {
      throw new Error('Selected MQTT connection does not exist')
    }

    const topics = buildSubscribeTopics(filters)
    const { client } = connectMonitorClient(record, {
      role: 'sub',
      taskKey: config.connectionId,
    })

    const runtime: ConsumerRuntimeState = {
      status: 'connecting',
      receivedCount: 0,
      ignoredCount: 0,
      lastMessageAt: null,
      lastError: null,
      subscribedTopics: topics,
    }
    this.consumerRuntime = runtime
    const runner: ConsumerRunner = {
      client,
      config: { ...config, topicPrefix: filters[0], subscribeTopics: filters },
      runtime,
      sweepTimer: setInterval(() => {
        if (this.ringBuffer.refreshOnlineStates()) {
          this.dirtyNodes = true
          this.scheduleBroadcast()
        }
      }, STALE_SWEEP_INTERVAL_MS),
    }
    this.consumer = runner
    this.dirtyConsumer = true
    this.flushBroadcastNow()

    client.on('connect', () => {
      if (this.consumer !== runner) return
      runner.runtime.status = 'running'
      runner.runtime.lastError = null
      client.subscribe(topics, { qos: 0 }, (err) => {
        if (this.consumer !== runner) return
        if (err) {
          runner.runtime.status = 'error'
          runner.runtime.lastError = err.message
        }
        this.dirtyConsumer = true
        this.flushBroadcastNow()
      })
      this.dirtyConsumer = true
      this.flushBroadcastNow()
    })

    client.on('message', (topic, message) => {
      if (this.consumer !== runner) return
      const markIgnored = () => {
        runner.runtime.ignoredCount += 1
        this.dirtyConsumer = true
        this.scheduleBroadcast()
      }
      const parsedTopic = parseMonitorTopic(topic, runner.config.subscribeTopics)
      if (!parsedTopic) {
        markIgnored()
        return
      }
      const rawPayload = message.toString('utf8')
      let json: unknown
      try {
        json = JSON.parse(rawPayload)
      } catch {
        markIgnored()
        return
      }
      const now = Date.now()

      if (isEncryptedMonitorEnvelope(json)) {
        const liveConfig = this.store.getConsumerConfig()
        if (!liveConfig.decryptEnabled) {
          this.ringBuffer.recordMessage(parsedTopic.nodeId, {
            ts: now,
            topic,
            kind: parsedTopic.kind,
            encrypted: true,
            decryptState: 'locked',
            rawPayload,
          })
          this.ringBuffer.upsertEncryptedState(parsedTopic.nodeId, rawPayload, 'locked', undefined, now)
          runner.runtime.receivedCount += 1
          runner.runtime.lastMessageAt = now
          this.dirtyConsumer = true
          this.dirtyNodes = true
          if (runner.runtime.receivedCount === 1) {
            this.flushBroadcastNow()
          } else {
            this.scheduleBroadcast()
          }
          return
        }

        let decryptedStr: string
        let decryptedJson: unknown
        try {
          decryptedStr = decryptMonitorPayload(json, liveConfig.decryptKey || '')
          decryptedJson = JSON.parse(decryptedStr)
        } catch (err) {
          const errMsg = err instanceof Error ? err.message : String(err)
          this.ringBuffer.recordMessage(parsedTopic.nodeId, {
            ts: now,
            topic,
            kind: parsedTopic.kind,
            encrypted: true,
            decryptState: 'failed',
            rawPayload,
            decryptError: errMsg,
          })
          this.ringBuffer.upsertEncryptedState(parsedTopic.nodeId, rawPayload, 'failed', errMsg, now)
          runner.runtime.receivedCount += 1
          runner.runtime.lastMessageAt = now
          this.dirtyConsumer = true
          this.dirtyNodes = true
          if (runner.runtime.receivedCount === 1) {
            this.flushBroadcastNow()
          } else {
            this.scheduleBroadcast()
          }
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
          if (!metrics) {
            markIgnored()
            return
          }
          this.ringBuffer.recordMessage(parsedTopic.nodeId, {
            ts: metrics.ts,
            topic,
            kind: 'metrics',
            encrypted: true,
            decryptState: 'decrypted',
            rawPayload,
            decryptedPayload: decryptedStr,
          })
          this.ringBuffer.upsertMetrics(metrics, now, rawMeta)
        } else {
          const status = validateStatusPayload(decryptedJson)
          if (!status) {
            markIgnored()
            return
          }
          this.ringBuffer.recordMessage(parsedTopic.nodeId, {
            ts: status.ts,
            topic,
            kind: 'status',
            encrypted: true,
            decryptState: 'decrypted',
            rawPayload,
            decryptedPayload: decryptedStr,
          })
          this.ringBuffer.upsertStatus(status, now, rawMeta)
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
          if (!metrics) {
            markIgnored()
            return
          }
          this.ringBuffer.recordMessage(parsedTopic.nodeId, {
            ts: metrics.ts,
            topic,
            kind: 'metrics',
            encrypted: false,
            decryptState: 'plaintext',
            rawPayload,
            decryptedPayload: rawPayload,
          })
          this.ringBuffer.upsertMetrics(metrics, now, rawMeta)
        } else {
          const status = validateStatusPayload(json)
          if (!status) {
            markIgnored()
            return
          }
          this.ringBuffer.recordMessage(parsedTopic.nodeId, {
            ts: status.ts,
            topic,
            kind: 'status',
            encrypted: false,
            decryptState: 'plaintext',
            rawPayload,
            decryptedPayload: rawPayload,
          })
          this.ringBuffer.upsertStatus(status, now, rawMeta)
        }
      }

      runner.runtime.receivedCount += 1
      runner.runtime.lastMessageAt = now
      this.dirtyConsumer = true
      this.dirtyNodes = true
      if (runner.runtime.receivedCount === 1) {
        this.flushBroadcastNow()
      } else {
        this.scheduleBroadcast()
      }
    })

    client.on('disconnect', (packet) => {
      if (this.consumer !== runner) return
      const code = packet && typeof packet.reasonCode === 'number' ? packet.reasonCode : undefined
      runner.runtime.status = 'error'
      runner.runtime.lastError =
        code !== undefined ? `Broker disconnected (reason code ${code})` : 'Disconnected by broker'
      console.warn(`[Monitor] consumer disconnected: ${runner.runtime.lastError}`)
      this.dirtyConsumer = true
      this.flushBroadcastNow()
    })

    client.on('reconnect', () => {
      if (this.consumer !== runner) return
      if (!runner.runtime.lastError) {
        runner.runtime.status = 'connecting'
      }
      this.dirtyConsumer = true
      this.flushBroadcastNow()
    })

    client.on('offline', () => {
      if (this.consumer !== runner) return
      if (!runner.runtime.lastError) {
        runner.runtime.status = 'connecting'
      }
      this.dirtyConsumer = true
      this.flushBroadcastNow()
    })

    client.on('close', () => {
      if (this.consumer !== runner) return
      if (!runner.client.connected && !runner.client.reconnecting && runner.runtime.status === 'connecting') {
        runner.runtime.status = 'error'
        runner.runtime.lastError = runner.runtime.lastError || 'Connection closed'
        this.dirtyConsumer = true
        this.flushBroadcastNow()
      }
    })

    client.on('error', (err) => {
      if (this.consumer !== runner) return
      runner.runtime.status = 'error'
      runner.runtime.lastError = err instanceof Error ? err.message : String(err)
      console.warn(`[Monitor] consumer error: ${runner.runtime.lastError}`)
      this.dirtyConsumer = true
      this.flushBroadcastNow()
    })

    await waitForInitialConnect(client, () => this.consumer !== runner)
    return { ...runner.runtime }
  }

  public async stopConsumer(): Promise<ConsumerRuntimeState> {
    const runner = this.consumer
    this.consumer = null
    if (runner?.sweepTimer) {
      clearInterval(runner.sweepTimer)
      runner.sweepTimer = null
    }
    if (runner) {
      await closeMqttClient(runner.client)
      runner.runtime.status = 'stopped'
      this.consumerRuntime = { ...runner.runtime, subscribedTopics: [] }
    } else {
      this.consumerRuntime = createStoppedConsumerRuntime()
    }
    this.dirtyConsumer = true
    this.flushBroadcastNow()
    return { ...this.consumerRuntime }
  }

  public clearNodes(onlyOffline = false): NodeSnapshot[] {
    this.ringBuffer.clear(onlyOffline)
    this.dirtyNodes = true
    this.scheduleBroadcast()
    return this.ringBuffer.getSnapshots()
  }

  public async testCollector(
    input: TestCollectorInput,
  ): Promise<{ payload: MonitorMetricsPayload; wirePayload: string; durationMs: number }> {
    const started = Date.now()
    if (input.encryptionEnabled) {
      const err = validateMonitorPassphrase(input.encryptionKey)
      if (err) throw new Error(err)
    }
    const toggles: ProducerMetricToggles = {
      cpu: true,
      memory: true,
      disks: true,
      network: true,
    }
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
      payload = await collector.collect({
        nodeId: input.nodeId || 'local-node',
        intervalSec: input.intervalSec,
        toggles,
      })
    }
    const wirePayload = encodeWirePayload(payload, input.encryptionEnabled, input.encryptionKey)
    return { payload, wirePayload, durationMs: Math.max(0, Date.now() - started) }
  }

  public async cleanup(): Promise<void> {
    if (this.broadcastTimer) {
      clearTimeout(this.broadcastTimer)
      this.broadcastTimer = null
    }
    const producerIds = Array.from(this.producers.keys())
    const tasks: Promise<unknown>[] = producerIds.map((id) => this.stopProducer(id))
    if (this.consumer) {
      tasks.push(this.stopConsumer())
    }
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
    if (!this.dirtyConsumer && !this.dirtyProducers && !this.dirtyNodes) return
    const payload: MonitorUpdateEvent = {}
    if (this.dirtyConsumer) {
      payload.consumerRuntime = { ...this.consumerRuntime }
      this.dirtyConsumer = false
    }
    if (this.dirtyProducers) {
      const runtimes: Record<string, ProducerRuntimeState> = {}
      for (const task of this.store.getProducers()) {
        const active = this.producers.get(task.id)
        runtimes[task.id] = active
          ? { ...active.runtime }
          : (this.lastProducerRuntimes.get(task.id) ?? createStoppedProducerRuntime(task.id))
      }
      payload.producerRuntimes = runtimes
      this.dirtyProducers = false
    }
    if (this.dirtyNodes) {
      payload.nodes = this.ringBuffer.getSnapshots()
      this.dirtyNodes = false
    }

    if (typeof BrowserWindow?.getAllWindows !== 'function') return
    for (const win of BrowserWindow.getAllWindows()) {
      try {
        if (!win.isDestroyed() && win.isVisible()) {
          win.webContents.send('monitor:update', payload)
        }
      } catch {
        // Window closed between check and send.
      }
    }
  }
}

export const monitorManager = new MonitorManager()
