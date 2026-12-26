import { MonitorTimelineMessage, MonitorWindowMinutes } from './monitorProtocol'

export type TimelineDominantKind = 'metrics' | 'status' | 'locked' | 'failed'

export interface TimelineBucket {
  startTs: number
  endTs: number
  label: string
  totalCount: number
  metricsCount: number
  statusCount: number
  lockedCount: number
  failedCount: number
  totalBytes: number
  dominantKind: TimelineDominantKind | null
  messages: MonitorTimelineMessage[]
}

export interface TimelineAggregation {
  startTs: number
  endTs: number
  bucketSeconds: number
  buckets: TimelineBucket[]
  totalMessages: number
  activeBuckets: number
  peakCount: number
  avgPerBucket: number
  avgPerActiveBucket: number
}

const BUCKET_PRESETS: Record<MonitorWindowMinutes, number[]> = {
  0: [3, 5, 15],
  1: [3, 5, 15],
  5: [15, 30, 60],
  15: [30, 60, 180],
  60: [60, 180, 300],
}

const DEFAULT_BUCKET_SECONDS: Record<MonitorWindowMinutes, number> = {
  0: 5,
  1: 5,
  5: 15,
  15: 60,
  60: 180,
}

const REALTIME_MIN_SPAN_MS = 60 * 1000
const REALTIME_MAX_SPAN_MS = 10 * 60 * 1000

const pad2 = (n: number): string => (n < 10 ? `0${n}` : String(n))

export const formatBucketClock = (ts: number): string => {
  const d = new Date(ts)
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`
}

export const getBucketPresetsForWindow = (windowMinutes: MonitorWindowMinutes): number[] => {
  return [...(BUCKET_PRESETS[windowMinutes] ?? BUCKET_PRESETS[5])]
}

export const getDefaultBucketSeconds = (windowMinutes: MonitorWindowMinutes): number => {
  return DEFAULT_BUCKET_SECONDS[windowMinutes] ?? 15
}

const resolveDominantKind = (
  metricsCount: number,
  statusCount: number,
  lockedCount: number,
  failedCount: number,
): TimelineDominantKind | null => {
  if (failedCount > 0) return 'failed'
  if (lockedCount > 0) return 'locked'
  if (metricsCount > 0) return 'metrics'
  if (statusCount > 0) return 'status'
  return null
}

/**
 * Groups cross-node monitor messages into aligned time buckets for the
 * message timeline chart.
 */
export const bucketTimelineMessages = (
  messages: MonitorTimelineMessage[],
  windowMinutes: MonitorWindowMinutes,
  bucketSeconds?: number,
  now: number = Date.now(),
): TimelineAggregation => {
  const presets = getBucketPresetsForWindow(windowMinutes)
  const resolvedBucketSec =
    bucketSeconds && presets.includes(bucketSeconds) ? bucketSeconds : getDefaultBucketSeconds(windowMinutes)
  const bucketMs = resolvedBucketSec * 1000
  const endTs = Math.ceil(now / bucketMs) * bucketMs

  let startTs: number
  if (windowMinutes === 0) {
    if (messages.length > 0) {
      const minTs = messages.reduce((min, msg) => Math.min(min, msg.ts), messages[0].ts)
      const alignedMin = Math.floor(minTs / bucketMs) * bucketMs
      const desiredSpan = Math.min(REALTIME_MAX_SPAN_MS, Math.max(REALTIME_MIN_SPAN_MS, endTs - alignedMin))
      startTs = endTs - Math.ceil(desiredSpan / bucketMs) * bucketMs
    } else {
      startTs = endTs - REALTIME_MIN_SPAN_MS
    }
  } else {
    const cutoff = now - windowMinutes * 60 * 1000
    startTs = Math.floor(cutoff / bucketMs) * bucketMs
  }

  const bucketCount = Math.max(1, Math.round((endTs - startTs) / bucketMs))
  const buckets: TimelineBucket[] = Array.from({ length: bucketCount }, (_, idx) => {
    const bStart = startTs + idx * bucketMs
    return {
      startTs: bStart,
      endTs: bStart + bucketMs,
      label: formatBucketClock(bStart),
      totalCount: 0,
      metricsCount: 0,
      statusCount: 0,
      lockedCount: 0,
      failedCount: 0,
      totalBytes: 0,
      dominantKind: null,
      messages: [],
    }
  })

  for (const msg of messages) {
    if (msg.ts < startTs || msg.ts > endTs) continue
    const rawIdx = msg.ts === endTs ? bucketCount - 1 : Math.floor((msg.ts - startTs) / bucketMs)
    const idx = Math.min(bucketCount - 1, Math.max(0, rawIdx))
    const bucket = buckets[idx]
    bucket.messages.push(msg)
    bucket.totalCount += 1
    bucket.totalBytes += Number.isFinite(msg.sizeBytes) ? msg.sizeBytes : 0

    if (msg.decryptState === 'failed') {
      bucket.failedCount += 1
    } else if (msg.decryptState === 'locked') {
      bucket.lockedCount += 1
    } else if (msg.kind === 'metrics') {
      bucket.metricsCount += 1
    } else {
      bucket.statusCount += 1
    }
  }

  let totalMessages = 0
  let activeBuckets = 0
  let peakCount = 0

  for (const bucket of buckets) {
    if (bucket.totalCount > 0) {
      bucket.messages.sort((a, b) => a.ts - b.ts || a.id.localeCompare(b.id))
      bucket.dominantKind = resolveDominantKind(
        bucket.metricsCount,
        bucket.statusCount,
        bucket.lockedCount,
        bucket.failedCount,
      )
      totalMessages += bucket.totalCount
      activeBuckets += 1
      if (bucket.totalCount > peakCount) peakCount = bucket.totalCount
    }
  }

  const avgPerBucket = bucketCount > 0 ? Number((totalMessages / bucketCount).toFixed(1)) : 0
  const avgPerActiveBucket = activeBuckets > 0 ? Number((totalMessages / activeBuckets).toFixed(1)) : 0

  return {
    startTs,
    endTs,
    bucketSeconds: resolvedBucketSec,
    buckets,
    totalMessages,
    activeBuckets,
    peakCount,
    avgPerBucket,
    avgPerActiveBucket,
  }
}
