import {
  DEFAULT_INTERVAL_SEC,
  MAX_HISTORY_POINTS,
  MonitorMetricsPayload,
  MonitorStatusPayload,
  MonitorTimelineMessage,
  MonitorWindowMinutes,
  NodeDecryptState,
  NodeHistoryPoint,
  NodeOnlineState,
  NodeRawMessage,
  NodeSnapshot,
  computeNodeStatus,
  countActivePorts,
  extractHostIpsFromMetrics,
  makeNodeKey,
  validateMetricsPayload,
  validateStatusPayload,
} from '@/utils/monitorProtocol'

export const MAX_MONITOR_FRAME_BYTES = 512 * 1024
const DEFAULT_LIMITS = { nodes: 512, bytes: 64 * 1024 * 1024, idleMs: 24 * 60 * 60 * 1000 }
// Reserve space for plaintext even before a locked envelope is decrypted.
const messageBytes = (msg: NodeRawMessage) =>
  Buffer.byteLength(msg.topic) + Buffer.byteLength(msg.rawPayload) * (msg.encrypted ? 2 : 1)
const MAX_RAW_MESSAGES_PER_NODE = 300
const MAX_NODE_MESSAGES_VIEW = 100
const MAX_WINDOW_MESSAGES = 600
const REALTIME_WINDOW_MESSAGES = 60
const REALTIME_HISTORY_POINTS = 60

export interface RawPayloadMeta {
  encrypted: boolean
  decryptState: NodeDecryptState
  rawPayload: string
  decryptedPayload?: string
}

interface NodeEntry {
  snapshot: NodeSnapshot
  history: NodeHistoryPoint[]
  messages: NodeRawMessage[]
  bytes: number
  touched: number
}

const STATUS_SORT_WEIGHT: Record<NodeOnlineState, number> = {
  online: 0,
  stale: 1,
  offline: 2,
}

const calcMaxDiskPercent = (payload: MonitorMetricsPayload): number | null => {
  if (!payload.disks || payload.disks.length === 0) return null
  return payload.disks.reduce((max, disk) => Math.max(max, disk.usagePercent), 0)
}

const calcGpuSummary = (payload: MonitorMetricsPayload): { gpuCount: number; maxGpuPercent: number | null } => {
  if (!payload.gpus || payload.gpus.length === 0) {
    return { gpuCount: 0, maxGpuPercent: null }
  }
  const usages = payload.gpus
    .map((g) => g.usagePercent)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
  return {
    gpuCount: payload.gpus.length,
    maxGpuPercent: usages.length > 0 ? Math.max(...usages) : null,
  }
}

const calcTotalNetworkRate = (payload: MonitorMetricsPayload): { rx: number; tx: number } => {
  if (!payload.network || payload.network.length === 0) return { rx: 0, tx: 0 }
  let rx = 0
  let tx = 0
  for (const iface of payload.network) {
    rx += iface.rxBytesPerSec
    tx += iface.txBytesPerSec
  }
  return { rx, tx }
}

const round2 = (value: number): number => (Number.isFinite(value) ? Math.max(0, Number(value.toFixed(2))) : 0)

const calcDiskIoSummary = (
  payload: MonitorMetricsPayload,
): {
  readBytesPerSec: number
  writeBytesPerSec: number
  totalBytesPerSec: number
  iops: number
} => {
  if (!payload.diskIo || payload.diskIo.length === 0) {
    return { readBytesPerSec: 0, writeBytesPerSec: 0, totalBytesPerSec: 0, iops: 0 }
  }
  let readBytesPerSec = 0
  let writeBytesPerSec = 0
  let totalBytesPerSec = 0
  let iops = 0
  for (const item of payload.diskIo) {
    const read = Number.isFinite(item.readBytesPerSec) ? (item.readBytesPerSec as number) : 0
    const write = Number.isFinite(item.writeBytesPerSec) ? (item.writeBytesPerSec as number) : 0
    const total = Number.isFinite(item.totalBytesPerSec) ? (item.totalBytesPerSec as number) : read + write
    const itemIops = Number.isFinite(item.iops) ? (item.iops as number) : 0
    readBytesPerSec += read
    writeBytesPerSec += write
    totalBytesPerSec += total
    iops += itemIops
  }
  return {
    readBytesPerSec: Math.round(readBytesPerSec),
    writeBytesPerSec: Math.round(writeBytesPerSec),
    totalBytesPerSec: Math.round(totalBytesPerSec),
    iops: round2(iops),
  }
}

const calcNetErrorsTotal = (payload: MonitorMetricsPayload): number => {
  if (!payload.network || payload.network.length === 0) return 0
  let errors = 0
  for (const iface of payload.network) {
    errors += (iface.rxErrorsTotal ?? 0) + (iface.txErrorsTotal ?? 0)
  }
  return Math.max(0, Math.round(errors))
}

interface SourceMeta {
  sourceId?: string
  sourceLabel?: string
}

const buildEmptySnapshot = (nodeId: string, now: number, meta?: SourceMeta): NodeSnapshot => ({
  ...(meta?.sourceId
    ? { key: makeNodeKey(meta.sourceId, nodeId), sourceId: meta.sourceId, sourceLabel: meta.sourceLabel }
    : {}),
  nodeId,
  hostname: nodeId,
  platform: 'unknown',
  osVersion: '',
  arch: '',
  source: 'local',
  intervalSec: DEFAULT_INTERVAL_SEC,
  uptimeSec: 0,
  lastSeenTs: now,
  explicitStatus: 'online',
  status: 'online',
  cpuPercent: null,
  memPercent: null,
  memUsedBytes: null,
  memTotalBytes: null,
  maxDiskPercent: null,
  gpuCount: 0,
  maxGpuPercent: null,
  portCount: 0,
  rxBytesPerSec: 0,
  txBytesPerSec: 0,
})

const restrictedSnapshot = (
  old: NodeSnapshot,
  decryptState: 'locked' | 'failed',
  decryptError?: string,
): NodeSnapshot => ({
  ...buildEmptySnapshot(old.nodeId, old.lastSeenTs, old),
  encrypted: true,
  decryptState,
  decryptError,
  lastRawPayload: old.encrypted ? old.lastRawPayload : undefined,
})

/**
 * In-memory ring buffer storing the latest snapshot, bounded trend points,
 * and bounded raw/decrypted wire messages per node.
 * Keeps live monitoring off SQLite and out of `MessageEntity`.
 */
export class MonitorRingBuffer {
  private entries = new Map<string, NodeEntry>()
  private readonly maxPoints: number

  // Rotate across nodes with older frames before evicting any current snapshot.
  private trimmable = new Set<NodeEntry>()
  private bytes = 0
  private readonly limits: typeof DEFAULT_LIMITS

  constructor(maxPoints = MAX_HISTORY_POINTS, limits: Partial<typeof DEFAULT_LIMITS> = {}) {
    this.limits = { ...DEFAULT_LIMITS, ...limits }
    this.maxPoints = Math.max(1, Math.floor(maxPoints))
  }

  private remove(key: string) {
    const entry = this.entries.get(key)
    if (!entry) return
    this.trimmable.delete(entry)
    this.bytes -= entry.bytes
    this.entries.delete(key)
  }

  private trimFrame(entry: NodeEntry) {
    const removed = messageBytes(entry.messages.shift()!)
    entry.bytes -= removed
    this.bytes -= removed
    this.trimmable.delete(entry)
    if (entry.messages.length > 1) this.trimmable.add(entry)
  }

  // Map iteration order is local arrival order, independent of producer clocks.
  private put(key: string, entry: NodeEntry) {
    entry.touched = Date.now()
    this.entries.delete(key)
    this.entries.set(key, entry)
    while (this.bytes > this.limits.bytes && this.trimmable.size) {
      this.trimFrame(this.trimmable.values().next().value!)
    }
    while (this.entries.size > this.limits.nodes || this.bytes > this.limits.bytes) {
      const oldest = this.entries.keys().next().value
      if (oldest === undefined) break
      this.remove(oldest)
    }
  }

  public recordMessage(nodeId: string, msg: NodeRawMessage, sourceId?: string, sourceLabel?: string): void {
    const size = messageBytes(msg)
    if (Buffer.byteLength(msg.rawPayload) > MAX_MONITOR_FRAME_BYTES || size > this.limits.bytes) return
    const key = makeNodeKey(sourceId, nodeId)
    let entry = this.entries.get(key)
    if (!entry) {
      entry = {
        snapshot: buildEmptySnapshot(nodeId, msg.ts, { sourceId, sourceLabel }),
        history: [],
        messages: [],
        bytes: 0,
        touched: Date.now(),
      }
    }
    if (sourceLabel) entry.snapshot.sourceLabel = sourceLabel
    entry.messages.push(msg)
    if (entry.messages.length > 1) this.trimmable.add(entry)
    entry.bytes += size
    this.bytes += size
    // A busy node must not consume the entire global budget.
    while (
      entry.messages.length > 1 &&
      (entry.messages.length > MAX_RAW_MESSAGES_PER_NODE || entry.bytes > Math.min(8 * 1024 * 1024, this.limits.bytes))
    ) {
      this.trimFrame(entry)
    }
    this.put(key, entry)
  }

  public getNodeMessages(nodeId: string, sourceId?: string): NodeRawMessage[] {
    const entry = this.entries.get(makeNodeKey(sourceId, nodeId))
    if (!entry) return []
    return entry.messages.slice(-MAX_NODE_MESSAGES_VIEW).reverse()
  }

  public getNodeMessagesByKey(nodeKey: string): NodeRawMessage[] {
    const entry = this.entries.get(nodeKey)
    if (!entry) return []
    return entry.messages.slice(-MAX_NODE_MESSAGES_VIEW).reverse()
  }

  public getHistoryByKey(
    nodeKey: string,
    windowMinutes: MonitorWindowMinutes,
    now: number = Date.now(),
  ): NodeHistoryPoint[] {
    const entry = this.entries.get(nodeKey)
    if (!entry) return []
    if (windowMinutes === 0) {
      return entry.history.slice(-REALTIME_HISTORY_POINTS)
    }
    const cutoff = now - windowMinutes * 60 * 1000
    return entry.history.filter((point) => point.ts >= cutoff)
  }

  public getAllHistories(
    windowMinutes: MonitorWindowMinutes,
    now: number = Date.now(),
  ): Record<string, NodeHistoryPoint[]> {
    const result: Record<string, NodeHistoryPoint[]> = {}
    const cutoff = windowMinutes > 0 ? now - windowMinutes * 60 * 1000 : -Infinity
    for (const [entryKey, entry] of this.entries.entries()) {
      result[entryKey] =
        windowMinutes === 0
          ? entry.history.slice(-REALTIME_HISTORY_POINTS)
          : entry.history.filter((point) => point.ts >= cutoff)
    }
    return result
  }

  public getWindowMessages(windowMinutes: MonitorWindowMinutes, now: number = Date.now()): MonitorTimelineMessage[] {
    const cutoff = windowMinutes > 0 ? now - windowMinutes * 60 * 1000 : -Infinity
    const collected: MonitorTimelineMessage[] = []
    for (const [entryKey, entry] of this.entries.entries()) {
      const nodeId = entry.snapshot.nodeId
      const hostname = entry.snapshot.hostname || nodeId
      for (let i = 0; i < entry.messages.length; i += 1) {
        const msg = entry.messages[i]
        if (windowMinutes > 0 && msg.ts < cutoff) continue
        collected.push({
          ...msg,
          id: `${entryKey}-${msg.ts}-${i}`,
          nodeId,
          nodeKey: entryKey,
          sourceId: entry.snapshot.sourceId,
          sourceLabel: entry.snapshot.sourceLabel,
          hostname,
          sizeBytes: Buffer.byteLength(msg.rawPayload || '', 'utf8'),
        })
      }
    }
    collected.sort((a, b) => a.ts - b.ts || a.id.localeCompare(b.id))
    const cap = windowMinutes === 0 ? REALTIME_WINDOW_MESSAGES : MAX_WINDOW_MESSAGES
    return collected.length > cap ? collected.slice(-cap) : collected
  }

  public upsertMetrics(
    payload: MonitorMetricsPayload,
    now: number = Date.now(),
    rawMeta?: RawPayloadMeta,
    sourceId?: string,
    sourceLabel?: string,
  ): NodeSnapshot {
    const net = calcTotalNetworkRate(payload)
    const diskIoSummary = calcDiskIoSummary(payload)
    const netErrorsTotal = calcNetErrorsTotal(payload)
    const maxDiskPercent = calcMaxDiskPercent(payload)
    const gpuSummary = calcGpuSummary(payload)
    const portCount = countActivePorts(payload.ports).total
    const hostIps = extractHostIpsFromMetrics(payload)
    const entryKey = makeNodeKey(sourceId, payload.nodeId)
    const existing = this.entries.get(entryKey)
    const lastSeenTs = Math.max(now, payload.ts)

    const snapshot: NodeSnapshot = {
      ...(sourceId ? { key: entryKey, sourceId, sourceLabel } : {}),
      nodeId: payload.nodeId,
      hostname: payload.hostname,
      platform: payload.platform,
      osVersion: payload.osVersion,
      arch: payload.arch,
      ...(hostIps.ip ? { ip: hostIps.ip } : {}),
      ...(hostIps.ips ? { ips: hostIps.ips } : {}),
      source: payload.source,
      intervalSec: payload.intervalSec || DEFAULT_INTERVAL_SEC,
      uptimeSec: payload.uptimeSec,
      lastSeenTs,
      explicitStatus: 'online',
      status: 'online',
      latestMetrics: payload,
      cpuPercent: payload.cpu ? payload.cpu.usagePercent : null,
      memPercent: payload.memory ? payload.memory.usagePercent : null,
      memUsedBytes: payload.memory ? payload.memory.usedBytes : null,
      memTotalBytes: payload.memory ? payload.memory.totalBytes : null,
      maxDiskPercent,
      gpuCount: gpuSummary.gpuCount,
      maxGpuPercent: gpuSummary.maxGpuPercent,
      portCount,
      rxBytesPerSec: net.rx,
      txBytesPerSec: net.tx,
      ...(rawMeta
        ? {
            encrypted: rawMeta.encrypted,
            decryptState: rawMeta.decryptState,
            decryptError: undefined,
            lastRawPayload: rawMeta.rawPayload,
            lastDecryptedPayload: rawMeta.decryptedPayload,
          }
        : {
            encrypted: existing?.snapshot.encrypted,
            decryptState: existing?.snapshot.decryptState ?? 'plaintext',
            decryptError: undefined,
            lastRawPayload: existing?.snapshot.lastRawPayload,
            lastDecryptedPayload: existing?.snapshot.lastDecryptedPayload,
          }),
    }
    snapshot.status = computeNodeStatus(snapshot, now)

    const point: NodeHistoryPoint = {
      ts: payload.ts,
      cpuPercent: snapshot.cpuPercent,
      cpuUserPercent: payload.cpu?.userPercent ?? null,
      cpuSystemPercent: payload.cpu?.systemPercent ?? null,
      memPercent: snapshot.memPercent,
      memUsedBytes: snapshot.memUsedBytes,
      memAvailableBytes: payload.memory?.availableBytes ?? null,
      swapUsedBytes: payload.memory?.swapUsedBytes ?? null,
      rxBytesPerSec: net.rx,
      txBytesPerSec: net.tx,
      maxDiskPercent,
      maxGpuPercent: gpuSummary.maxGpuPercent,
      diskReadBytesPerSec: diskIoSummary.readBytesPerSec,
      diskWriteBytesPerSec: diskIoSummary.writeBytesPerSec,
      diskTotalBytesPerSec: diskIoSummary.totalBytesPerSec,
      diskIops: diskIoSummary.iops,
      processCount: payload.processes?.total ?? null,
      threadCount: payload.processes?.threads ?? null,
      tcpEstablished: payload.sockets?.tcpEstablished ?? null,
      tcpTimeWait: payload.sockets?.tcpTimeWait ?? null,
      processorQueueLength: payload.load?.processorQueueLength ?? null,
      netErrorsTotal,
    }

    if (existing) {
      this.put(entryKey, existing)
      existing.snapshot = snapshot
      existing.history.push(point)
      if (existing.history.length > this.maxPoints) {
        existing.history.splice(0, existing.history.length - this.maxPoints)
      }
    } else {
      this.put(entryKey, {
        snapshot,
        history: [point],
        messages: [],
        bytes: 0,
        touched: Date.now(),
      })
    }
    return snapshot
  }

  public upsertStatus(
    payload: MonitorStatusPayload,
    now: number = Date.now(),
    rawMeta?: RawPayloadMeta,
    sourceId?: string,
    sourceLabel?: string,
  ): NodeSnapshot {
    const entryKey = makeNodeKey(sourceId, payload.nodeId)
    const existing = this.entries.get(entryKey)
    if (existing && sourceLabel) existing.snapshot.sourceLabel = sourceLabel
    if (existing) {
      existing.snapshot = {
        ...existing.snapshot,
        explicitStatus: payload.status,
        lastSeenTs: payload.status === 'online' ? Math.max(now, payload.ts) : existing.snapshot.lastSeenTs,
        source: payload.source,
        ...(rawMeta
          ? {
              encrypted: rawMeta.encrypted,
              decryptState: rawMeta.decryptState,
              decryptError: undefined,
              lastRawPayload: rawMeta.rawPayload,
              lastDecryptedPayload: rawMeta.decryptedPayload,
            }
          : {}),
      }
      existing.snapshot.status = computeNodeStatus(existing.snapshot, now)
      this.put(entryKey, existing)
      return existing.snapshot
    }

    const snapshot: NodeSnapshot = {
      ...buildEmptySnapshot(payload.nodeId, Math.max(now, payload.ts), { sourceId, sourceLabel }),
      source: payload.source,
      explicitStatus: payload.status,
      status: payload.status === 'offline' ? 'offline' : 'online',
      ...(rawMeta
        ? {
            encrypted: rawMeta.encrypted,
            decryptState: rawMeta.decryptState,
            decryptError: undefined,
            lastRawPayload: rawMeta.rawPayload,
            lastDecryptedPayload: rawMeta.decryptedPayload,
          }
        : { decryptState: 'plaintext' }),
    }
    this.put(entryKey, {
      snapshot,
      history: [],
      messages: [],
      bytes: 0,
      touched: Date.now(),
    })
    return snapshot
  }

  public upsertEncryptedState(
    nodeId: string,
    rawPayload: string,
    decryptState: 'locked' | 'failed',
    decryptError: string | undefined,
    now: number = Date.now(),
    sourceId?: string,
    sourceLabel?: string,
  ): NodeSnapshot {
    const entryKey = makeNodeKey(sourceId, nodeId)
    const existing = this.entries.get(entryKey)
    const snapshot: NodeSnapshot = {
      ...buildEmptySnapshot(nodeId, now, { sourceId, sourceLabel: sourceLabel ?? existing?.snapshot.sourceLabel }),
      encrypted: true,
      decryptState,
      decryptError,
      lastRawPayload: rawPayload,
    }
    const entry = existing ?? { snapshot, history: [], messages: [], bytes: 0, touched: now }
    entry.snapshot = snapshot
    entry.history = []
    for (const msg of entry.messages) {
      if (msg.encrypted && msg.decryptedPayload !== undefined) {
        msg.decryptedPayload = undefined
        msg.decryptState = decryptState
        msg.decryptError = decryptError
      }
    }
    this.put(entryKey, entry)
    return snapshot
  }

  /**
   * Re-evaluates cached encrypted raw messages after the consumer toggles decryption
   * or updates its decryption key, unlocking or re-locking nodes live without reconnecting.
   */
  public reprocessEncryptedMessages(
    decryptEnabled: boolean,
    decryptKey: string,
    decryptFn: (envelope: unknown, passphrase: string) => string,
  ): boolean {
    return this.reprocessWithKeyResolver(
      (sourceId) => (!sourceId ? { enabled: decryptEnabled, key: decryptEnabled ? decryptKey || '' : '' } : null),
      decryptFn,
    )
  }

  public reprocessWithKeyResolver(
    resolveForSource: (sourceId?: string) => { enabled: boolean; key: string } | null,
    decryptFn: (envelope: unknown, passphrase: string) => string,
  ): boolean {
    let changed = false
    for (const entry of this.entries.values()) {
      const nodeId = entry.snapshot.nodeId
      const resolved = resolveForSource(entry.snapshot.sourceId)
      if (!resolved) continue
      const decryptEnabled = resolved.enabled && Boolean(resolved.key)
      const key = resolved.key
      const hasEncrypted = entry.messages.some((m) => m.encrypted) || entry.snapshot.encrypted === true
      if (!hasEncrypted) continue

      if (!decryptEnabled) {
        for (const msg of entry.messages) {
          if (msg.encrypted) {
            if (msg.decryptState !== 'locked' || msg.decryptedPayload !== undefined || msg.decryptError !== undefined) {
              msg.decryptState = 'locked'
              msg.decryptedPayload = undefined
              msg.decryptError = undefined
              changed = true
            }
          }
        }
        if (
          entry.snapshot.encrypted ||
          (entry.snapshot.latestMetrics && entry.messages.some((m) => m.encrypted && m.kind === 'metrics'))
        ) {
          entry.snapshot = restrictedSnapshot(entry.snapshot, 'locked')
          entry.history = []
          changed = true
        }
        continue
      }

      let latestMetricsPayload: { payload: MonitorMetricsPayload; raw: string; decrypted: string } | null = null
      let latestStatusPayload: { payload: MonitorStatusPayload; raw: string; decrypted: string } | null = null
      let lastError: string | undefined
      let lastEncryptedMsg: NodeRawMessage | null = null
      const rebuiltHistory: NodeHistoryPoint[] = []

      for (const msg of entry.messages) {
        if (!msg.encrypted) continue
        lastEncryptedMsg = msg
        changed = true
        try {
          const decrypted = decryptFn(JSON.parse(msg.rawPayload), key)
          const parsed: unknown = JSON.parse(decrypted)
          if (msg.kind === 'metrics') {
            const metrics = validateMetricsPayload(parsed)
            if (!metrics || metrics.nodeId !== nodeId) throw new Error('Invalid monitor payload or node ID')
            latestMetricsPayload = { payload: metrics, raw: msg.rawPayload, decrypted }
            const net = calcTotalNetworkRate(metrics)
            rebuiltHistory.push({
              ts: metrics.ts,
              cpuPercent: metrics.cpu?.usagePercent ?? null,
              memPercent: metrics.memory?.usagePercent ?? null,
              memUsedBytes: metrics.memory?.usedBytes ?? null,
              rxBytesPerSec: net.rx,
              txBytesPerSec: net.tx,
              maxDiskPercent: calcMaxDiskPercent(metrics),
            })
          } else {
            const status = validateStatusPayload(parsed)
            if (!status || status.nodeId !== nodeId) throw new Error('Invalid monitor payload or node ID')
            latestStatusPayload = { payload: status, raw: msg.rawPayload, decrypted }
          }
          msg.decryptState = 'decrypted'
          msg.decryptedPayload = decrypted
          msg.decryptError = undefined
        } catch (err) {
          lastError = err instanceof Error ? err.message : String(err)
          msg.decryptState = 'failed'
          msg.decryptedPayload = undefined
          msg.decryptError = lastError
        }
      }

      if (latestMetricsPayload) {
        const p = latestMetricsPayload.payload
        const net = calcTotalNetworkRate(p)
        const maxDiskPercent = calcMaxDiskPercent(p)
        const gpuSummary = calcGpuSummary(p)
        const portCount = countActivePorts(p.ports).total
        const hostIps = extractHostIpsFromMetrics(p)
        entry.history = rebuiltHistory.slice(-this.maxPoints)
        const lastSeenTs = Math.max(entry.snapshot.lastSeenTs, p.ts)
        entry.snapshot = {
          ...buildEmptySnapshot(nodeId, lastSeenTs, entry.snapshot),
          nodeId,
          hostname: p.hostname,
          platform: p.platform,
          osVersion: p.osVersion,
          arch: p.arch,
          ...(hostIps.ip ? { ip: hostIps.ip } : {}),
          ...(hostIps.ips ? { ips: hostIps.ips } : {}),
          source: p.source,
          intervalSec: p.intervalSec || DEFAULT_INTERVAL_SEC,
          uptimeSec: p.uptimeSec,
          lastSeenTs,
          explicitStatus: latestStatusPayload ? latestStatusPayload.payload.status : 'online',
          status: 'online',
          latestMetrics: p,
          cpuPercent: p.cpu ? p.cpu.usagePercent : null,
          memPercent: p.memory ? p.memory.usagePercent : null,
          memUsedBytes: p.memory ? p.memory.usedBytes : null,
          memTotalBytes: p.memory ? p.memory.totalBytes : null,
          maxDiskPercent,
          gpuCount: gpuSummary.gpuCount,
          maxGpuPercent: gpuSummary.maxGpuPercent,
          portCount,
          rxBytesPerSec: net.rx,
          txBytesPerSec: net.tx,
          encrypted: true,
          decryptState: 'decrypted',
          decryptError: undefined,
          lastRawPayload: lastEncryptedMsg?.rawPayload ?? latestMetricsPayload.raw,
          lastDecryptedPayload: latestMetricsPayload.decrypted,
        }
        entry.snapshot.status = computeNodeStatus(entry.snapshot, Date.now())
      } else if (latestStatusPayload) {
        entry.history = []
        entry.snapshot = {
          ...buildEmptySnapshot(nodeId, entry.snapshot.lastSeenTs, entry.snapshot),
          explicitStatus: latestStatusPayload.payload.status,
          source: latestStatusPayload.payload.source,
          encrypted: true,
          decryptState: 'decrypted',
          decryptError: undefined,
          lastRawPayload: lastEncryptedMsg?.rawPayload ?? latestStatusPayload.raw,
          lastDecryptedPayload: latestStatusPayload.decrypted,
        }
        entry.snapshot.status = computeNodeStatus(entry.snapshot, Date.now())
      } else if (lastEncryptedMsg || entry.snapshot.encrypted) {
        changed = true
        entry.snapshot = restrictedSnapshot(entry.snapshot, 'failed', lastError ?? 'Decryption failed')
        entry.history = []
      }
    }
    return changed
  }

  public refreshOnlineStates(now: number = Date.now()): boolean {
    let changed = false
    for (const [key, entry] of this.entries) {
      if (now - entry.touched > this.limits.idleMs) {
        this.remove(key)
        changed = true
        continue
      }
      const nextStatus = computeNodeStatus(entry.snapshot, now)
      if (nextStatus !== entry.snapshot.status) {
        entry.snapshot = { ...entry.snapshot, status: nextStatus }
        changed = true
      }
    }
    return changed
  }

  public getSnapshots(now: number = Date.now()): NodeSnapshot[] {
    this.refreshOnlineStates(now)
    return Array.from(this.entries.values())
      .map((entry) => entry.snapshot)
      .sort((a, b) => {
        const weightDiff = STATUS_SORT_WEIGHT[a.status] - STATUS_SORT_WEIGHT[b.status]
        if (weightDiff !== 0) return weightDiff
        return a.nodeId.localeCompare(b.nodeId)
      })
  }

  public getHistory(
    nodeId: string,
    windowMinutes: MonitorWindowMinutes,
    now: number = Date.now(),
    sourceId?: string,
  ): NodeHistoryPoint[] {
    const entry = this.entries.get(makeNodeKey(sourceId, nodeId))
    if (!entry) return []
    if (windowMinutes === 0) {
      return entry.history.slice(-REALTIME_HISTORY_POINTS)
    }
    const cutoff = now - windowMinutes * 60 * 1000
    return entry.history.filter((point) => point.ts >= cutoff)
  }

  public clearBySource(sourceId: string | undefined): number {
    let removed = 0
    for (const [key, entry] of this.entries.entries()) {
      if (entry.snapshot.sourceId === sourceId) {
        this.remove(key)
        removed++
      }
    }
    return removed
  }

  public clear(onlyOffline: boolean, now: number = Date.now()): number {
    this.refreshOnlineStates(now)
    if (!onlyOffline) {
      const count = this.entries.size
      this.entries.clear()
      this.trimmable.clear()
      this.bytes = 0
      return count
    }
    let removed = 0
    for (const [nodeId, entry] of this.entries.entries()) {
      if (entry.snapshot.status !== 'online') {
        this.remove(nodeId)
        removed++
      }
    }
    return removed
  }
}
