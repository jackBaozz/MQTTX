import { formatBytes } from '@/utils/formatter'
import { MonitorMetricsPayload, ProducerLogEntry, countActivePorts } from '@/utils/monitorProtocol'

export const DEFAULT_PRODUCER_LOG_LIMIT = 10
export const MAX_PRODUCER_LOGS_PER_TASK = 100

/** Formats a concise single-line summary for a published metrics payload. */
export const formatMetricsLogSummary = (payload: MonitorMetricsPayload): string => {
  const parts: string[] = []
  if (payload.cpu) {
    parts.push(`CPU ${payload.cpu.usagePercent.toFixed(1)}%`)
  }
  if (payload.memory) {
    parts.push(`MEM ${payload.memory.usagePercent.toFixed(1)}%`)
  }
  if (payload.disks && payload.disks.length > 0) {
    const peak = payload.disks.reduce((max, disk) => Math.max(max, disk.usagePercent), 0)
    parts.push(`Disk ${peak.toFixed(1)}%`)
  }
  if (payload.network && payload.network.length > 0) {
    const rx = payload.network.reduce((sum, iface) => sum + iface.rxBytesPerSec, 0)
    const tx = payload.network.reduce((sum, iface) => sum + iface.txBytesPerSec, 0)
    parts.push(`Rx ${formatBytes(rx)}/s Tx ${formatBytes(tx)}/s`)
  }
  if (payload.gpus && payload.gpus.length > 0) {
    const usages = payload.gpus
      .map((g) => g.usagePercent)
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
    if (usages.length > 0) {
      const peak = Math.max(...usages)
      parts.push(
        payload.gpus.length > 1 ? `GPU(${payload.gpus.length}) ${peak.toFixed(1)}%` : `GPU ${peak.toFixed(1)}%`,
      )
    } else {
      parts.push(`${payload.gpus.length} GPU`)
    }
  }
  if (payload.ports && payload.ports.length > 0) {
    parts.push(`Ports ${countActivePorts(payload.ports).total}`)
  }
  return parts.length > 0 ? parts.join(' · ') : 'metrics'
}

/**
 * Bounded in-memory buffer of outgoing producer publish logs per task.
 * Avoids touching SQLite or polluting `MessageEntity`.
 */
export class ProducerLogBuffer {
  private logs = new Map<string, ProducerLogEntry[]>()
  private readonly maxPerTask: number

  constructor(maxPerTask = MAX_PRODUCER_LOGS_PER_TASK) {
    this.maxPerTask = Math.max(1, Math.floor(maxPerTask))
  }

  public append(taskId: string, entry: ProducerLogEntry): void {
    let list = this.logs.get(taskId)
    if (!list) {
      list = []
      this.logs.set(taskId, list)
    }
    list.push(entry)
    if (list.length > this.maxPerTask) {
      list.splice(0, list.length - this.maxPerTask)
    }
  }

  public getRecent(taskId: string, limit = DEFAULT_PRODUCER_LOG_LIMIT): ProducerLogEntry[] {
    const list = this.logs.get(taskId)
    if (!list || list.length === 0) return []
    const safeLimit = Number.isFinite(limit)
      ? Math.min(this.maxPerTask, Math.max(1, Math.floor(limit)))
      : DEFAULT_PRODUCER_LOG_LIMIT
    return list.slice(-safeLimit).reverse()
  }

  public clear(taskId: string): void {
    this.logs.delete(taskId)
  }

  public deleteTask(taskId: string): void {
    this.logs.delete(taskId)
  }
}
