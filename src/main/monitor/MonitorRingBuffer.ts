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
  validateMetricsPayload,
  validateStatusPayload,
} from '@/utils/monitorProtocol'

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

const buildEmptySnapshot = (nodeId: string, now: number): NodeSnapshot => ({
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
  rxBytesPerSec: 0,
  txBytesPerSec: 0,
})

/**
 * In-memory ring buffer storing the latest snapshot, bounded trend points,
 * and bounded raw/decrypted wire messages per node.
 * Keeps live monitoring off SQLite and out of `MessageEntity`.
 */
export class MonitorRingBuffer {
  private entries = new Map<string, NodeEntry>()
  private readonly maxPoints: number

  constructor(maxPoints = MAX_HISTORY_POINTS) {
    this.maxPoints = Math.max(1, Math.floor(maxPoints))
  }

  public recordMessage(nodeId: string, msg: NodeRawMessage): void {
    let entry = this.entries.get(nodeId)
    if (!entry) {
      entry = {
        snapshot: buildEmptySnapshot(nodeId, msg.ts),
        history: [],
        messages: [],
      }
      this.entries.set(nodeId, entry)
    }
    entry.messages.push(msg)
    if (entry.messages.length > MAX_RAW_MESSAGES_PER_NODE) {
      entry.messages.splice(0, entry.messages.length - MAX_RAW_MESSAGES_PER_NODE)
    }
  }

  public getNodeMessages(nodeId: string): NodeRawMessage[] {
    const entry = this.entries.get(nodeId)
    if (!entry) return []
    return entry.messages.slice(-MAX_NODE_MESSAGES_VIEW).reverse()
  }

  public getWindowMessages(windowMinutes: MonitorWindowMinutes, now: number = Date.now()): MonitorTimelineMessage[] {
    const cutoff = windowMinutes > 0 ? now - windowMinutes * 60 * 1000 : -Infinity
    const collected: MonitorTimelineMessage[] = []
    for (const [nodeId, entry] of this.entries.entries()) {
      const hostname = entry.snapshot.hostname || nodeId
      for (let i = 0; i < entry.messages.length; i += 1) {
        const msg = entry.messages[i]
        if (windowMinutes > 0 && msg.ts < cutoff) continue
        collected.push({
          ...msg,
          id: `${nodeId}-${msg.ts}-${i}`,
          nodeId,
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
  ): NodeSnapshot {
    const net = calcTotalNetworkRate(payload)
    const maxDiskPercent = calcMaxDiskPercent(payload)
    const existing = this.entries.get(payload.nodeId)
    const lastSeenTs = Math.max(now, payload.ts)

    const snapshot: NodeSnapshot = {
      nodeId: payload.nodeId,
      hostname: payload.hostname,
      platform: payload.platform,
      osVersion: payload.osVersion,
      arch: payload.arch,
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
      memPercent: snapshot.memPercent,
      memUsedBytes: snapshot.memUsedBytes,
      rxBytesPerSec: net.rx,
      txBytesPerSec: net.tx,
      maxDiskPercent,
    }

    if (existing) {
      existing.snapshot = snapshot
      existing.history.push(point)
      if (existing.history.length > this.maxPoints) {
        existing.history.splice(0, existing.history.length - this.maxPoints)
      }
    } else {
      this.entries.set(payload.nodeId, {
        snapshot,
        history: [point],
        messages: [],
      })
    }
    return snapshot
  }

  public upsertStatus(payload: MonitorStatusPayload, now: number = Date.now(), rawMeta?: RawPayloadMeta): NodeSnapshot {
    const existing = this.entries.get(payload.nodeId)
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
      return existing.snapshot
    }

    const snapshot: NodeSnapshot = {
      ...buildEmptySnapshot(payload.nodeId, Math.max(now, payload.ts)),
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
    this.entries.set(payload.nodeId, {
      snapshot,
      history: [],
      messages: [],
    })
    return snapshot
  }

  public upsertEncryptedState(
    nodeId: string,
    rawPayload: string,
    decryptState: 'locked' | 'failed',
    decryptError: string | undefined,
    now: number = Date.now(),
  ): NodeSnapshot {
    const existing = this.entries.get(nodeId)
    const snapshot: NodeSnapshot = {
      ...(existing ? existing.snapshot : buildEmptySnapshot(nodeId, now)),
      lastSeenTs: now,
      explicitStatus: 'online',
      status: 'online',
      encrypted: true,
      decryptState,
      decryptError,
      lastRawPayload: rawPayload,
      lastDecryptedPayload: undefined,
      latestMetrics: undefined,
      cpuPercent: null,
      memPercent: null,
      memUsedBytes: null,
      memTotalBytes: null,
      maxDiskPercent: null,
      rxBytesPerSec: 0,
      txBytesPerSec: 0,
    }
    snapshot.status = computeNodeStatus(snapshot, now)
    if (existing) {
      existing.snapshot = snapshot
    } else {
      this.entries.set(nodeId, {
        snapshot,
        history: [],
        messages: [],
      })
    }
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
    let changed = false
    for (const [nodeId, entry] of this.entries.entries()) {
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
        if (entry.snapshot.encrypted) {
          entry.snapshot = {
            ...entry.snapshot,
            decryptState: 'locked',
            decryptError: undefined,
            lastDecryptedPayload: undefined,
            latestMetrics: undefined,
            cpuPercent: null,
            memPercent: null,
            memUsedBytes: null,
            memTotalBytes: null,
            maxDiskPercent: null,
            rxBytesPerSec: 0,
            txBytesPerSec: 0,
          }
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
        try {
          const envelope = JSON.parse(msg.rawPayload)
          const decryptedStr = decryptFn(envelope, decryptKey)
          const parsed = JSON.parse(decryptedStr)
          msg.decryptState = 'decrypted'
          msg.decryptedPayload = decryptedStr
          msg.decryptError = undefined
          changed = true

          if (msg.kind === 'metrics') {
            const metrics = validateMetricsPayload(parsed)
            if (metrics) {
              latestMetricsPayload = { payload: metrics, raw: msg.rawPayload, decrypted: decryptedStr }
              const net = calcTotalNetworkRate(metrics)
              rebuiltHistory.push({
                ts: metrics.ts,
                cpuPercent: metrics.cpu ? metrics.cpu.usagePercent : null,
                memPercent: metrics.memory ? metrics.memory.usagePercent : null,
                memUsedBytes: metrics.memory ? metrics.memory.usedBytes : null,
                rxBytesPerSec: net.rx,
                txBytesPerSec: net.tx,
                maxDiskPercent: calcMaxDiskPercent(metrics),
              })
            }
          } else {
            const status = validateStatusPayload(parsed)
            if (status) {
              latestStatusPayload = { payload: status, raw: msg.rawPayload, decrypted: decryptedStr }
            }
          }
        } catch (err) {
          lastError = err instanceof Error ? err.message : String(err)
          msg.decryptState = 'failed'
          msg.decryptedPayload = undefined
          msg.decryptError = lastError
          changed = true
        }
      }

      if (latestMetricsPayload) {
        const p = latestMetricsPayload.payload
        const net = calcTotalNetworkRate(p)
        const maxDiskPercent = calcMaxDiskPercent(p)
        entry.history = rebuiltHistory.slice(-this.maxPoints)
        const lastSeenTs = Math.max(entry.snapshot.lastSeenTs, p.ts)
        entry.snapshot = {
          nodeId,
          hostname: p.hostname,
          platform: p.platform,
          osVersion: p.osVersion,
          arch: p.arch,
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
        entry.snapshot = {
          ...entry.snapshot,
          explicitStatus: latestStatusPayload.payload.status,
          source: latestStatusPayload.payload.source,
          encrypted: true,
          decryptState: 'decrypted',
          decryptError: undefined,
          lastRawPayload: lastEncryptedMsg?.rawPayload ?? latestStatusPayload.raw,
          lastDecryptedPayload: latestStatusPayload.decrypted,
        }
        entry.snapshot.status = computeNodeStatus(entry.snapshot, Date.now())
      } else if (lastEncryptedMsg) {
        entry.snapshot = {
          ...entry.snapshot,
          encrypted: true,
          decryptState: 'failed',
          decryptError: lastError ?? 'Decryption failed',
          lastRawPayload: lastEncryptedMsg.rawPayload,
          lastDecryptedPayload: undefined,
          latestMetrics: undefined,
          cpuPercent: null,
          memPercent: null,
          memUsedBytes: null,
          memTotalBytes: null,
          maxDiskPercent: null,
          rxBytesPerSec: 0,
          txBytesPerSec: 0,
        }
        entry.history = []
      }
    }
    return changed
  }

  public refreshOnlineStates(now: number = Date.now()): boolean {
    let changed = false
    for (const entry of this.entries.values()) {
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

  public getHistory(nodeId: string, windowMinutes: MonitorWindowMinutes, now: number = Date.now()): NodeHistoryPoint[] {
    const entry = this.entries.get(nodeId)
    if (!entry) return []
    if (windowMinutes === 0) {
      return entry.history.slice(-REALTIME_HISTORY_POINTS)
    }
    const cutoff = now - windowMinutes * 60 * 1000
    return entry.history.filter((point) => point.ts >= cutoff)
  }

  public clear(onlyOffline: boolean, now: number = Date.now()): number {
    this.refreshOnlineStates(now)
    if (!onlyOffline) {
      const count = this.entries.size
      this.entries.clear()
      return count
    }
    let removed = 0
    for (const [nodeId, entry] of this.entries.entries()) {
      if (entry.snapshot.status !== 'online') {
        this.entries.delete(nodeId)
        removed++
      }
    }
    return removed
  }
}
