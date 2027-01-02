export const MONITOR_SCHEMA_VERSION = 1 as const
export const DEFAULT_MONITOR_TOPIC_PREFIX = 'telemetry/nodes'
export const DEFAULT_MONITOR_SUBSCRIBE_TOPIC = 'telemetry/nodes/*/metrics'
export const DEFAULT_INTERVAL_SEC = 3
export const MIN_INTERVAL_SEC = 1
export const MAX_INTERVAL_SEC = 999
export const MAX_HISTORY_POINTS = 720
export const MIN_STALE_TIMEOUT_SEC = 30
export const MAX_COLLECTED_PORTS = 256

export type MonitorPlatform = 'darwin' | 'win32' | 'linux' | 'unknown'
export type MonitorSource = 'local' | 'prometheus'
export type MonitorPortProtocol = 'tcp' | 'udp'
export type NodeOnlineState = 'online' | 'stale' | 'offline'
export type NodeDecryptState = 'plaintext' | 'decrypted' | 'locked' | 'failed'
export type MonitorWindowMinutes = 0 | 1 | 5 | 15 | 60

export interface MonitorThresholds {
  cpuWarn: number
  cpuDanger: number
  memWarn: number
  memDanger: number
  diskWarn: number
  diskDanger: number
}

export const DEFAULT_THRESHOLDS: MonitorThresholds = {
  cpuWarn: 75,
  cpuDanger: 90,
  memWarn: 75,
  memDanger: 90,
  diskWarn: 75,
  diskDanger: 90,
}

export interface MonitorCpuMetric {
  usagePercent: number
  cores: number
  model?: string
  speedMhz?: number
  userPercent?: number
  systemPercent?: number
  idlePercent?: number
  irqPercent?: number
  perCoreUsagePercent?: number[]
}

export interface MonitorLoadMetric {
  load1: number
  load5: number
  load15: number
  processorQueueLength?: number
}

export interface MonitorMemoryMetric {
  totalBytes: number
  usedBytes: number
  availableBytes: number
  usagePercent: number
  freeBytes?: number
  cachedBytes?: number
  activeBytes?: number
  wiredBytes?: number
  compressedBytes?: number
  swapTotalBytes?: number
  swapUsedBytes?: number
  swapFreeBytes?: number
  swapUsagePercent?: number
}

export interface MonitorDiskMetric {
  mount: string
  fsType?: string
  totalBytes: number
  usedBytes: number
  freeBytes: number
  usagePercent: number
  inodesTotal?: number
  inodesUsed?: number
  inodesFree?: number
  inodesUsagePercent?: number
}

export interface MonitorDiskIoMetric {
  device: string
  readBytesPerSec?: number
  writeBytesPerSec?: number
  totalBytesPerSec?: number
  iops?: number
  readBytesTotal?: number
  writeBytesTotal?: number
}

export interface MonitorNetworkMetric {
  name: string
  ip?: string
  ipv4s?: string[]
  ipv6?: string
  ipv6s?: string[]
  mac?: string
  netmask?: string
  cidr?: string
  cidrs?: string[]
  description?: string
  speedMbps?: number
  operStatus?: 'up' | 'down' | 'unknown'
  rxBytesPerSec: number
  txBytesPerSec: number
  rxTotalBytes: number
  txTotalBytes: number
  rxPacketsPerSec?: number
  txPacketsPerSec?: number
  rxPacketsTotal?: number
  txPacketsTotal?: number
  rxErrorsTotal?: number
  txErrorsTotal?: number
}

export interface MonitorSocketMetric {
  tcpEstablished: number
  tcpListen: number
  tcpTimeWait: number
  tcpCloseWait: number
  tcpSynSent: number
  tcpTotal: number
}

export interface MonitorPortMetric {
  protocol: MonitorPortProtocol
  address: string
  port: number
  state?: string
  pid?: number
  processName?: string
  processPath?: string
}

export interface MonitorProcessMetric {
  total: number
  running?: number
  blocked?: number
  threads?: number
}

export interface MonitorFileDescriptorMetric {
  allocated: number
  maximum: number
  usagePercent: number
}

export interface MonitorGpuMetric {
  index: number
  name: string
  vendor?: string
  uuid?: string
  pciBusId?: string
  driverVersion?: string
  usagePercent?: number
  memoryUtilizationPercent?: number
  memoryTotalBytes?: number
  memoryUsedBytes?: number
  memoryFreeBytes?: number
  memoryUsagePercent?: number
  temperatureC?: number
  powerDrawW?: number
  powerLimitW?: number
  fanSpeedPercent?: number
  clockGraphicsMhz?: number
  clockMemoryMhz?: number
}

export interface MonitorMetricsPayload {
  schemaVersion: typeof MONITOR_SCHEMA_VERSION
  ts: number
  nodeId: string
  hostname: string
  platform: MonitorPlatform
  osVersion: string
  arch: string
  source: MonitorSource
  intervalSec: number
  uptimeSec: number
  bootTimeSec?: number
  kernelVersion?: string
  ip?: string
  ips?: string[]
  cpu?: MonitorCpuMetric
  load?: MonitorLoadMetric
  memory?: MonitorMemoryMetric
  disks?: MonitorDiskMetric[]
  diskIo?: MonitorDiskIoMetric[]
  network?: MonitorNetworkMetric[]
  sockets?: MonitorSocketMetric
  ports?: MonitorPortMetric[]
  processes?: MonitorProcessMetric
  fileDescriptors?: MonitorFileDescriptorMetric
  gpus?: MonitorGpuMetric[]
}

export interface NodeRawMessage {
  ts: number
  topic: string
  kind: 'metrics' | 'status'
  encrypted: boolean
  decryptState: NodeDecryptState
  rawPayload: string
  decryptedPayload?: string
  decryptError?: string
}

export interface MonitorTimelineMessage extends NodeRawMessage {
  id: string
  nodeId: string
  hostname: string
  sourceId?: string
  sourceLabel?: string
  nodeKey?: string
  sizeBytes: number
}

export interface MonitorStatusPayload {
  schemaVersion: typeof MONITOR_SCHEMA_VERSION
  ts: number
  nodeId: string
  status: 'online' | 'offline'
  source: MonitorSource
}

export interface NodeHistoryPoint {
  ts: number
  cpuPercent: number | null
  cpuUserPercent?: number | null
  cpuSystemPercent?: number | null
  memPercent: number | null
  memUsedBytes: number | null
  memAvailableBytes?: number | null
  swapUsedBytes?: number | null
  rxBytesPerSec: number
  txBytesPerSec: number
  maxDiskPercent: number | null
  maxGpuPercent?: number | null
  diskReadBytesPerSec?: number
  diskWriteBytesPerSec?: number
  diskTotalBytesPerSec?: number
  diskIops?: number
  processCount?: number | null
  threadCount?: number | null
  tcpEstablished?: number | null
  tcpTimeWait?: number | null
  processorQueueLength?: number | null
  netErrorsTotal?: number
}

export interface NodeSnapshot {
  /** Unique UI/cache identity (`sourceId:nodeId` when multi-source; equals nodeId in legacy mode). */
  key?: string
  nodeId: string
  /** Consumer source id that produced this snapshot (undefined for legacy single-source). */
  sourceId?: string
  /** Human-readable label of the source connection. */
  sourceLabel?: string
  hostname: string
  platform: MonitorPlatform
  osVersion: string
  arch: string
  ip?: string
  ips?: string[]
  source: MonitorSource
  intervalSec: number
  uptimeSec: number
  lastSeenTs: number
  explicitStatus?: 'online' | 'offline'
  status: NodeOnlineState
  latestMetrics?: MonitorMetricsPayload
  cpuPercent: number | null
  memPercent: number | null
  memUsedBytes: number | null
  memTotalBytes: number | null
  maxDiskPercent: number | null
  gpuCount?: number
  maxGpuPercent?: number | null
  portCount?: number
  rxBytesPerSec: number
  txBytesPerSec: number
  encrypted?: boolean
  decryptState?: NodeDecryptState
  decryptError?: string
  lastRawPayload?: string
  lastDecryptedPayload?: string
}

export interface ProducerMetricToggles {
  cpu: boolean
  memory: boolean
  disks: boolean
  network: boolean
  gpus?: boolean
  ports?: boolean
}

export const DEFAULT_PRODUCER_METRIC_TOGGLES: Readonly<Required<ProducerMetricToggles>> = Object.freeze({
  cpu: true,
  memory: true,
  disks: true,
  network: true,
  gpus: true,
  ports: true,
})

export interface ProducerTaskConfig {
  id: string
  name: string
  source: MonitorSource
  connectionId: string
  topicPrefix: string
  nodeId: string
  intervalSec: number
  scrapeUrl?: string
  encryptionEnabled?: boolean
  encryptionKey?: string
  metrics: ProducerMetricToggles
}

export type MonitorRunStatus = 'stopped' | 'connecting' | 'running' | 'error'

export interface ProducerRuntimeState {
  taskId: string
  status: MonitorRunStatus
  publishedCount: number
  lastPublishedAt: number | null
  lastError: string | null
  lastPayload: MonitorMetricsPayload | null
  lastWirePayload?: string | null
}

export interface ProducerLogEntry {
  id: string
  ts: number
  topic: string
  kind: 'metrics' | 'status'
  qos: 0 | 1 | 2
  retain: boolean
  encrypted: boolean
  status: 'success' | 'error'
  bytes: number
  summary: string
  wirePayload: string
  plainPayload: string
  error?: string
}

export interface ConsumerConfig {
  connectionId: string
  topicPrefix: string
  subscribeTopics?: string[]
  customTopics?: string[]
  windowMinutes: MonitorWindowMinutes
  thresholds: MonitorThresholds
  decryptEnabled?: boolean
  decryptKey?: string
}

export interface ConsumerSourceConfig {
  id: string
  connectionId: string
  subscribeTopics: string[]
  customTopics?: string[]
  decryptEnabled?: boolean
  decryptKey?: string
  /** Whether this source starts when monitoring is running. */
  enabled: boolean
  /** Optional human label (defaults to connection name). */
  label?: string
}

export interface ConsumerRuntimeState {
  status: MonitorRunStatus
  receivedCount: number
  ignoredCount: number
  lastMessageAt: number | null
  lastError: string | null
  subscribedTopics: string[]
}

export type ConsumerSourceStatus = MonitorRunStatus

export interface ConsumerSourceRuntimeState extends ConsumerRuntimeState {
  sourceId: string
  connectionId: string
  enabled: boolean
  status: ConsumerSourceStatus
}

export interface MonitorStatePayload {
  consumerConfig: ConsumerConfig
  consumerRuntime: ConsumerRuntimeState
  consumerSources?: ConsumerSourceConfig[]
  consumerSourcesRuntime?: Record<string, ConsumerSourceRuntimeState>
  producers: ProducerTaskConfig[]
  producerRuntimes: Record<string, ProducerRuntimeState>
  nodes: NodeSnapshot[]
}

export interface MonitorUpdateEvent {
  consumerRuntime?: ConsumerRuntimeState
  consumerSources?: ConsumerSourceConfig[]
  consumerSourcesRuntime?: Record<string, ConsumerSourceRuntimeState>
  producerRuntimes?: Record<string, ProducerRuntimeState>
  nodes?: NodeSnapshot[]
  historyDeltas?: Record<string, NodeHistoryPoint[]>
  historyReset?: boolean
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export const stripIpv6Scope = (addr: string): string => addr.trim().replace(/%[^/]+/, '')

export const isLinkLocalIpv6 = (addr: string): boolean => {
  const clean = stripIpv6Scope(addr)
  return /^fe[89ab][0-9a-f]:/i.test(clean)
}

export const isPreferredIpv4 = (addr: string): boolean => {
  const v = addr.trim()
  if (!v) return false
  return !v.startsWith('127.') && !v.startsWith('169.254.') && !v.startsWith('0.')
}

export const extractHostIpsFromMetrics = (payload: {
  ip?: string
  ips?: string[]
  network?: Array<{ ip?: string; ipv4s?: string[]; ipv6?: string; ipv6s?: string[] }>
}): { ip?: string; ips?: string[] } => {
  const ips: string[] = []
  const seen = new Set<string>()
  const add = (raw?: string) => {
    const val = typeof raw === 'string' ? raw.trim() : ''
    if (val && !seen.has(val)) {
      seen.add(val)
      ips.push(val)
    }
  }
  add(payload.ip)
  if (Array.isArray(payload.ips)) {
    for (const ip of payload.ips) add(ip)
  }
  if (ips.length === 0 && Array.isArray(payload.network)) {
    const v4Preferred: string[] = []
    const v4Fallback: string[] = []
    const v6Global: string[] = []
    const seenRaw = new Set<string>()
    const collect = (raw?: string, isV6 = false) => {
      const val = typeof raw === 'string' ? raw.trim() : ''
      if (!val || seenRaw.has(val)) return
      seenRaw.add(val)
      if (isV6) {
        if (!isLinkLocalIpv6(val) && val !== '::1') v6Global.push(val)
      } else if (isPreferredIpv4(val)) {
        v4Preferred.push(val)
      } else if (val.startsWith('169.254.')) {
        v4Fallback.push(val)
      }
    }
    for (const iface of payload.network) {
      if (Array.isArray(iface.ipv4s)) {
        for (const ip of iface.ipv4s) collect(ip, false)
      }
      collect(iface.ip, false)
      if (Array.isArray(iface.ipv6s)) {
        for (const ip of iface.ipv6s) collect(ip, true)
      }
      collect(iface.ipv6, true)
    }
    const derived = v4Preferred.length > 0 || v6Global.length > 0 ? [...v4Preferred, ...v6Global] : v4Fallback
    for (const ip of derived) add(ip)
  }
  return ips.length > 0 ? { ip: ips[0], ips } : {}
}

export const pickSystemDisk = (
  disks?: MonitorDiskMetric[],
  platform?: MonitorPlatform,
): { mount: string; usagePercent: number } | null => {
  if (!disks || disks.length === 0) return null
  const matched =
    platform === 'win32'
      ? disks.find((d) => /^c:(\\|\/)?$/i.test(d.mount.trim()))
      : disks.find((d) => d.mount.trim() === '/')
  const picked = matched ?? disks[0]
  return { mount: picked.mount, usagePercent: picked.usagePercent }
}

/**
 * Counts unique active ports per protocol so dual-stack bindings (0.0.0.0:80 + :::80)
 * count once per protocol while tcp:53 + udp:53 count separately (`tcp + udp === total`).
 */
export const countActivePorts = (
  ports?: MonitorPortMetric[],
): { total: number; tcp: number; udp: number; entries: number } => {
  if (!Array.isArray(ports) || ports.length === 0) {
    return { total: 0, tcp: 0, udp: 0, entries: 0 }
  }
  const tcpPorts = new Set<number>()
  const udpPorts = new Set<number>()
  for (const item of ports) {
    if (!item || !Number.isInteger(item.port) || item.port < 1 || item.port > 65535) continue
    if (item.protocol === 'tcp') tcpPorts.add(item.port)
    else if (item.protocol === 'udp') udpPorts.add(item.port)
  }
  return {
    total: tcpPorts.size + udpPorts.size,
    tcp: tcpPorts.size,
    udp: udpPorts.size,
    entries: ports.length,
  }
}

const isFiniteNonNegative = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0

const clampPercent = (value: number): number => {
  if (!Number.isFinite(value)) return 0
  return Math.min(100, Math.max(0, Number(value.toFixed(1))))
}

const normalizePlatform = (value: unknown): MonitorPlatform => {
  if (value === 'darwin' || value === 'win32' || value === 'linux') return value
  return 'unknown'
}

const normalizeSource = (value: unknown): MonitorSource => (value === 'prometheus' ? 'prometheus' : 'local')

export const isValidNodeId = (id: unknown): id is string => {
  if (typeof id !== 'string') return false
  const trimmed = id.trim()
  if (!trimmed || trimmed !== id) return false
  if (/[\s+#/]/.test(trimmed)) return false
  return /^[a-zA-Z0-9._-]+$/.test(trimmed)
}

export const sanitizeNodeId = (raw: string): string => {
  if (typeof raw !== 'string') return ''
  const cleaned = raw
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 64)
  return isValidNodeId(cleaned) ? cleaned : ''
}

export const normalizeTopicPrefix = (raw?: string): string => {
  const input = (raw ?? '').trim()
  if (!input) return DEFAULT_MONITOR_TOPIC_PREFIX
  if (input.includes('+') || input.includes('#') || input.includes('*')) {
    throw new Error('Topic prefix must not contain wildcards (+, #, or *)')
  }
  const compact = input.replace(/\/{2,}/g, '/')
  const normalized = compact.replace(/\/+$/g, '') || (compact.startsWith('/') ? '/' : '')
  return normalized || DEFAULT_MONITOR_TOPIC_PREFIX
}

export const normalizeConsumerTopicFilter = (raw?: string): string => {
  const input = (raw ?? '').trim()
  if (!input) return DEFAULT_MONITOR_SUBSCRIBE_TOPIC
  const compact = input.replace(/\/{2,}/g, '/')
  const normalized = compact.replace(/\/+$/g, '') || (compact.startsWith('/') ? '/' : '')
  if (!normalized) return DEFAULT_MONITOR_SUBSCRIBE_TOPIC
  const segments = normalized.split('/')
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i]
    if (seg.includes('#')) {
      if (seg !== '#' || i !== segments.length - 1) {
        throw new Error('MQTT multi-level wildcard (#) must be the last segment on its own')
      }
    } else if (seg.includes('+')) {
      if (seg !== '+') {
        throw new Error('MQTT single-level wildcard (+) must occupy an entire topic level')
      }
    } else if (seg === '**' && i !== segments.length - 1) {
      throw new Error('Multi-level wildcard (**) must be the last segment')
    }
  }
  return normalized
}

export const normalizeCustomTopicList = (raw?: string | string[]): string[] => {
  const candidates = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : []
  const result: string[] = []
  const seen = new Set<string>()
  for (const entry of candidates) {
    if (typeof entry !== 'string') continue
    for (const part of entry.split(/[\n,;]+/)) {
      const trimmed = part.trim()
      if (!trimmed) continue
      const normalized = normalizeConsumerTopicFilter(trimmed)
      if (!seen.has(normalized)) {
        seen.add(normalized)
        result.push(normalized)
      }
    }
  }
  return result
}

export const normalizeConsumerTopicFilters = (raw?: string | string[]): string[] => {
  const result = normalizeCustomTopicList(raw)
  return result.length > 0 ? result : [DEFAULT_MONITOR_SUBSCRIBE_TOPIC]
}

const segToMqttWildcard = (seg: string): string => (seg === '+' || seg.includes('*') ? '+' : seg)

const escapeRegex = (str: string): string => str.replace(/[.+?^${}()|[\]\\]/g, '\\$&')

const segmentMatches = (pattern: string, value: string): boolean => {
  if (pattern === '+' || pattern === '*') return true
  if (!pattern.includes('*')) return pattern === value
  const regex = new RegExp(`^${escapeRegex(pattern).replace(/\*/g, '.*')}$`)
  return regex.test(value)
}

const isValidNodePattern = (seg: string): boolean =>
  seg === '+' || (seg.includes('*') && /^[a-zA-Z0-9._*-]+$/.test(seg)) || isValidNodeId(seg)

interface ParsedConsumerFilter {
  mode: 'multi' | 'full' | 'node' | 'prefix'
  baseSegments: string[]
  nodePattern?: string
  totalLength?: number
  subscribeTopics: string[]
}

const parseConsumerTopicFilter = (raw: string): ParsedConsumerFilter => {
  const normalized = normalizeConsumerTopicFilter(raw)
  const segments = normalized.split('/')
  const last = segments[segments.length - 1]

  if (last === '#' || last === '**') {
    const prefixSegments = segments.slice(0, -1)
    const subTopic = [...prefixSegments.map(segToMqttWildcard), '#'].join('/')
    return {
      mode: 'multi',
      baseSegments: prefixSegments,
      subscribeTopics: [subTopic],
    }
  }

  if (
    segments.length >= 2 &&
    (last === 'metrics' || last === 'status') &&
    isValidNodePattern(segments[segments.length - 2])
  ) {
    const baseSegments = segments.slice(0, -2)
    const nodePattern = segments[segments.length - 2]
    const mqttBase = [...baseSegments.map(segToMqttWildcard), segToMqttWildcard(nodePattern)].join('/')
    return {
      mode: 'full',
      baseSegments,
      nodePattern,
      totalLength: segments.length,
      subscribeTopics: [`${mqttBase}/metrics`, `${mqttBase}/status`],
    }
  }

  if (last === '+' || last.includes('*')) {
    const baseSegments = segments.slice(0, -1)
    const nodePattern = last
    const mqttBase = [...baseSegments.map(segToMqttWildcard), segToMqttWildcard(nodePattern)].join('/')
    return {
      mode: 'node',
      baseSegments,
      nodePattern,
      subscribeTopics: [`${mqttBase}/metrics`, `${mqttBase}/status`],
    }
  }

  const mqttBase = segments.map(segToMqttWildcard).join('/')
  return {
    mode: 'prefix',
    baseSegments: segments,
    subscribeTopics: [`${mqttBase}/+/metrics`, `${mqttBase}/+/status`],
  }
}

export const buildMetricTopic = (prefix: string, nodeId: string): string => {
  const normPrefix = normalizeTopicPrefix(prefix)
  if (!isValidNodeId(nodeId)) {
    throw new Error(`Invalid nodeId: ${String(nodeId)}`)
  }
  return `${normPrefix}/${nodeId}/metrics`
}

export const buildStatusTopic = (prefix: string, nodeId: string): string => {
  const normPrefix = normalizeTopicPrefix(prefix)
  if (!isValidNodeId(nodeId)) {
    throw new Error(`Invalid nodeId: ${String(nodeId)}`)
  }
  return `${normPrefix}/${nodeId}/status`
}

export const parseSingleNodeTopicFilter = (raw: string): { basePrefix: string; nodeId: string } | null => {
  const clean = (raw ?? '').trim().replace(/\/+$/g, '')
  if (!clean) return null
  const segments = clean.split('/')
  if (segments.length < 3) return null
  const kind = segments[segments.length - 1]
  const nodeId = segments[segments.length - 2]
  if (kind !== 'metrics' && kind !== 'status') return null
  if (!isValidNodeId(nodeId)) return null
  return {
    basePrefix: segments.slice(0, -2).join('/'),
    nodeId,
  }
}

export const buildSubscribeTopics = (filter: string | string[]): string[] => {
  const filters = normalizeConsumerTopicFilters(filter)
  const topics: string[] = []
  const seen = new Set<string>()
  for (const item of filters) {
    for (const topic of parseConsumerTopicFilter(item).subscribeTopics) {
      if (!seen.has(topic)) {
        seen.add(topic)
        topics.push(topic)
      }
    }
  }
  return topics
}

const matchesParsedConsumerFilter = (parsed: ParsedConsumerFilter, segments: string[], nodeId: string): boolean => {
  if (parsed.mode === 'multi') {
    return (
      segments.length >= parsed.baseSegments.length + 2 &&
      parsed.baseSegments.every((pat, idx) => segmentMatches(pat, segments[idx]))
    )
  }
  if (parsed.mode === 'full') {
    return (
      segments.length === parsed.totalLength &&
      parsed.baseSegments.every((pat, idx) => segmentMatches(pat, segments[idx])) &&
      Boolean(parsed.nodePattern) &&
      segmentMatches(parsed.nodePattern as string, nodeId)
    )
  }
  if (parsed.mode === 'node') {
    return (
      segments.length === parsed.baseSegments.length + 2 &&
      parsed.baseSegments.every((pat, idx) => segmentMatches(pat, segments[idx])) &&
      Boolean(parsed.nodePattern) &&
      segmentMatches(parsed.nodePattern as string, nodeId)
    )
  }
  return (
    segments.length >= parsed.baseSegments.length + 2 &&
    parsed.baseSegments.every((pat, idx) => segmentMatches(pat, segments[idx]))
  )
}

export const parseMonitorTopic = (
  topic: string,
  filter?: string | string[],
): { nodeId: string; kind: 'metrics' | 'status' } | null => {
  if (typeof topic !== 'string' || !topic) return null
  const cleanTopic = topic.replace(/\/+$/g, '')
  const segments = cleanTopic.split('/')
  if (segments.length < 2) return null
  const kind = segments[segments.length - 1]
  const nodeId = segments[segments.length - 2]
  if (kind !== 'metrics' && kind !== 'status') return null
  if (!isValidNodeId(nodeId)) return null
  let hasFilter = false
  if (Array.isArray(filter)) {
    const nonEmpty = filter.filter((item) => typeof item === 'string' && item.trim() !== '')
    if (nonEmpty.length === 0) return null
    hasFilter = true
  } else if (typeof filter === 'string' && filter.trim() !== '') {
    hasFilter = true
  }
  if (hasFilter) {
    let filters: string[]
    try {
      filters = normalizeConsumerTopicFilters(filter)
    } catch {
      return null
    }
    const matched = filters.some((item) =>
      matchesParsedConsumerFilter(parseConsumerTopicFilter(item), segments, nodeId),
    )
    if (!matched) return null
  }
  return { nodeId, kind }
}

const normalizeDiskMetric = (item: unknown): MonitorDiskMetric | null => {
  if (!isRecord(item)) return null
  if (typeof item.mount !== 'string' || !item.mount.trim()) return null
  if (!isFiniteNonNegative(item.totalBytes) || !isFiniteNonNegative(item.usedBytes)) return null
  const freeBytes = isFiniteNonNegative(item.freeBytes) ? item.freeBytes : Math.max(0, item.totalBytes - item.usedBytes)
  const rawPercent =
    typeof item.usagePercent === 'number' && Number.isFinite(item.usagePercent)
      ? item.usagePercent
      : item.totalBytes > 0
        ? (item.usedBytes / item.totalBytes) * 100
        : 0
  const metric: MonitorDiskMetric = {
    mount: item.mount,
    totalBytes: item.totalBytes,
    usedBytes: item.usedBytes,
    freeBytes,
    usagePercent: clampPercent(rawPercent),
  }
  if (typeof item.fsType === 'string' && item.fsType) {
    metric.fsType = item.fsType
  }
  if (isFiniteNonNegative(item.inodesTotal)) metric.inodesTotal = item.inodesTotal
  if (isFiniteNonNegative(item.inodesUsed)) metric.inodesUsed = item.inodesUsed
  if (isFiniteNonNegative(item.inodesFree)) metric.inodesFree = item.inodesFree
  if (typeof item.inodesUsagePercent === 'number' && Number.isFinite(item.inodesUsagePercent)) {
    metric.inodesUsagePercent = clampPercent(item.inodesUsagePercent)
  }
  return metric
}

const normalizeDiskIoMetric = (item: unknown): MonitorDiskIoMetric | null => {
  if (!isRecord(item)) return null
  if (typeof item.device !== 'string' || !item.device.trim()) return null
  const metric: MonitorDiskIoMetric = { device: item.device.trim() }
  if (isFiniteNonNegative(item.readBytesPerSec)) metric.readBytesPerSec = item.readBytesPerSec
  if (isFiniteNonNegative(item.writeBytesPerSec)) metric.writeBytesPerSec = item.writeBytesPerSec
  if (isFiniteNonNegative(item.totalBytesPerSec)) metric.totalBytesPerSec = item.totalBytesPerSec
  if (isFiniteNonNegative(item.iops)) metric.iops = item.iops
  if (isFiniteNonNegative(item.readBytesTotal)) metric.readBytesTotal = item.readBytesTotal
  if (isFiniteNonNegative(item.writeBytesTotal)) metric.writeBytesTotal = item.writeBytesTotal
  return metric
}

const normalizeStringList = (value: unknown): string[] => {
  if (!Array.isArray(value)) return []
  const result: string[] = []
  const seen = new Set<string>()
  for (const item of value) {
    if (typeof item !== 'string') continue
    const trimmed = item.trim()
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed)
      result.push(trimmed)
    }
  }
  return result
}

const normalizeOperStatus = (value: unknown): 'up' | 'down' | 'unknown' | undefined => {
  if (value === 'up' || value === 'down' || value === 'unknown') return value
  return undefined
}

const normalizeNetworkMetric = (item: unknown): MonitorNetworkMetric | null => {
  if (!isRecord(item)) return null
  if (typeof item.name !== 'string' || !item.name.trim()) return null
  if (!isFiniteNonNegative(item.rxBytesPerSec) || !isFiniteNonNegative(item.txBytesPerSec)) return null
  const metric: MonitorNetworkMetric = {
    name: item.name,
    rxBytesPerSec: item.rxBytesPerSec,
    txBytesPerSec: item.txBytesPerSec,
    rxTotalBytes: isFiniteNonNegative(item.rxTotalBytes) ? item.rxTotalBytes : 0,
    txTotalBytes: isFiniteNonNegative(item.txTotalBytes) ? item.txTotalBytes : 0,
  }
  if (typeof item.ip === 'string' && item.ip.trim()) metric.ip = item.ip.trim()
  const ipv4s = normalizeStringList(item.ipv4s)
  if (ipv4s.length > 0) metric.ipv4s = ipv4s
  if (typeof item.ipv6 === 'string' && item.ipv6.trim()) metric.ipv6 = item.ipv6.trim()
  const ipv6s = normalizeStringList(item.ipv6s)
  if (ipv6s.length > 0) metric.ipv6s = ipv6s
  if (typeof item.mac === 'string' && item.mac.trim()) metric.mac = item.mac.trim()
  if (typeof item.netmask === 'string' && item.netmask.trim()) metric.netmask = item.netmask.trim()
  if (typeof item.cidr === 'string' && item.cidr.trim()) metric.cidr = item.cidr.trim()
  const cidrs = normalizeStringList(item.cidrs)
  if (cidrs.length > 0) metric.cidrs = cidrs
  if (typeof item.description === 'string' && item.description.trim()) metric.description = item.description.trim()
  if (isFiniteNonNegative(item.speedMbps)) metric.speedMbps = item.speedMbps
  const operStatus = normalizeOperStatus(item.operStatus)
  if (operStatus) metric.operStatus = operStatus
  if (isFiniteNonNegative(item.rxPacketsPerSec)) metric.rxPacketsPerSec = item.rxPacketsPerSec
  if (isFiniteNonNegative(item.txPacketsPerSec)) metric.txPacketsPerSec = item.txPacketsPerSec
  if (isFiniteNonNegative(item.rxPacketsTotal)) metric.rxPacketsTotal = item.rxPacketsTotal
  if (isFiniteNonNegative(item.txPacketsTotal)) metric.txPacketsTotal = item.txPacketsTotal
  if (isFiniteNonNegative(item.rxErrorsTotal)) metric.rxErrorsTotal = item.rxErrorsTotal
  if (isFiniteNonNegative(item.txErrorsTotal)) metric.txErrorsTotal = item.txErrorsTotal
  return metric
}

const normalizeLoadMetric = (value: unknown): MonitorLoadMetric | null => {
  if (!isRecord(value)) return null
  if (
    typeof value.load1 !== 'number' ||
    !Number.isFinite(value.load1) ||
    typeof value.load5 !== 'number' ||
    !Number.isFinite(value.load5) ||
    typeof value.load15 !== 'number' ||
    !Number.isFinite(value.load15)
  ) {
    return null
  }
  const metric: MonitorLoadMetric = {
    load1: Math.max(0, Number(value.load1.toFixed(2))),
    load5: Math.max(0, Number(value.load5.toFixed(2))),
    load15: Math.max(0, Number(value.load15.toFixed(2))),
  }
  if (isFiniteNonNegative(value.processorQueueLength)) {
    metric.processorQueueLength = Math.floor(value.processorQueueLength)
  }
  return metric
}

const normalizeSocketMetric = (value: unknown): MonitorSocketMetric | null => {
  if (!isRecord(value)) return null
  if (!isFiniteNonNegative(value.tcpTotal)) return null
  return {
    tcpEstablished: isFiniteNonNegative(value.tcpEstablished) ? Math.floor(value.tcpEstablished) : 0,
    tcpListen: isFiniteNonNegative(value.tcpListen) ? Math.floor(value.tcpListen) : 0,
    tcpTimeWait: isFiniteNonNegative(value.tcpTimeWait) ? Math.floor(value.tcpTimeWait) : 0,
    tcpCloseWait: isFiniteNonNegative(value.tcpCloseWait) ? Math.floor(value.tcpCloseWait) : 0,
    tcpSynSent: isFiniteNonNegative(value.tcpSynSent) ? Math.floor(value.tcpSynSent) : 0,
    tcpTotal: Math.floor(value.tcpTotal),
  }
}

const normalizePortMetric = (item: unknown): MonitorPortMetric | null => {
  if (!isRecord(item)) return null
  const rawProto = typeof item.protocol === 'string' ? item.protocol.trim().toLowerCase() : ''
  if (rawProto !== 'tcp' && rawProto !== 'udp') return null
  if (typeof item.port !== 'number' || !Number.isFinite(item.port) || !Number.isInteger(item.port)) return null
  if (item.port < 1 || item.port > 65535) return null
  const address = typeof item.address === 'string' && item.address.trim() ? item.address.trim() : '*'
  const metric: MonitorPortMetric = {
    protocol: rawProto,
    address,
    port: item.port,
  }
  if (typeof item.state === 'string' && item.state.trim()) {
    metric.state = item.state.trim().slice(0, 32)
  }
  if (typeof item.pid === 'number' && Number.isFinite(item.pid) && Number.isInteger(item.pid) && item.pid >= 0) {
    metric.pid = item.pid
  }
  if (typeof item.processName === 'string' && item.processName.trim()) {
    metric.processName = item.processName.trim().slice(0, 256)
  }
  if (typeof item.processPath === 'string' && item.processPath.trim()) {
    metric.processPath = item.processPath.trim().slice(0, 1024)
  }
  return metric
}

const normalizeProcessMetric = (value: unknown): MonitorProcessMetric | null => {
  if (!isRecord(value)) return null
  if (!isFiniteNonNegative(value.total)) return null
  const metric: MonitorProcessMetric = { total: Math.floor(value.total) }
  if (isFiniteNonNegative(value.running)) metric.running = Math.floor(value.running)
  if (isFiniteNonNegative(value.blocked)) metric.blocked = Math.floor(value.blocked)
  if (isFiniteNonNegative(value.threads)) metric.threads = Math.floor(value.threads)
  return metric
}

const normalizeFileDescriptorMetric = (value: unknown): MonitorFileDescriptorMetric | null => {
  if (!isRecord(value)) return null
  if (!isFiniteNonNegative(value.allocated) || !isFiniteNonNegative(value.maximum)) return null
  const rawPercent =
    typeof value.usagePercent === 'number' && Number.isFinite(value.usagePercent)
      ? value.usagePercent
      : value.maximum > 0
        ? (value.allocated / value.maximum) * 100
        : 0
  return {
    allocated: Math.floor(value.allocated),
    maximum: Math.floor(value.maximum),
    usagePercent: clampPercent(rawPercent),
  }
}

const normalizeGpuMetric = (item: unknown, fallbackIndex: number): MonitorGpuMetric | null => {
  if (!isRecord(item)) return null
  if (typeof item.name !== 'string' || !item.name.trim()) return null
  const metric: MonitorGpuMetric = {
    index: isFiniteNonNegative(item.index) ? Math.floor(item.index) : fallbackIndex,
    name: item.name.trim(),
  }
  if (typeof item.vendor === 'string' && item.vendor.trim()) metric.vendor = item.vendor.trim()
  if (typeof item.uuid === 'string' && item.uuid.trim()) metric.uuid = item.uuid.trim()
  if (typeof item.pciBusId === 'string' && item.pciBusId.trim()) metric.pciBusId = item.pciBusId.trim()
  if (typeof item.driverVersion === 'string' && item.driverVersion.trim()) {
    metric.driverVersion = item.driverVersion.trim()
  }
  if (typeof item.usagePercent === 'number' && Number.isFinite(item.usagePercent)) {
    metric.usagePercent = clampPercent(item.usagePercent)
  }
  if (typeof item.memoryUtilizationPercent === 'number' && Number.isFinite(item.memoryUtilizationPercent)) {
    metric.memoryUtilizationPercent = clampPercent(item.memoryUtilizationPercent)
  }
  if (isFiniteNonNegative(item.memoryTotalBytes)) metric.memoryTotalBytes = item.memoryTotalBytes
  if (isFiniteNonNegative(item.memoryUsedBytes)) metric.memoryUsedBytes = item.memoryUsedBytes
  if (isFiniteNonNegative(item.memoryFreeBytes)) metric.memoryFreeBytes = item.memoryFreeBytes
  if (typeof item.memoryUsagePercent === 'number' && Number.isFinite(item.memoryUsagePercent)) {
    metric.memoryUsagePercent = clampPercent(item.memoryUsagePercent)
  }
  if (metric.memoryTotalBytes !== undefined && metric.memoryTotalBytes > 0 && metric.memoryUsedBytes !== undefined) {
    if (metric.memoryFreeBytes === undefined) {
      metric.memoryFreeBytes = Math.max(0, metric.memoryTotalBytes - metric.memoryUsedBytes)
    }
    if (metric.memoryUsagePercent === undefined) {
      metric.memoryUsagePercent = clampPercent((metric.memoryUsedBytes / metric.memoryTotalBytes) * 100)
    }
  }
  if (
    typeof item.temperatureC === 'number' &&
    Number.isFinite(item.temperatureC) &&
    item.temperatureC >= -50 &&
    item.temperatureC <= 200
  ) {
    metric.temperatureC = Number(item.temperatureC.toFixed(1))
  }
  if (isFiniteNonNegative(item.powerDrawW)) metric.powerDrawW = Number(item.powerDrawW.toFixed(1))
  if (isFiniteNonNegative(item.powerLimitW)) metric.powerLimitW = Number(item.powerLimitW.toFixed(1))
  if (typeof item.fanSpeedPercent === 'number' && Number.isFinite(item.fanSpeedPercent)) {
    metric.fanSpeedPercent = clampPercent(item.fanSpeedPercent)
  }
  if (isFiniteNonNegative(item.clockGraphicsMhz)) metric.clockGraphicsMhz = Math.round(item.clockGraphicsMhz)
  if (isFiniteNonNegative(item.clockMemoryMhz)) metric.clockMemoryMhz = Math.round(item.clockMemoryMhz)
  return metric
}

export const validateMetricsPayload = (input: unknown): MonitorMetricsPayload | null => {
  if (!isRecord(input)) return null
  if (input.schemaVersion !== MONITOR_SCHEMA_VERSION) return null
  if (!isValidNodeId(input.nodeId)) return null
  if (typeof input.ts !== 'number' || !Number.isFinite(input.ts) || input.ts <= 0) return null
  if (!isFiniteNonNegative(input.uptimeSec)) return null

  const payload: MonitorMetricsPayload = {
    schemaVersion: MONITOR_SCHEMA_VERSION,
    ts: input.ts,
    nodeId: input.nodeId,
    hostname: typeof input.hostname === 'string' && input.hostname.trim() ? input.hostname : input.nodeId,
    platform: normalizePlatform(input.platform),
    osVersion: typeof input.osVersion === 'string' ? input.osVersion : '',
    arch: typeof input.arch === 'string' ? input.arch : '',
    source: normalizeSource(input.source),
    intervalSec:
      typeof input.intervalSec === 'number' && Number.isFinite(input.intervalSec) && input.intervalSec >= 1
        ? input.intervalSec
        : DEFAULT_INTERVAL_SEC,
    uptimeSec: input.uptimeSec,
  }

  if (isFiniteNonNegative(input.bootTimeSec)) payload.bootTimeSec = Math.floor(input.bootTimeSec)
  if (typeof input.kernelVersion === 'string' && input.kernelVersion) payload.kernelVersion = input.kernelVersion
  if (typeof input.ip === 'string' && input.ip.trim()) payload.ip = input.ip.trim()
  const ips = normalizeStringList(input.ips)
  if (ips.length > 0) payload.ips = ips

  if (input.cpu !== undefined) {
    if (!isRecord(input.cpu)) return null
    if (typeof input.cpu.usagePercent !== 'number' || !Number.isFinite(input.cpu.usagePercent)) return null
    if (!isFiniteNonNegative(input.cpu.cores)) return null
    const cpu: MonitorCpuMetric = {
      usagePercent: clampPercent(input.cpu.usagePercent),
      cores: Math.max(0, Math.floor(input.cpu.cores)),
    }
    if (typeof input.cpu.model === 'string' && input.cpu.model) cpu.model = input.cpu.model
    if (isFiniteNonNegative(input.cpu.speedMhz)) cpu.speedMhz = Math.round(input.cpu.speedMhz)
    if (typeof input.cpu.userPercent === 'number' && Number.isFinite(input.cpu.userPercent)) {
      cpu.userPercent = clampPercent(input.cpu.userPercent)
    }
    if (typeof input.cpu.systemPercent === 'number' && Number.isFinite(input.cpu.systemPercent)) {
      cpu.systemPercent = clampPercent(input.cpu.systemPercent)
    }
    if (typeof input.cpu.idlePercent === 'number' && Number.isFinite(input.cpu.idlePercent)) {
      cpu.idlePercent = clampPercent(input.cpu.idlePercent)
    }
    if (typeof input.cpu.irqPercent === 'number' && Number.isFinite(input.cpu.irqPercent)) {
      cpu.irqPercent = clampPercent(input.cpu.irqPercent)
    }
    if (Array.isArray(input.cpu.perCoreUsagePercent)) {
      cpu.perCoreUsagePercent = input.cpu.perCoreUsagePercent
        .filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
        .map((v) => clampPercent(v))
    }
    payload.cpu = cpu
  }

  if (input.load !== undefined) {
    const load = normalizeLoadMetric(input.load)
    if (load) payload.load = load
  }

  if (input.memory !== undefined) {
    if (!isRecord(input.memory)) return null
    if (!isFiniteNonNegative(input.memory.totalBytes) || !isFiniteNonNegative(input.memory.usedBytes)) return null
    const availableBytes = isFiniteNonNegative(input.memory.availableBytes)
      ? input.memory.availableBytes
      : Math.max(0, input.memory.totalBytes - input.memory.usedBytes)
    const rawPercent =
      typeof input.memory.usagePercent === 'number' && Number.isFinite(input.memory.usagePercent)
        ? input.memory.usagePercent
        : input.memory.totalBytes > 0
          ? (input.memory.usedBytes / input.memory.totalBytes) * 100
          : 0
    const memory: MonitorMemoryMetric = {
      totalBytes: input.memory.totalBytes,
      usedBytes: input.memory.usedBytes,
      availableBytes,
      usagePercent: clampPercent(rawPercent),
    }
    if (isFiniteNonNegative(input.memory.freeBytes)) memory.freeBytes = input.memory.freeBytes
    if (isFiniteNonNegative(input.memory.cachedBytes)) memory.cachedBytes = input.memory.cachedBytes
    if (isFiniteNonNegative(input.memory.activeBytes)) memory.activeBytes = input.memory.activeBytes
    if (isFiniteNonNegative(input.memory.wiredBytes)) memory.wiredBytes = input.memory.wiredBytes
    if (isFiniteNonNegative(input.memory.compressedBytes)) memory.compressedBytes = input.memory.compressedBytes
    if (isFiniteNonNegative(input.memory.swapTotalBytes)) memory.swapTotalBytes = input.memory.swapTotalBytes
    if (isFiniteNonNegative(input.memory.swapUsedBytes)) memory.swapUsedBytes = input.memory.swapUsedBytes
    if (isFiniteNonNegative(input.memory.swapFreeBytes)) memory.swapFreeBytes = input.memory.swapFreeBytes
    if (typeof input.memory.swapUsagePercent === 'number' && Number.isFinite(input.memory.swapUsagePercent)) {
      memory.swapUsagePercent = clampPercent(input.memory.swapUsagePercent)
    }
    payload.memory = memory
  }

  if (input.disks !== undefined) {
    if (!Array.isArray(input.disks)) return null
    payload.disks = input.disks.map(normalizeDiskMetric).filter((d): d is MonitorDiskMetric => d !== null)
  }

  if (input.diskIo !== undefined && Array.isArray(input.diskIo)) {
    payload.diskIo = input.diskIo.map(normalizeDiskIoMetric).filter((d): d is MonitorDiskIoMetric => d !== null)
  }

  if (input.network !== undefined) {
    if (!Array.isArray(input.network)) return null
    payload.network = input.network.map(normalizeNetworkMetric).filter((n): n is MonitorNetworkMetric => n !== null)
  }

  if (input.sockets !== undefined) {
    const sockets = normalizeSocketMetric(input.sockets)
    if (sockets) payload.sockets = sockets
  }

  if (input.ports !== undefined) {
    if (!Array.isArray(input.ports)) return null
    payload.ports = input.ports
      .map(normalizePortMetric)
      .filter((p): p is MonitorPortMetric => p !== null)
      .slice(0, MAX_COLLECTED_PORTS)
  }

  if (input.processes !== undefined) {
    const processes = normalizeProcessMetric(input.processes)
    if (processes) payload.processes = processes
  }

  if (input.fileDescriptors !== undefined) {
    const fileDescriptors = normalizeFileDescriptorMetric(input.fileDescriptors)
    if (fileDescriptors) payload.fileDescriptors = fileDescriptors
  }

  if (input.gpus !== undefined) {
    if (!Array.isArray(input.gpus)) return null
    payload.gpus = input.gpus
      .map((item, idx) => normalizeGpuMetric(item, idx))
      .filter((g): g is MonitorGpuMetric => g !== null)
  }

  return payload
}

export const validateStatusPayload = (input: unknown): MonitorStatusPayload | null => {
  if (!isRecord(input)) return null
  if (input.schemaVersion !== MONITOR_SCHEMA_VERSION) return null
  if (!isValidNodeId(input.nodeId)) return null
  if (typeof input.ts !== 'number' || !Number.isFinite(input.ts) || input.ts <= 0) return null
  if (input.status !== 'online' && input.status !== 'offline') return null
  return {
    schemaVersion: MONITOR_SCHEMA_VERSION,
    ts: input.ts,
    nodeId: input.nodeId,
    status: input.status,
    source: normalizeSource(input.source),
  }
}

export const computeNodeStatus = (
  snapshot: Pick<NodeSnapshot, 'explicitStatus' | 'lastSeenTs' | 'intervalSec'>,
  now: number,
): NodeOnlineState => {
  if (snapshot.explicitStatus === 'offline') {
    return 'offline'
  }
  const timeoutMs = Math.max((snapshot.intervalSec || DEFAULT_INTERVAL_SEC) * 3, MIN_STALE_TIMEOUT_SEC) * 1000
  if (now - snapshot.lastSeenTs > timeoutMs) {
    return 'stale'
  }
  return 'online'
}

export const getDefaultConsumerConfig = (): ConsumerConfig => ({
  connectionId: '',
  topicPrefix: DEFAULT_MONITOR_SUBSCRIBE_TOPIC,
  subscribeTopics: [DEFAULT_MONITOR_SUBSCRIBE_TOPIC],
  customTopics: [],
  windowMinutes: 1,
  thresholds: { ...DEFAULT_THRESHOLDS },
  decryptEnabled: false,
  decryptKey: '',
})

export const DEFAULT_CONSUMER_SOURCE_ID = 'default'

export const makeNodeKey = (sourceId: string | undefined, nodeId: string): string =>
  sourceId ? `${sourceId}::${nodeId}` : nodeId

export const normalizeConsumerSource = (raw: Partial<ConsumerSourceConfig>): ConsumerSourceConfig => {
  const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : DEFAULT_CONSUMER_SOURCE_ID
  const connectionId = typeof raw.connectionId === 'string' ? raw.connectionId.trim() : ''
  const customTopics = Array.isArray(raw.customTopics) ? normalizeCustomTopicList(raw.customTopics) : []
  const subscribeTopics: string[] = Array.isArray(raw.subscribeTopics)
    ? normalizeCustomTopicList(raw.subscribeTopics)
    : []
  const decryptEnabled = raw.decryptEnabled === true
  const decryptKey = typeof raw.decryptKey === 'string' ? raw.decryptKey : ''
  if (decryptEnabled) {
    if (!decryptKey) {
      throw new Error('Encryption key is required')
    }
    if (/\s/.test(decryptKey)) {
      throw new Error('Encryption key cannot contain spaces or whitespace')
    }
  }
  return {
    id,
    connectionId,
    subscribeTopics,
    customTopics,
    decryptEnabled,
    decryptKey,
    enabled: raw.enabled !== false,
    ...(typeof raw.label === 'string' && raw.label.trim() ? { label: raw.label.trim() } : {}),
  }
}

export const REALTIME_HISTORY_POINTS = 60

export const mergeNodeHistoryPoints = (
  existing: NodeHistoryPoint[],
  incoming: NodeHistoryPoint[],
  windowMinutes: MonitorWindowMinutes,
  now: number = Date.now(),
  maxPoints: number = MAX_HISTORY_POINTS,
): NodeHistoryPoint[] => {
  let merged: NodeHistoryPoint[]
  if (incoming.length === 0) {
    merged = existing.slice()
  } else {
    let outOfOrder = false
    let lastTs = existing.length > 0 ? existing[existing.length - 1].ts : -Infinity
    for (const point of incoming) {
      if (point.ts < lastTs) {
        outOfOrder = true
        break
      }
      lastTs = point.ts
    }
    merged = existing.concat(incoming)
    if (outOfOrder) {
      merged.sort((a, b) => a.ts - b.ts)
    }
  }
  const limit = windowMinutes === 0 ? REALTIME_HISTORY_POINTS : Math.max(1, Math.floor(maxPoints))
  if (windowMinutes > 0) {
    const cutoff = now - windowMinutes * 60 * 1000
    merged = merged.filter((point) => point.ts >= cutoff)
  }
  return merged.length > limit ? merged.slice(-limit) : merged
}

export const getDefaultConsumerSources = (legacy?: Partial<ConsumerConfig>): ConsumerSourceConfig[] => {
  if (!legacy) return []
  const cfg = legacy
  if (cfg.connectionId) {
    try {
      return [
        normalizeConsumerSource({
          id: DEFAULT_CONSUMER_SOURCE_ID,
          connectionId: cfg.connectionId,
          subscribeTopics:
            Array.isArray(cfg.subscribeTopics) && cfg.subscribeTopics.length > 0
              ? cfg.subscribeTopics
              : [cfg.topicPrefix || DEFAULT_MONITOR_SUBSCRIBE_TOPIC],
          customTopics: cfg.customTopics || [],
          decryptEnabled: cfg.decryptEnabled === true,
          decryptKey: cfg.decryptKey || '',
          enabled: true,
        }),
      ]
    } catch {
      return []
    }
  }
  return []
}
