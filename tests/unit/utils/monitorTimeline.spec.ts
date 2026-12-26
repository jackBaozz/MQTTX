import { expect } from 'chai'
import { MonitorTimelineMessage } from '@/utils/monitorProtocol'
import { bucketTimelineMessages, getBucketPresetsForWindow, getDefaultBucketSeconds } from '@/utils/monitorTimeline'

const makeMsg = (
  overrides: Partial<MonitorTimelineMessage> & Pick<MonitorTimelineMessage, 'ts'>,
): MonitorTimelineMessage => ({
  id: overrides.id ?? `id-${overrides.ts}`,
  nodeId: overrides.nodeId ?? 'prod-01',
  hostname: overrides.hostname ?? 'prod-host-01',
  topic: overrides.topic ?? 'telemetry/nodes/prod-01/metrics',
  kind: overrides.kind ?? 'metrics',
  encrypted: overrides.encrypted ?? false,
  decryptState: overrides.decryptState ?? 'plaintext',
  rawPayload: overrides.rawPayload ?? '{"ok":true}',
  sizeBytes: overrides.sizeBytes ?? 11,
  ...overrides,
})

describe('monitorTimeline', () => {
  it('returns expected bucket presets and defaults for every window', () => {
    expect(getBucketPresetsForWindow(0)).to.deep.equal([3, 5, 15])
    expect(getBucketPresetsForWindow(1)).to.deep.equal([3, 5, 15])
    expect(getBucketPresetsForWindow(5)).to.deep.equal([15, 30, 60])
    expect(getBucketPresetsForWindow(15)).to.deep.equal([30, 60, 180])
    expect(getBucketPresetsForWindow(60)).to.deep.equal([60, 180, 300])

    expect(getDefaultBucketSeconds(0)).to.equal(5)
    expect(getDefaultBucketSeconds(1)).to.equal(5)
    expect(getDefaultBucketSeconds(5)).to.equal(15)
    expect(getDefaultBucketSeconds(15)).to.equal(60)
    expect(getDefaultBucketSeconds(60)).to.equal(180)
  })

  it('handles empty windows with aligned buckets and zero aggregates', () => {
    const now = new Date('2026-12-26T13:20:00.000Z').getTime()
    const agg = bucketTimelineMessages([], 5, 15, now)

    expect(agg.bucketSeconds).to.equal(15)
    expect(agg.buckets).to.have.lengthOf(20)
    expect(agg.totalMessages).to.equal(0)
    expect(agg.activeBuckets).to.equal(0)
    expect(agg.peakCount).to.equal(0)
    expect(agg.avgPerBucket).to.equal(0)
    expect(agg.avgPerActiveBucket).to.equal(0)
    expect(agg.buckets.every((b) => b.dominantKind === null && b.totalCount === 0)).to.equal(true)
  })

  it('falls back to default bucketSeconds when given an invalid preset', () => {
    const now = 300_000
    const agg = bucketTimelineMessages([], 5, 999, now)
    expect(agg.bucketSeconds).to.equal(15)
  })

  it('aggregates multi-node messages with dominantKind precedence failed > locked > metrics > status', () => {
    const now = 10 * 60 * 1000
    const msgs: MonitorTimelineMessage[] = [
      // Bucket at now - 60s..now - 45s: status only -> dominant 'status'
      makeMsg({ id: 'm1', nodeId: 'prod-01', ts: now - 58_000, kind: 'status', sizeBytes: 100 }),
      // Bucket at now - 45s..now - 30s: status + metrics -> dominant 'metrics'
      makeMsg({ id: 'm2', nodeId: 'prod-01', ts: now - 42_000, kind: 'status', sizeBytes: 100 }),
      makeMsg({ id: 'm3', nodeId: 'prod-02', ts: now - 40_000, kind: 'metrics', sizeBytes: 250 }),
      // Bucket at now - 30s..now - 15s: metrics + locked -> dominant 'locked'
      makeMsg({ id: 'm4', nodeId: 'prod-01', ts: now - 28_000, kind: 'metrics', sizeBytes: 200 }),
      makeMsg({
        id: 'm5',
        nodeId: 'prod-02',
        ts: now - 26_000,
        kind: 'metrics',
        encrypted: true,
        decryptState: 'locked',
        sizeBytes: 300,
      }),
      // Bucket at now - 15s..now: locked + failed -> dominant 'failed'
      makeMsg({
        id: 'm6',
        nodeId: 'prod-01',
        ts: now - 10_000,
        kind: 'metrics',
        encrypted: true,
        decryptState: 'locked',
        sizeBytes: 150,
      }),
      makeMsg({
        id: 'm7',
        nodeId: 'prod-02',
        ts: now - 5_000,
        kind: 'metrics',
        encrypted: true,
        decryptState: 'failed',
        sizeBytes: 180,
      }),
      // Exactly at endTs boundary -> included in final bucket
      makeMsg({
        id: 'm8',
        nodeId: 'prod-01',
        ts: now,
        kind: 'metrics',
        sizeBytes: 120,
      }),
    ]

    const agg = bucketTimelineMessages(msgs, 5, 15, now)
    expect(agg.totalMessages).to.equal(8)
    expect(agg.activeBuckets).to.equal(4)
    expect(agg.peakCount).to.equal(3)
    expect(agg.avgPerBucket).to.equal(0.4)
    expect(agg.avgPerActiveBucket).to.equal(2)

    const active = agg.buckets.filter((b) => b.totalCount > 0)
    expect(active.map((b) => b.dominantKind)).to.deep.equal(['status', 'metrics', 'locked', 'failed'])
    expect(active.map((b) => b.totalCount)).to.deep.equal([1, 2, 2, 3])
    expect(active[3].totalBytes).to.equal(450)
    expect(active[3].failedCount).to.equal(1)
    expect(active[3].lockedCount).to.equal(1)
    expect(active[3].metricsCount).to.equal(1)
    expect(active[1].messages.map((m) => m.id)).to.deep.equal(['m2', 'm3'])
  })

  it('expands realtime window span to include older messages returned by the ring buffer', () => {
    const now = 5 * 60 * 1000
    const msgs: MonitorTimelineMessage[] = [
      makeMsg({ id: 'old', ts: now - 120_000 }),
      makeMsg({ id: 'new', ts: now - 5_000 }),
    ]
    const agg = bucketTimelineMessages(msgs, 0, 5, now)
    expect(agg.totalMessages).to.equal(2)
    expect(agg.activeBuckets).to.equal(2)
    expect(agg.endTs - agg.startTs).to.equal(120_000)
  })
})
