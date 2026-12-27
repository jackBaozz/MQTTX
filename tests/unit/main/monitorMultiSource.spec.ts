import { expect } from 'chai'
import { MonitorRingBuffer } from '@/main/monitor/MonitorRingBuffer'
import { KeyValueStore, MonitorStore, SecretCodec } from '@/main/monitor/MonitorStore'
import { clearMonitorCryptoCache, decryptMonitorPayload, encryptMonitorPayload } from '@/utils/monitorCrypto'
import {
  MONITOR_SCHEMA_VERSION,
  MonitorMetricsPayload,
  MonitorStatusPayload,
  getDefaultConsumerSources,
  makeNodeKey,
  normalizeConsumerSource,
} from '@/utils/monitorProtocol'

const makeMetrics = (nodeId: string, ts: number, cpuPercent = 20): MonitorMetricsPayload => ({
  schemaVersion: MONITOR_SCHEMA_VERSION,
  ts,
  nodeId,
  hostname: `host-${nodeId}`,
  platform: 'darwin',
  osVersion: 'macOS 15',
  arch: 'arm64',
  source: 'local',
  intervalSec: 3,
  uptimeSec: 600,
  cpu: { usagePercent: cpuPercent, cores: 8 },
  memory: { totalBytes: 1000, usedBytes: 500, availableBytes: 500, usagePercent: 50 },
})

const createMemoryStore = (): KeyValueStore => {
  const map = new Map<string, unknown>()
  return {
    get<T = unknown>(key: string, defaultValue?: T): T {
      return (map.has(key) ? map.get(key) : defaultValue) as T
    },
    set(key: string, value: unknown) {
      map.set(key, value)
    },
  }
}

const fakeCodec: SecretCodec = {
  encrypt: (plain: string) => `enc:${Buffer.from(plain, 'utf8').toString('base64')}`,
  decrypt: (cipher: string) =>
    cipher.startsWith('enc:') ? Buffer.from(cipher.slice(4), 'base64').toString('utf8') : '',
}

describe('Multi-source Node Monitor', () => {
  afterEach(() => {
    clearMonitorCryptoCache()
  })

  it('isolates same nodeId coming from different brokers by (sourceId, nodeId)', () => {
    const buf = new MonitorRingBuffer()
    const t0 = Date.now()

    // Both producer tasks run on the same machine with identical nodeId, publishing to different brokers.
    buf.upsertMetrics(makeMetrics('mac-mini', t0, 12), t0, undefined, 'src-brokerA', 'Broker A')
    buf.upsertMetrics(makeMetrics('mac-mini', t0 + 100, 88), t0 + 100, undefined, 'src-brokerB', 'Broker B')
    buf.recordMessage(
      'mac-mini',
      {
        ts: t0,
        topic: 'telemetry/nodes/mac-mini/metrics',
        kind: 'metrics',
        encrypted: false,
        decryptState: 'plaintext',
        rawPayload: '{}',
      },
      'src-brokerA',
      'Broker A',
    )
    buf.recordMessage(
      'mac-mini',
      {
        ts: t0 + 100,
        topic: 'telemetry/nodes/mac-mini/metrics',
        kind: 'metrics',
        encrypted: false,
        decryptState: 'plaintext',
        rawPayload: '{}',
      },
      'src-brokerB',
      'Broker B',
    )

    const snapshots = buf.getSnapshots(t0 + 200)
    expect(snapshots).to.have.lengthOf(2)
    const bySource = new Map(snapshots.map((s) => [s.sourceId, s]))
    expect(bySource.get('src-brokerA')?.cpuPercent).to.equal(12)
    expect(bySource.get('src-brokerB')?.cpuPercent).to.equal(88)
    expect(bySource.get('src-brokerA')?.key).to.equal(makeNodeKey('src-brokerA', 'mac-mini'))
    expect(bySource.get('src-brokerB')?.key).to.equal(makeNodeKey('src-brokerB', 'mac-mini'))

    expect(buf.getHistory('mac-mini', 15, t0 + 200, 'src-brokerA')).to.have.lengthOf(1)
    expect(buf.getHistoryByKey(makeNodeKey('src-brokerB', 'mac-mini'), 15, t0 + 200)[0].cpuPercent).to.equal(88)
    expect(buf.getNodeMessages('mac-mini', 'src-brokerB')).to.have.lengthOf(1)
    expect(buf.getNodeMessagesByKey(makeNodeKey('src-brokerA', 'mac-mini'))).to.have.lengthOf(1)

    // Status offline from Broker A must NOT mark Broker B's node offline.
    const offlineStatus: MonitorStatusPayload = {
      schemaVersion: MONITOR_SCHEMA_VERSION,
      ts: t0 + 300,
      nodeId: 'mac-mini',
      status: 'offline',
      source: 'local',
    }
    buf.upsertStatus(offlineStatus, t0 + 300, undefined, 'src-brokerA', 'Broker A')
    const afterOffline = buf.getSnapshots(t0 + 400)
    const statusBySource = new Map(afterOffline.map((s) => [s.sourceId, s.status]))
    expect(statusBySource.get('src-brokerA')).to.equal('offline')
    expect(statusBySource.get('src-brokerB')).to.equal('online')

    // Timeline includes source attribution for both.
    const windowMsgs = buf.getWindowMessages(15, t0 + 500)
    expect(windowMsgs.map((m) => m.sourceId).sort()).to.deep.equal(['src-brokerA', 'src-brokerB'])

    // Clearing one source leaves the other intact.
    expect(buf.clearBySource('src-brokerA')).to.equal(1)
    const remaining = buf.getSnapshots(t0 + 500)
    expect(remaining).to.have.lengthOf(1)
    expect(remaining[0].sourceId).to.equal('src-brokerB')
  })

  it('decrypts cached messages per source with its single configured key', () => {
    const buf = new MonitorRingBuffer()
    const now = Date.now()

    const pA = makeMetrics('node-a', now, 33)
    const wireA = JSON.stringify(encryptMonitorPayload(JSON.stringify(pA), 'key-A'))
    const pB = makeMetrics('node-a', now, 77)
    const wireB = JSON.stringify(encryptMonitorPayload(JSON.stringify(pB), 'key-B'))

    buf.recordMessage(
      'node-a',
      { ts: now, topic: 't', kind: 'metrics', encrypted: true, decryptState: 'locked', rawPayload: wireA },
      'srcA',
    )
    buf.upsertEncryptedState('node-a', wireA, 'locked', undefined, now, 'srcA')
    buf.recordMessage(
      'node-a',
      { ts: now, topic: 't', kind: 'metrics', encrypted: true, decryptState: 'locked', rawPayload: wireB },
      'srcB',
    )
    buf.upsertEncryptedState('node-a', wireB, 'locked', undefined, now, 'srcB')

    const configs = new Map([
      ['srcA', { enabled: true, key: 'key-A' }],
      ['srcB', { enabled: true, key: 'key-B' }],
    ])
    buf.reprocessWithKeyResolver((sid) => (sid ? configs.get(sid) || null : null), decryptMonitorPayload)

    const list = buf.getSnapshots(now + 1000)
    expect(list.find((s) => s.sourceId === 'srcA')?.cpuPercent).to.equal(33)
    expect(list.find((s) => s.sourceId === 'srcB')?.cpuPercent).to.equal(77)

    // Disable decryption on srcB only locks srcB.
    configs.set('srcB', { enabled: false, key: '' })
    buf.reprocessWithKeyResolver((sid) => (sid ? configs.get(sid) || null : null), decryptMonitorPayload)
    const view = new Map(buf.getSnapshots(now + 2000).map((s) => [s.sourceId, s.decryptState]))
    expect(view.get('srcA')).to.equal('decrypted')
    expect(view.get('srcB')).to.equal('locked')
  })

  it('persists multiple sources with encrypted keys at rest and migrates legacy config once', () => {
    const kv = createMemoryStore() as KeyValueStore & { set: (k: string, v: unknown) => void }
    kv.set('monitor.consumer', {
      connectionId: 'legacy-broker',
      topicPrefix: 'ops/nodes',
      subscribeTopics: ['ops/nodes/#'],
      decryptEnabled: true,
      windowMinutes: 5,
    })
    // Legacy decryptKeyEnc
    kv.set('monitor.consumer', {
      connectionId: 'legacy-broker',
      topicPrefix: 'ops/nodes',
      subscribeTopics: ['ops/nodes/#'],
      decryptEnabled: true,
      decryptKeyEnc: fakeCodec.encrypt('legacy-pass'),
      windowMinutes: 5,
    })
    const store = new MonitorStore(kv, fakeCodec)

    const migrated = store.getConsumerSources()
    expect(migrated).to.have.lengthOf(1)
    expect(migrated[0].connectionId).to.equal('legacy-broker')
    expect(migrated[0].subscribeTopics).to.deep.equal(['ops/nodes/#'])
    expect(migrated[0].decryptKey).to.equal('legacy-pass')

    const saved = store.saveConsumerSources([
      migrated[0],
      normalizeConsumerSource({
        id: 'src-second',
        connectionId: 'second-broker',
        subscribeTopics: ['telemetry/nodes/+'],
        decryptEnabled: true,
        decryptKey: 'key-primary',
        enabled: false,
      }),
    ])
    expect(saved).to.have.lengthOf(2)

    // Raw disk JSON must not contain plaintext secrets.
    const rawStored = JSON.stringify(kv.get('monitor.consumerSources'))
    expect(rawStored).to.include('decryptKeyEnc')
    expect(rawStored).to.not.include('key-primary')
    expect(rawStored).to.not.include('legacy-pass')
    const reloaded = store.getConsumerSources()
    expect(reloaded).to.have.lengthOf(2)
    const second = reloaded.find((s) => s.id === 'src-second')!
    expect(second.decryptKey).to.equal('key-primary')
    expect(second.enabled).to.equal(false)

    // Passphrases with leading/trailing or internal whitespace must be rejected.
    expect(() =>
      normalizeConsumerSource({
        id: 'src-ws-lead',
        connectionId: 'second-broker',
        subscribeTopics: ['telemetry/nodes/+'],
        decryptEnabled: true,
        decryptKey: ' key-primary',
        enabled: true,
      }),
    ).to.throw()
    expect(() =>
      normalizeConsumerSource({
        id: 'src-ws-mid',
        connectionId: 'second-broker',
        subscribeTopics: ['telemetry/nodes/+'],
        decryptEnabled: true,
        decryptKey: 'key primary',
        enabled: true,
      }),
    ).to.throw()

    // Delete one source -> only the other remains, and default migration does not resurrect it.
    expect(store.deleteConsumerSource('src-second')).to.equal(true)
    expect(store.getConsumerSources().map((s) => s.id)).to.deep.equal([migrated[0].id])
    store.deleteConsumerSource(migrated[0].id)
    expect(store.getConsumerSources()).to.deep.equal([])

    // getDefaultConsumerSources legacy helper sanity.
    expect(getDefaultConsumerSources()).to.deep.equal([])
  })

  it('keeps card order stable when upserting existing sources', () => {
    const kv = createMemoryStore() as KeyValueStore
    const store = new MonitorStore(kv, fakeCodec)
    const makeSource = (id: string, label: string, enabled = false) =>
      normalizeConsumerSource({
        id,
        connectionId: `conn-${id}`,
        subscribeTopics: [`telemetry/${id}/#`],
        label,
        enabled,
      })

    store.upsertConsumerSource(makeSource('src-a', 'first'))
    store.upsertConsumerSource(makeSource('src-b', 'second'))
    store.upsertConsumerSource(makeSource('src-c', 'third'))
    expect(store.getConsumerSources().map((s) => s.id)).to.deep.equal(['src-a', 'src-b', 'src-c'])

    // Editing a card updates fields in place without moving it to the end.
    store.upsertConsumerSource(makeSource('src-a', 'first-renamed', true))
    store.upsertConsumerSource(makeSource('src-b', 'second-updated'))
    expect(store.getConsumerSources().map((s) => s.id)).to.deep.equal(['src-a', 'src-b', 'src-c'])
    expect(store.getConsumerSources().map((s) => s.label)).to.deep.equal(['first-renamed', 'second-updated', 'third'])
    expect(store.getConsumerSources()[0].enabled).to.equal(true)
    expect(store.getConsumerSources()[0].subscribeTopics).to.deep.equal(['telemetry/src-a/#'])

    // Appending a brand new card still goes to the end.
    store.upsertConsumerSource(makeSource('src-d', 'fourth'))
    expect(store.getConsumerSources().map((s) => s.id)).to.deep.equal(['src-a', 'src-b', 'src-c', 'src-d'])
  })

  it('consolidates per-source customTopics into the global library so deletions stick', () => {
    const kv = createMemoryStore() as KeyValueStore
    const codec = {
      encrypt: (s: string) => s,
      decrypt: (s: string) => s,
    }
    const store = new MonitorStore(kv, codec)

    // Simulate legacy per-source customTopics written directly to storage.
    kv.set('monitor.consumerSources', [
      {
        id: 'src-1',
        connectionId: 'conn-1',
        subscribeTopics: ['a/#'],
        customTopics: ['usr/legacy/topic', '/usr/slash/topic'],
        decryptEnabled: false,
        enabled: false,
      },
      {
        id: 'src-2',
        connectionId: 'conn-2',
        subscribeTopics: ['b/#'],
        customTopics: ['usr/legacy/topic', 'other/topic'],
        decryptEnabled: false,
        enabled: false,
      },
    ])
    store.saveConsumerConfig({ customTopics: ['already-global'] })

    const sources = store.getConsumerSources()
    expect(sources.every((s) => (s.customTopics || []).length === 0)).to.equal(true)
    expect(store.getConsumerConfig().customTopics).to.deep.equal([
      'already-global',
      'usr/legacy/topic',
      '/usr/slash/topic',
      'other/topic',
    ])

    // Saving a source with customTopics merges them into the global library instead of duplicating storage.
    store.upsertConsumerSource({
      id: 'src-3',
      connectionId: 'conn-3',
      subscribeTopics: ['c/#'],
      customTopics: ['from/source-dialog'],
      enabled: false,
    } as never)
    expect(store.getConsumerConfig().customTopics).to.include('from/source-dialog')
    expect(store.getConsumerSources().find((s) => s.id === 'src-3')?.customTopics).to.deep.equal([])

    // Removing a topic from the global config never resurrects it from sources.
    const remaining = (store.getConsumerConfig().customTopics || []).filter((t) => t !== 'usr/legacy/topic')
    store.saveConsumerConfig({ customTopics: remaining })
    store.getConsumerSources()
    expect(store.getConsumerConfig().customTopics).to.not.include('usr/legacy/topic')
  })
})
