import Store from 'electron-store'
import { encryptAPIKey, decryptAPIKey } from '@/utils/apiKey'
import { validateMonitorPassphrase } from '@/utils/monitorCrypto'
import {
  ConsumerConfig,
  ConsumerSourceConfig,
  DEFAULT_INTERVAL_SEC,
  DEFAULT_MONITOR_TOPIC_PREFIX,
  DEFAULT_THRESHOLDS,
  MAX_INTERVAL_SEC,
  MIN_INTERVAL_SEC,
  MonitorThresholds,
  MonitorWindowMinutes,
  ProducerTaskConfig,
  getDefaultConsumerConfig,
  getDefaultConsumerSources,
  normalizeConsumerSource,
  normalizeConsumerTopicFilters,
  normalizeCustomTopicList,
  normalizeTopicPrefix,
  sanitizeNodeId,
} from '@/utils/monitorProtocol'

export interface KeyValueStore {
  get: <T = unknown>(key: string, defaultValue?: T) => T
  set: (key: string, value: unknown) => void
}

export interface SecretCodec {
  encrypt: (plain: string) => string
  decrypt: (cipher: string) => string
}

interface StoredConsumerConfig extends Omit<ConsumerConfig, 'decryptKey'> {
  decryptKeyEnc?: string
}

interface StoredProducerTaskConfig extends Omit<ProducerTaskConfig, 'encryptionKey'> {
  encryptionKeyEnc?: string
}

interface StoredConsumerSourceConfig extends Omit<ConsumerSourceConfig, 'decryptKey'> {
  decryptKeyEnc?: string
}

const CONSUMER_KEY = 'monitor.consumer'
const CONSUMER_SOURCES_KEY = 'monitor.consumerSources'
const WINDOW_DEFAULT_MIGRATED_KEY = 'monitor.windowDefault1mMigrated'
const GLOBAL_CUSTOM_TOPICS_MIGRATED_KEY = 'monitor.globalCustomTopicsMigrated'
const PRODUCERS_KEY = 'monitor.producers'

const defaultSecretCodec: SecretCodec = {
  encrypt: (plain: string) => {
    if (!plain) return ''
    try {
      return encryptAPIKey(plain)
    } catch {
      return plain
    }
  },
  decrypt: (cipher: string) => {
    if (!cipher) return ''
    try {
      return decryptAPIKey(cipher)
    } catch {
      return ''
    }
  },
}

const clampPercentThreshold = (value: unknown, fallback: number): number => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(100, Math.max(1, Math.round(value)))
}

const normalizeWindowMinutes = (value: unknown): MonitorWindowMinutes => {
  if (value === 0 || value === 1 || value === 5 || value === 15 || value === 60) return value
  return 1
}

const normalizeThresholds = (raw?: Partial<MonitorThresholds>): MonitorThresholds => {
  const cpuWarn = clampPercentThreshold(raw?.cpuWarn, DEFAULT_THRESHOLDS.cpuWarn)
  const cpuDanger = Math.max(cpuWarn, clampPercentThreshold(raw?.cpuDanger, DEFAULT_THRESHOLDS.cpuDanger))
  const memWarn = clampPercentThreshold(raw?.memWarn, DEFAULT_THRESHOLDS.memWarn)
  const memDanger = Math.max(memWarn, clampPercentThreshold(raw?.memDanger, DEFAULT_THRESHOLDS.memDanger))
  const diskWarn = clampPercentThreshold(raw?.diskWarn, DEFAULT_THRESHOLDS.diskWarn)
  const diskDanger = Math.max(diskWarn, clampPercentThreshold(raw?.diskDanger, DEFAULT_THRESHOLDS.diskDanger))
  return { cpuWarn, cpuDanger, memWarn, memDanger, diskWarn, diskDanger }
}

const normalizeProducer = (task: ProducerTaskConfig): ProducerTaskConfig => {
  const interval =
    typeof task.intervalSec === 'number' && Number.isFinite(task.intervalSec)
      ? Math.min(MAX_INTERVAL_SEC, Math.max(MIN_INTERVAL_SEC, Math.round(task.intervalSec)))
      : DEFAULT_INTERVAL_SEC
  const safePrefix = (() => {
    try {
      return normalizeTopicPrefix(task.topicPrefix)
    } catch {
      return DEFAULT_MONITOR_TOPIC_PREFIX
    }
  })()
  const encryptionEnabled = task.encryptionEnabled === true
  const encryptionKey = typeof task.encryptionKey === 'string' ? task.encryptionKey : ''
  return {
    id: String(task.id).trim(),
    name: String(task.name || '').trim() || sanitizeNodeId(task.nodeId) || 'Monitor Task',
    source: task.source === 'prometheus' ? 'prometheus' : 'local',
    connectionId: String(task.connectionId || '').trim(),
    topicPrefix: safePrefix,
    nodeId: sanitizeNodeId(task.nodeId),
    intervalSec: interval,
    ...(task.source === 'prometheus' && task.scrapeUrl ? { scrapeUrl: String(task.scrapeUrl).trim() } : {}),
    encryptionEnabled,
    ...(encryptionEnabled || encryptionKey ? { encryptionKey } : {}),
    metrics: {
      cpu: true,
      memory: true,
      disks: true,
      network: true,
      gpus: true,
    },
  }
}

/**
 * Persists Node Monitor settings under `monitor.*` in electron-store.
 * Stores only `connectionId` references (no broker passwords) and encrypts
 * monitor payload passphrases at rest via `SecretCodec` (`safeStorage`).
 */
export class MonitorStore {
  private store: KeyValueStore
  private codec: SecretCodec

  constructor(store?: KeyValueStore, codec?: SecretCodec) {
    this.store = store ?? (new Store() as unknown as KeyValueStore)
    this.codec = codec ?? defaultSecretCodec
  }

  public getConsumerConfig(): ConsumerConfig {
    const defaults = getDefaultConsumerConfig()
    let raw = this.store.get<Partial<StoredConsumerConfig> | undefined>(CONSUMER_KEY, undefined)
    if (!this.store.get<boolean>(WINDOW_DEFAULT_MIGRATED_KEY, false)) {
      this.store.set(WINDOW_DEFAULT_MIGRATED_KEY, true)
      if (raw && typeof raw === 'object' && raw.windowMinutes === 15) {
        const updated: Partial<StoredConsumerConfig> = { ...raw, windowMinutes: 1 }
        this.store.set(CONSUMER_KEY, updated)
        raw = updated
      }
    }
    if (!raw || typeof raw !== 'object') return defaults
    let subscribeTopics: string[]
    if (Array.isArray(raw.subscribeTopics)) {
      if (raw.subscribeTopics.length === 0) {
        subscribeTopics = []
      } else {
        try {
          subscribeTopics = normalizeCustomTopicList(raw.subscribeTopics)
        } catch {
          subscribeTopics = [defaults.topicPrefix]
        }
      }
    } else {
      try {
        subscribeTopics = normalizeConsumerTopicFilters(raw.topicPrefix)
      } catch {
        subscribeTopics = [defaults.topicPrefix]
      }
    }
    let customTopics: string[] = []
    if (Array.isArray(raw.customTopics)) {
      try {
        customTopics = normalizeCustomTopicList(raw.customTopics)
      } catch {
        customTopics = []
      }
    }
    const decryptKey =
      typeof raw.decryptKeyEnc === 'string' && raw.decryptKeyEnc ? this.codec.decrypt(raw.decryptKeyEnc) : ''
    return {
      connectionId: typeof raw.connectionId === 'string' ? raw.connectionId : '',
      topicPrefix: subscribeTopics[0] || '',
      subscribeTopics,
      customTopics,
      windowMinutes: normalizeWindowMinutes(raw.windowMinutes),
      thresholds: normalizeThresholds(raw.thresholds),
      decryptEnabled: raw.decryptEnabled === true,
      decryptKey,
    }
  }

  public saveConsumerConfig(partial: Partial<ConsumerConfig>): ConsumerConfig {
    const current = this.getConsumerConfig()
    const subscribeTopics =
      partial.subscribeTopics !== undefined
        ? normalizeCustomTopicList(partial.subscribeTopics)
        : partial.topicPrefix !== undefined
          ? normalizeConsumerTopicFilters(partial.topicPrefix)
          : Array.isArray(current.subscribeTopics)
            ? current.subscribeTopics
            : [current.topicPrefix]
    const topicPrefix = subscribeTopics[0] || ''
    const customTopics =
      partial.customTopics !== undefined
        ? normalizeCustomTopicList(partial.customTopics)
        : Array.isArray(current.customTopics)
          ? current.customTopics
          : []
    const decryptEnabled =
      partial.decryptEnabled !== undefined ? partial.decryptEnabled === true : current.decryptEnabled === true
    const decryptKey = partial.decryptKey !== undefined ? String(partial.decryptKey) : (current.decryptKey ?? '')
    if (decryptEnabled) {
      const err = validateMonitorPassphrase(decryptKey)
      if (err) throw new Error(err)
    }
    const next: ConsumerConfig = {
      connectionId: typeof partial.connectionId === 'string' ? partial.connectionId.trim() : current.connectionId,
      topicPrefix,
      subscribeTopics,
      customTopics,
      windowMinutes:
        partial.windowMinutes !== undefined ? normalizeWindowMinutes(partial.windowMinutes) : current.windowMinutes,
      thresholds:
        partial.thresholds !== undefined
          ? normalizeThresholds({ ...current.thresholds, ...partial.thresholds })
          : current.thresholds,
      decryptEnabled,
      decryptKey,
    }
    const stored: StoredConsumerConfig = {
      connectionId: next.connectionId,
      topicPrefix: next.topicPrefix,
      subscribeTopics: next.subscribeTopics,
      customTopics: next.customTopics,
      windowMinutes: next.windowMinutes,
      thresholds: next.thresholds,
      decryptEnabled: next.decryptEnabled,
      ...(next.decryptKey ? { decryptKeyEnc: this.codec.encrypt(next.decryptKey) } : {}),
    }
    this.store.set(CONSUMER_KEY, stored)
    return next
  }

  public getProducers(): ProducerTaskConfig[] {
    const raw = this.store.get<unknown>(PRODUCERS_KEY, [])
    if (!Array.isArray(raw)) return []
    return raw
      .filter((item): item is StoredProducerTaskConfig => Boolean(item) && typeof item === 'object' && 'id' in item)
      .map((item) => {
        const decryptedKey =
          typeof item.encryptionKeyEnc === 'string' && item.encryptionKeyEnc
            ? this.codec.decrypt(item.encryptionKeyEnc)
            : ''
        return normalizeProducer({
          ...item,
          encryptionKey: decryptedKey,
        })
      })
      .filter((item) => Boolean(item.id))
  }

  public saveProducer(task: ProducerTaskConfig): ProducerTaskConfig {
    const normalized = normalizeProducer(task)
    if (!normalized.id) throw new Error('Task ID is required')
    if (!normalized.nodeId) throw new Error('Invalid nodeId')
    if (!normalized.connectionId) throw new Error('MQTT connection is required')
    if (normalized.source === 'prometheus') {
      if (!normalized.scrapeUrl) throw new Error('Scrape URL is required for Prometheus source')
      const parsed = new URL(normalized.scrapeUrl)
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error('Scrape URL must use http:// or https://')
      }
    }
    if (normalized.encryptionEnabled) {
      const err = validateMonitorPassphrase(normalized.encryptionKey)
      if (err) throw new Error(err)
    }
    // Validate topicPrefix strictly before persisting.
    normalized.topicPrefix = normalizeTopicPrefix(task.topicPrefix)

    const list = this.getProducers()
    const index = list.findIndex((item) => item.id === normalized.id)
    if (index >= 0) {
      list.splice(index, 1, normalized)
    } else {
      list.push(normalized)
    }
    const storedList: StoredProducerTaskConfig[] = list.map((item) => {
      const { encryptionKey, ...rest } = item
      return {
        ...rest,
        ...(encryptionKey ? { encryptionKeyEnc: this.codec.encrypt(encryptionKey) } : {}),
      }
    })
    this.store.set(PRODUCERS_KEY, storedList)
    return normalized
  }

  public getConsumerSources(): ConsumerSourceConfig[] {
    const raw = this.store.get<unknown>(CONSUMER_SOURCES_KEY, undefined)
    if (Array.isArray(raw)) {
      // Drop previously auto-derived source cards so starting producer tasks never adds cards here.
      const cleanRaw = raw.filter(
        (item) => !(item && typeof item === 'object' && (item as { auto?: boolean }).auto === true),
      )
      const migrated = this.migratePerSourceCustomTopics(cleanRaw)
      if (migrated.changed) {
        this.store.set(CONSUMER_SOURCES_KEY, migrated.stored)
      } else if (cleanRaw.length !== raw.length) {
        this.store.set(CONSUMER_SOURCES_KEY, cleanRaw)
      }
      const storedList = migrated.stored
      return storedList
        .filter((item): item is StoredConsumerSourceConfig => Boolean(item) && typeof item === 'object' && 'id' in item)
        .map((item) => this.deserializeSource(item))
        .filter((item): item is ConsumerSourceConfig => item !== null)
    }
    // First-run migration from legacy single-source consumer config.
    const legacy = this.getConsumerConfig()
    return getDefaultConsumerSources(legacy).map((source) => ({ ...source }))
  }

  /**
   * Custom topic library lives globally in consumerConfig.customTopics. Absorb any
   * legacy per-source customTopics into the global list once and clear source copies
   * so deleting a custom topic never resurrects from an individual source.
   */
  private migratePerSourceCustomTopics(storedSources: object[]): { stored: object[]; changed: boolean } {
    const alreadyMigrated = this.store.get<boolean>(GLOBAL_CUSTOM_TOPICS_MIGRATED_KEY, false)
    const hasLegacySourceTopics = storedSources.some((item) => {
      if (!item || typeof item !== 'object') return false
      const rawCustom = (item as { customTopics?: unknown }).customTopics
      return Array.isArray(rawCustom) && rawCustom.length > 0
    })
    if (alreadyMigrated && !hasLegacySourceTopics) {
      return { stored: storedSources, changed: false }
    }
    let globalCustom: string[]
    try {
      globalCustom = this.getConsumerConfig().customTopics || []
    } catch {
      globalCustom = []
    }
    const extraGlobal = new Set<string>()
    const migrated = storedSources.map((item) => {
      if (!item || typeof item !== 'object') return item
      const rawItem = item as StoredConsumerSourceConfig & { customTopics?: unknown }
      if (!Array.isArray(rawItem.customTopics)) return item
      for (const t of rawItem.customTopics) {
        if (typeof t !== 'string' || !t.trim()) continue
        try {
          for (const norm of normalizeCustomTopicList(t)) {
            if (!globalCustom.includes(norm) && !extraGlobal.has(norm)) extraGlobal.add(norm)
          }
        } catch {
          // Skip invalid stored custom topic entries.
        }
      }
      return { ...rawItem, customTopics: [] }
    })
    if (extraGlobal.size > 0) {
      this.saveConsumerConfig({ customTopics: [...globalCustom, ...Array.from(extraGlobal)] })
    }
    if (!alreadyMigrated) {
      this.store.set(GLOBAL_CUSTOM_TOPICS_MIGRATED_KEY, true)
    }
    return { stored: migrated, changed: hasLegacySourceTopics }
  }

  public saveConsumerSources(sources: ConsumerSourceConfig[]): ConsumerSourceConfig[] {
    const normalized = sources.map((item) => {
      const source = normalizeConsumerSource(item)
      if (!source.connectionId) throw new Error('MQTT connection is required')
      if (source.enabled && source.subscribeTopics.length === 0) {
        throw new Error('At least one subscribe topic is required')
      }
      if (source.decryptEnabled) {
        const err = validateMonitorPassphrase(source.decryptKey)
        if (err) throw new Error(err)
      }
      return source
    })
    const ids = new Set<string>()
    for (const s of normalized) {
      if (ids.has(s.id)) throw new Error(`Duplicate monitor source ID: ${s.id}`)
      ids.add(s.id)
    }
    this.store.set(
      CONSUMER_SOURCES_KEY,
      normalized.map((s) => this.serializeSource(s)),
    )
    return normalized
  }

  public upsertConsumerSource(source: ConsumerSourceConfig): ConsumerSourceConfig {
    const normalized = normalizeConsumerSource(source)
    if (!normalized.connectionId) throw new Error('MQTT connection is required')
    if (normalized.enabled && normalized.subscribeTopics.length === 0) {
      throw new Error('At least one subscribe topic is required')
    }
    if (normalized.decryptEnabled) {
      const err = validateMonitorPassphrase(normalized.decryptKey)
      if (err) throw new Error(err)
    }
    // Absorb incoming custom topics into the global library; never store per-source copies.
    const incomingCustom = normalized.customTopics || []
    if (incomingCustom.length > 0) {
      const current = this.getConsumerConfig().customTopics || []
      const merged = Array.from(new Set([...current, ...incomingCustom]))
      if (merged.length !== current.length) {
        this.saveConsumerConfig({ customTopics: merged })
      }
      normalized.customTopics = []
    }
    const list = [...this.getConsumerSources()]
    const existingIndex = list.findIndex((s) => s.id === normalized.id)
    if (existingIndex !== -1) {
      list[existingIndex] = normalized
    } else {
      list.push(normalized)
    }
    this.saveConsumerSources(list)
    return normalized
  }

  public deleteConsumerSource(id: string): boolean {
    const list = this.getConsumerSources()
    const next = list.filter((s) => s.id !== id)
    if (next.length === list.length) return false
    this.store.set(
      CONSUMER_SOURCES_KEY,
      next.map((s) => this.serializeSource(s)),
    )
    return true
  }

  private serializeSource(source: ConsumerSourceConfig): StoredConsumerSourceConfig {
    const { decryptKey, ...rest } = source
    return {
      ...rest,
      customTopics: [],
      decryptEnabled: source.decryptEnabled === true,
      ...(decryptKey ? { decryptKeyEnc: this.codec.encrypt(decryptKey) } : {}),
    }
  }

  private deserializeSource(raw: StoredConsumerSourceConfig): ConsumerSourceConfig | null {
    try {
      const decryptKey =
        typeof raw.decryptKeyEnc === 'string' && raw.decryptKeyEnc ? this.codec.decrypt(raw.decryptKeyEnc) : ''
      return normalizeConsumerSource({
        ...raw,
        decryptKey,
      })
    } catch {
      return null
    }
  }

  public deleteProducer(id: string): boolean {
    const list = this.getProducers()
    const next = list.filter((item) => item.id !== id)
    if (next.length === list.length) return false
    const storedList: StoredProducerTaskConfig[] = next.map((item) => {
      const { encryptionKey, ...rest } = item
      return {
        ...rest,
        ...(encryptionKey ? { encryptionKeyEnc: this.codec.encrypt(encryptionKey) } : {}),
      }
    })
    this.store.set(PRODUCERS_KEY, storedList)
    return true
  }
}
