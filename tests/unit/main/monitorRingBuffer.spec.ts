import { expect } from 'chai'
import electron from 'electron'
import { MonitorRingBuffer } from '@/main/monitor/MonitorRingBuffer'
import { formatMetricsLogSummary } from '@/main/monitor/ProducerLogBuffer'
import { KeyValueStore, MonitorStore, SecretCodec } from '@/main/monitor/MonitorStore'
import { clearMonitorCryptoCache, decryptMonitorPayload, encryptMonitorPayload } from '@/utils/monitorCrypto'
import { MONITOR_SCHEMA_VERSION, MonitorMetricsPayload, ProducerTaskConfig } from '@/utils/monitorProtocol'

const makeMetrics = (nodeId: string, ts: number, cpuPercent = 20): MonitorMetricsPayload => ({
  schemaVersion: MONITOR_SCHEMA_VERSION,
  ts,
  nodeId,
  hostname: nodeId,
  platform: 'darwin',
  osVersion: 'macOS 15',
  arch: 'arm64',
  source: 'local',
  intervalSec: 3,
  uptimeSec: 600,
  cpu: { usagePercent: cpuPercent, cores: 8 },
  memory: { totalBytes: 1000, usedBytes: 500, availableBytes: 500, usagePercent: 50 },
  disks: [
    { mount: '/', totalBytes: 1000, usedBytes: 300, freeBytes: 700, usagePercent: 30 },
    { mount: '/data', totalBytes: 1000, usedBytes: 800, freeBytes: 200, usagePercent: 80 },
  ],
  network: [
    { name: 'en0', rxBytesPerSec: 100, txBytesPerSec: 50, rxTotalBytes: 1000, txTotalBytes: 500 },
    { name: 'en1', rxBytesPerSec: 40, txBytesPerSec: 10, rxTotalBytes: 400, txTotalBytes: 100 },
  ],
})

const createMemoryStore = (): KeyValueStore & { dump: () => Record<string, unknown> } => {
  const map = new Map<string, unknown>()
  return {
    get<T = unknown>(key: string, defaultValue?: T): T {
      return (map.has(key) ? map.get(key) : defaultValue) as T
    },
    set(key: string, value: unknown) {
      map.set(key, value)
    },
    dump() {
      return Object.fromEntries(map.entries())
    },
  }
}

const fakeCodec: SecretCodec = {
  encrypt: (plain: string) => `enc:${Buffer.from(plain, 'utf8').toString('base64')}`,
  decrypt: (cipher: string) =>
    cipher.startsWith('enc:') ? Buffer.from(cipher.slice(4), 'base64').toString('utf8') : '',
}

describe('MonitorRingBuffer', () => {
  afterEach(() => {
    clearMonitorCryptoCache()
  })

  it('evicts oldest points beyond maxPoints and aggregates disk/network summaries', () => {
    const buffer = new MonitorRingBuffer(3)
    for (let i = 1; i <= 5; i++) {
      buffer.upsertMetrics(makeMetrics('node-a', i * 1000, i * 10), i * 1000)
    }
    const history = buffer.getHistory('node-a', 5, 6000)
    expect(history.map((p) => p.ts)).to.deep.equal([3000, 4000, 5000])
    expect(history[2].maxDiskPercent).to.equal(80)
    expect(history[2].rxBytesPerSec).to.equal(140)
    expect(history[2].txBytesPerSec).to.equal(60)
  })

  it('filters history by windowMinutes including realtime (0) and 1m', () => {
    const buffer = new MonitorRingBuffer(10)
    const now = 60 * 60 * 1000
    buffer.upsertMetrics(makeMetrics('node-a', now - 20 * 60 * 1000), now - 20 * 60 * 1000)
    buffer.upsertMetrics(makeMetrics('node-a', now - 10 * 60 * 1000), now - 10 * 60 * 1000)
    buffer.upsertMetrics(makeMetrics('node-a', now - 2 * 60 * 1000), now - 2 * 60 * 1000)
    buffer.upsertMetrics(makeMetrics('node-a', now - 30 * 1000), now - 30 * 1000)

    expect(buffer.getHistory('node-a', 0, now)).to.have.lengthOf(4)
    expect(buffer.getHistory('node-a', 1, now)).to.have.lengthOf(1)
    expect(buffer.getHistory('node-a', 5, now)).to.have.lengthOf(2)
    expect(buffer.getHistory('node-a', 15, now)).to.have.lengthOf(3)
    expect(buffer.getHistory('node-a', 60, now)).to.have.lengthOf(4)
  })

  it('tracks online/stale/offline transitions, sorts snapshots, and clears selectively', () => {
    const buffer = new MonitorRingBuffer(10)
    const t0 = 1_000_000
    buffer.upsertMetrics(makeMetrics('zeta-online', t0), t0)
    buffer.upsertMetrics(makeMetrics('alpha-online', t0), t0)
    buffer.upsertMetrics(makeMetrics('beta-stale', t0 - 60_000), t0 - 60_000)
    buffer.upsertMetrics(makeMetrics('gamma-offline', t0), t0)
    buffer.upsertStatus(
      {
        schemaVersion: MONITOR_SCHEMA_VERSION,
        ts: t0 + 100,
        nodeId: 'gamma-offline',
        status: 'offline',
        source: 'local',
      },
      t0 + 100,
    )

    expect(buffer.refreshOnlineStates(t0 + 100)).to.equal(true)
    const sorted = buffer.getSnapshots(t0 + 100)
    expect(sorted.map((s) => `${s.nodeId}:${s.status}`)).to.deep.equal([
      'alpha-online:online',
      'zeta-online:online',
      'beta-stale:stale',
      'gamma-offline:offline',
    ])

    expect(buffer.clear(true, t0 + 100)).to.equal(2)
    expect(buffer.getSnapshots(t0 + 100).map((s) => s.nodeId)).to.deep.equal(['alpha-online', 'zeta-online'])

    expect(buffer.clear(false, t0 + 100)).to.equal(2)
    expect(buffer.getSnapshots(t0 + 100)).to.have.lengthOf(0)
  })

  it('expires metrics and status by arrival time even with future producer clocks', () => {
    const b = new MonitorRingBuffer()
    const now = Date.now()
    const future = now + 7200000
    const online = {
      schemaVersion: MONITOR_SCHEMA_VERSION,
      ts: future,
      nodeId: 'a',
      source: 'local',
      status: 'online',
    } as const
    expect(b.upsertStatus(online, now).lastSeenTs).to.equal(now)
    expect(b.upsertMetrics(makeMetrics('a', future), now + 1).lastSeenTs).to.equal(now + 1)
    expect(b.upsertStatus(online, now + 2).lastSeenTs).to.equal(now + 2)
    expect(b.getSnapshots(now + 60000)[0].status).to.equal('stale')
    expect(b.getHistory('a', 0)[0].ts).to.equal(future)
  })

  it('replays encrypted status and metrics in arrival order without resetting liveness on unlock', () => {
    const b = new MonitorRingBuffer()
    const now = Date.now() - 120000
    const metrics = makeMetrics('a', now + 7200000)
    const offline = {
      schemaVersion: MONITOR_SCHEMA_VERSION,
      nodeId: 'a',
      source: 'local',
      status: 'offline',
      ts: now + 9000000,
    }
    const record = (kind: 'metrics' | 'status', payload: typeof metrics | typeof offline, arrival: number) => {
      b.recordMessage(
        'a',
        {
          kind,
          topic: 'a/' + kind,
          ts: payload.ts,
          encrypted: true,
          decryptState: 'locked',
          rawPayload: JSON.stringify(payload),
        },
        undefined,
        undefined,
        arrival,
      )
      b.upsertEncryptedState('a', '{}', 'locked', undefined, arrival)
    }
    const replay = () => {
      b.reprocessEncryptedMessages(true, 'key', (value) => JSON.stringify(value))
      return b.getSnapshots(now + 60000)[0]
    }
    record('status', offline, now)
    record('metrics', metrics, now + 1)
    expect(replay()).to.include({ explicitStatus: 'online', status: 'stale', lastSeenTs: now + 1 })
    record('status', offline, now + 2)
    expect(replay()).to.include({ explicitStatus: 'offline', status: 'offline', lastSeenTs: now + 1 })
    record('status', { ...offline, status: 'online' }, now + 3)
    expect(replay()).to.include({ explicitStatus: 'online', status: 'stale', lastSeenTs: now + 3 })
  })

  it('restores the same full history points after encrypted unlock as live ingestion', () => {
    const b = new MonitorRingBuffer(2)
    const now = Date.now()
    for (let i = 0; i < 3; i++) {
      const payload = makeMetrics('a', now + i, 10 + i)
      Object.assign(payload.cpu!, { userPercent: 4, systemPercent: 3 })
      payload.memory!.swapUsedBytes = 12
      payload.diskIo = [{ device: 'disk0', readBytesPerSec: 10, writeBytesPerSec: 20, iops: 5 + i }]
      payload.gpus = [{ index: 0, name: 'gpu', usagePercent: 30 }]
      payload.processes = { total: 8, threads: 28 }
      payload.load = { load1: 1, load5: 2, load15: 1, processorQueueLength: 3 }
      payload.sockets = { tcpEstablished: 5, tcpTimeWait: 4, tcpTotal: 9, tcpListen: 0, tcpCloseWait: 0, tcpSynSent: 0 }
      payload.network![0].rxErrorsTotal = 4
      b.recordMessage('a', {
        kind: 'metrics',
        topic: 'a/metrics',
        ts: payload.ts,
        encrypted: true,
        decryptState: 'decrypted',
        rawPayload: JSON.stringify(payload),
      })
      b.upsertMetrics(payload, now + i)
    }
    const expected = b.getHistory('a', 0)
    expect(expected).to.have.length(2)
    b.reprocessEncryptedMessages(false, '', () => '')
    expect(b.getHistory('a', 0)).to.have.length(0)
    b.reprocessEncryptedMessages(true, 'key', (value) => JSON.stringify(value))
    expect(b.getHistory('a', 0)).to.deep.equal(expected)
  })

  it('records raw messages and reprocesses encrypted nodes live on unlock, wrong key, and re-lock', () => {
    const buffer = new MonitorRingBuffer(10)
    const now = Date.now()
    const payload = makeMetrics('enc-node', now, 42)
    const wire = JSON.stringify(encryptMonitorPayload(JSON.stringify(payload), 'mysecret'))

    buffer.recordMessage('enc-node', {
      ts: now,
      topic: 'telemetry/nodes/enc-node/metrics',
      kind: 'metrics',
      encrypted: true,
      decryptState: 'locked',
      rawPayload: wire,
    })
    buffer.upsertEncryptedState('enc-node', wire, 'locked', undefined, now)

    expect(buffer.getSnapshots(now)[0].decryptState).to.equal('locked')
    expect(buffer.getSnapshots(now)[0].cpuPercent).to.equal(null)

    // Wrong key -> failed
    expect(buffer.reprocessEncryptedMessages(true, 'wrong', decryptMonitorPayload)).to.equal(true)
    expect(buffer.getSnapshots(now)[0].decryptState).to.equal('failed')
    expect(buffer.getNodeMessages('enc-node')[0].decryptState).to.equal('failed')

    // Correct key -> unlocked live
    expect(buffer.reprocessEncryptedMessages(true, 'mysecret', decryptMonitorPayload)).to.equal(true)
    const unlocked = buffer.getSnapshots(now)[0]
    expect(unlocked.decryptState).to.equal('decrypted')
    expect(unlocked.cpuPercent).to.equal(42)
    expect(buffer.getHistory('enc-node', 5, now)).to.have.lengthOf(1)
    expect(buffer.getNodeMessages('enc-node')[0].decryptedPayload).to.equal(JSON.stringify(payload))

    // Turn off decryption -> re-locked, plaintext cleared
    expect(buffer.reprocessEncryptedMessages(false, '', decryptMonitorPayload)).to.equal(true)
    const relocked = buffer.getSnapshots(now)[0]
    expect(relocked.decryptState).to.equal('locked')
    expect(relocked.cpuPercent).to.equal(null)
    expect(buffer.getHistory('enc-node', 5, now)).to.have.lengthOf(0)
  })

  it('aggregates cross-node window messages sorted ascending with sizeBytes and caps', () => {
    const buffer = new MonitorRingBuffer(100)
    const now = 60 * 60 * 1000
    const rawA = JSON.stringify({ cpu: 10, note: '中文' })
    const rawB = JSON.stringify({ status: 'online' })

    buffer.recordMessage('node-a', {
      ts: now - 20 * 60 * 1000,
      topic: 'telemetry/nodes/node-a/metrics',
      kind: 'metrics',
      encrypted: false,
      decryptState: 'plaintext',
      rawPayload: rawA,
    })
    buffer.recordMessage('node-b', {
      ts: now - 3 * 60 * 1000,
      topic: 'telemetry/nodes/node-b/status',
      kind: 'status',
      encrypted: false,
      decryptState: 'plaintext',
      rawPayload: rawB,
    })
    buffer.recordMessage('node-a', {
      ts: now - 30 * 1000,
      topic: 'telemetry/nodes/node-a/metrics',
      kind: 'metrics',
      encrypted: true,
      decryptState: 'locked',
      rawPayload: '{"enc":true}',
    })
    buffer.recordMessage('node-b', {
      ts: now - 10 * 1000,
      topic: 'telemetry/nodes/node-b/metrics',
      kind: 'metrics',
      encrypted: false,
      decryptState: 'plaintext',
      rawPayload: rawA,
    })

    expect(buffer.getWindowMessages(1, now)).to.have.lengthOf(2)
    expect(buffer.getWindowMessages(5, now)).to.have.lengthOf(3)
    expect(buffer.getWindowMessages(15, now)).to.have.lengthOf(3)
    const all = buffer.getWindowMessages(60, now)
    expect(all).to.have.lengthOf(4)
    expect(all.map((m) => m.nodeId)).to.deep.equal(['node-a', 'node-b', 'node-a', 'node-b'])
    expect(all[0].sizeBytes).to.equal(Buffer.byteLength(rawA, 'utf8'))
    expect(all[2].decryptState).to.equal('locked')
    expect(buffer.getWindowMessages(0, now)).to.have.lengthOf(4)
  })

  it('keeps up to 300 messages per node, caps getNodeMessages at 100, and caps realtime window at 60', () => {
    const buffer = new MonitorRingBuffer(50)
    const now = 60 * 60 * 1000
    for (let i = 0; i < 320; i += 1) {
      buffer.recordMessage('node-a', {
        ts: now - (320 - i) * 1000,
        topic: 'telemetry/nodes/node-a/metrics',
        kind: 'metrics',
        encrypted: false,
        decryptState: 'plaintext',
        rawPayload: `{"i":${i}}`,
      })
    }
    expect(buffer.getNodeMessages('node-a')).to.have.lengthOf(100)
    expect(buffer.getWindowMessages(60, now)).to.have.lengthOf(300)
    expect(buffer.getWindowMessages(0, now)).to.have.lengthOf(60)
  })

  it('propagates host ip and ips directly and falls back to network interfaces for legacy payloads', () => {
    const buffer = new MonitorRingBuffer(10)
    const now = 1_000_000
    buffer.upsertMetrics(
      {
        ...makeMetrics('node-direct', now),
        ip: '192.168.10.5',
        ips: ['192.168.10.5', '2001:db8::5'],
      },
      now,
    )
    const direct = buffer.getSnapshots(now).find((s) => s.nodeId === 'node-direct')
    expect(direct?.ip).to.equal('192.168.10.5')
    expect(direct?.ips).to.deep.equal(['192.168.10.5', '2001:db8::5'])

    buffer.upsertMetrics(
      {
        ...makeMetrics('node-legacy', now),
        network: [
          {
            name: 'eth0',
            ip: '10.0.0.8',
            ipv6: 'fe80::1',
            ipv6s: ['2001:db8::8', 'fe80::1'],
            rxBytesPerSec: 1,
            txBytesPerSec: 1,
            rxTotalBytes: 10,
            txTotalBytes: 10,
          },
        ],
      },
      now,
    )
    const legacy = buffer.getSnapshots(now).find((s) => s.nodeId === 'node-legacy')
    expect(legacy?.ip).to.equal('10.0.0.8')
    expect(legacy?.ips).to.deep.equal(['10.0.0.8', '2001:db8::8'])
  })

  it('aggregates multi-GPU summaries into NodeSnapshot, NodeHistoryPoint, and producer log summary', () => {
    const buffer = new MonitorRingBuffer(10)
    const now = 2_000_000
    const payload: MonitorMetricsPayload = {
      ...makeMetrics('gpu-node', now, 30),
      gpus: [
        { index: 0, name: 'NVIDIA A100', vendor: 'NVIDIA', usagePercent: 45 },
        { index: 1, name: 'NVIDIA A100', vendor: 'NVIDIA', usagePercent: 82 },
      ],
    }
    const snap = buffer.upsertMetrics(payload, now)
    expect(snap.gpuCount).to.equal(2)
    expect(snap.maxGpuPercent).to.equal(82)
    const history = buffer.getHistory('gpu-node', 5, now + 1000)
    expect(history[0].maxGpuPercent).to.equal(82)
    expect(formatMetricsLogSummary(payload)).to.include('GPU(2) 82.0%')

    const staticOnlyPayload: MonitorMetricsPayload = {
      ...makeMetrics('mac-gpu', now, 15),
      gpus: [{ index: 0, name: 'Apple M4', vendor: 'Apple' }],
    }
    const staticSnap = buffer.upsertMetrics(staticOnlyPayload, now)
    expect(staticSnap.gpuCount).to.equal(1)
    expect(staticSnap.maxGpuPercent).to.equal(null)
    expect(formatMetricsLogSummary(staticOnlyPayload)).to.include('1 GPU')
  })

  it('stores extended board history fields and returns filtered getAllHistories across nodes', () => {
    const buffer = new MonitorRingBuffer(10)
    const now = 60 * 60 * 1000
    const oldTs = now - 10 * 60 * 1000
    const freshTs = now - 30 * 1000

    buffer.upsertMetrics(
      {
        ...makeMetrics('win-01', oldTs, 25),
        platform: 'win32',
      },
      oldTs,
    )
    buffer.upsertMetrics(
      {
        ...makeMetrics('win-01', freshTs, 64),
        platform: 'win32',
        cpu: { usagePercent: 64, cores: 16, userPercent: 48, systemPercent: 16 },
        load: { load1: 0, load5: 0, load15: 0, processorQueueLength: 4 },
        memory: {
          totalBytes: 32000,
          usedBytes: 16000,
          availableBytes: 16000,
          usagePercent: 50,
          swapTotalBytes: 8000,
          swapUsedBytes: 2000,
          swapUsagePercent: 25,
        },
        diskIo: [
          { device: '0 C:', readBytesPerSec: 1000, writeBytesPerSec: 500, totalBytesPerSec: 1500, iops: 40.25 },
          { device: '1 D:', readBytesPerSec: 200, writeBytesPerSec: 300, totalBytesPerSec: 500, iops: 10.5 },
        ],
        processes: { total: 220, threads: 3400 },
        sockets: { tcpEstablished: 35, tcpListen: 12, tcpTimeWait: 6, tcpCloseWait: 1, tcpSynSent: 0, tcpTotal: 54 },
        network: [
          {
            name: 'Ethernet',
            rxBytesPerSec: 500,
            txBytesPerSec: 300,
            rxTotalBytes: 5000,
            txTotalBytes: 3000,
            rxErrorsTotal: 2,
            txErrorsTotal: 3,
          },
        ],
      },
      freshTs,
    )
    buffer.upsertMetrics(makeMetrics('mac-01', freshTs, 18), freshTs, undefined, 'src-a', 'Broker A')

    const all1m = buffer.getAllHistories(1, now)
    expect(Object.keys(all1m).sort()).to.deep.equal(['src-a::mac-01', 'win-01'])
    expect(all1m['win-01']).to.have.lengthOf(1)
    expect(all1m['win-01'][0]).to.deep.include({
      cpuPercent: 64,
      cpuUserPercent: 48,
      cpuSystemPercent: 16,
      memAvailableBytes: 16000,
      swapUsedBytes: 2000,
      diskReadBytesPerSec: 1200,
      diskWriteBytesPerSec: 800,
      diskTotalBytesPerSec: 2000,
      diskIops: 50.75,
      processCount: 220,
      threadCount: 3400,
      tcpEstablished: 35,
      tcpTimeWait: 6,
      processorQueueLength: 4,
      netErrorsTotal: 5,
    })

    const all15m = buffer.getAllHistories(15, now)
    expect(all15m['win-01']).to.have.lengthOf(2)
    expect(buffer.getAllHistories(0, now)['win-01']).to.have.lengthOf(2)
  })
})

describe('MonitorStore', () => {
  it('preserves the previous store when OS encryption throws', () => {
    const kv = createMemoryStore()
    const store = new MonitorStore(kv)
    store.saveConsumerConfig({ connectionId: 'old' })
    const saved = kv.dump()
    const original = { ...electron.safeStorage }
    try {
      Object.assign(electron.safeStorage, {
        isEncryptionAvailable: () => true,
        getSelectedStorageBackend: () => 'gnome_libsecret',
        encryptString: () => {
          throw new Error('unavailable')
        },
      })
      expect(() =>
        store.saveConsumerConfig({ connectionId: 'new', decryptEnabled: true, decryptKey: 'test-secret' }),
      ).to.throw('unavailable')
      expect(kv.dump()).to.deep.equal(saved)
    } finally {
      Object.assign(electron.safeStorage, original)
    }
  })

  it('persists defaults and encrypts passphrases at rest without broker passwords', () => {
    const kv = createMemoryStore()
    const store = new MonitorStore(kv, fakeCodec)

    const defaults = store.getConsumerConfig()
    expect(defaults.topicPrefix).to.equal('telemetry/nodes/*/metrics')
    expect(defaults.subscribeTopics).to.deep.equal(['telemetry/nodes/*/metrics'])
    expect(defaults.customTopics).to.deep.equal([])

    const savedConsumer = store.saveConsumerConfig({
      connectionId: 'conn-1',
      topicPrefix: '/ops/monitor/',
      windowMinutes: 60,
      decryptEnabled: true,
      decryptKey: 'consumerSecret',
      thresholds: { cpuWarn: 80, cpuDanger: 70, memWarn: 75, memDanger: 90, diskWarn: 75, diskDanger: 95 },
    })
    expect(savedConsumer.topicPrefix).to.equal('/ops/monitor')
    expect(savedConsumer.subscribeTopics).to.deep.equal(['/ops/monitor'])
    expect(store.saveConsumerConfig({ topicPrefix: 'telemetry/nodes/prod-*/metrics' }).topicPrefix).to.equal(
      'telemetry/nodes/prod-*/metrics',
    )
    expect(store.saveConsumerConfig({ topicPrefix: 'telemetry/nodes/#' }).topicPrefix).to.equal('telemetry/nodes/#')
    expect(store.getConsumerConfig().subscribeTopics).to.deep.equal(['telemetry/nodes/#'])

    const multiSaved = store.saveConsumerConfig({
      subscribeTopics: [
        ' ///telemetry/nodes/mac-01/metrics/// ',
        'factory/edge/#, telemetry/nodes/mac-01/metrics',
        'ops/prod-*/metrics',
      ],
    })
    expect(multiSaved.subscribeTopics).to.deep.equal([
      '/telemetry/nodes/mac-01/metrics',
      'factory/edge/#',
      'telemetry/nodes/mac-01/metrics',
      'ops/prod-*/metrics',
    ])
    expect(multiSaved.topicPrefix).to.equal('/telemetry/nodes/mac-01/metrics')
    const reloadedMulti = store.getConsumerConfig()
    expect(reloadedMulti.subscribeTopics).to.deep.equal([
      '/telemetry/nodes/mac-01/metrics',
      'factory/edge/#',
      'telemetry/nodes/mac-01/metrics',
      'ops/prod-*/metrics',
    ])
    expect(reloadedMulti.topicPrefix).to.equal('/telemetry/nodes/mac-01/metrics')
    const afterWindowUpdate = store.saveConsumerConfig({ windowMinutes: 5 })
    expect(afterWindowUpdate.subscribeTopics).to.deep.equal([
      '/telemetry/nodes/mac-01/metrics',
      'factory/edge/#',
      'telemetry/nodes/mac-01/metrics',
      'ops/prod-*/metrics',
    ])
    expect(afterWindowUpdate.topicPrefix).to.equal('/telemetry/nodes/mac-01/metrics')
    expect(() => store.saveConsumerConfig({ subscribeTopics: ['telemetry/#/metrics'] })).to.throw(/wildcard/i)

    const commaSaved = store.saveConsumerConfig({ topicPrefix: 'team/a/metrics, team/b/metrics; team/a/metrics' })
    expect(commaSaved.subscribeTopics).to.deep.equal(['team/a/metrics', 'team/b/metrics'])
    expect(commaSaved.topicPrefix).to.equal('team/a/metrics')

    const legacyKv = createMemoryStore()
    legacyKv.set('monitor.consumer', {
      connectionId: 'legacy-conn',
      topicPrefix: 'legacy/nodes/*/metrics',
      windowMinutes: 15,
    })
    const legacyStore = new MonitorStore(legacyKv, fakeCodec)
    const legacyLoaded = legacyStore.getConsumerConfig()
    expect(legacyLoaded.topicPrefix).to.equal('legacy/nodes/*/metrics')
    expect(legacyLoaded.subscribeTopics).to.deep.equal(['legacy/nodes/*/metrics'])

    legacyKv.set('monitor.consumer', {
      connectionId: 'bad-conn',
      subscribeTopics: ['telemetry/#/metrics'],
      topicPrefix: 'legacy/nodes/*/metrics',
      windowMinutes: 15,
    })
    const fallbackLoaded = legacyStore.getConsumerConfig()
    expect(fallbackLoaded.topicPrefix).to.equal('telemetry/nodes/*/metrics')
    expect(fallbackLoaded.subscribeTopics).to.deep.equal(['telemetry/nodes/*/metrics'])
    expect(savedConsumer.thresholds.cpuDanger).to.equal(80)
    expect(savedConsumer.decryptKey).to.equal('consumerSecret')
    expect(store.saveConsumerConfig({ windowMinutes: 0 }).windowMinutes).to.equal(0)
    expect(store.saveConsumerConfig({ windowMinutes: 1 }).windowMinutes).to.equal(1)

    const task: ProducerTaskConfig = {
      id: 'task-1',
      name: 'Collect-mac',
      source: 'local',
      connectionId: 'conn-1',
      topicPrefix: 'ops/monitor',
      nodeId: 'mac dev 01',
      intervalSec: 0,
      encryptionEnabled: true,
      encryptionKey: 'producerSecret',
      metrics: { cpu: true, memory: true, disks: false, network: true },
    }
    const savedTask = store.saveProducer(task)
    expect(savedTask.nodeId).to.equal('mac-dev-01')
    expect(savedTask.intervalSec).to.equal(1)
    expect(store.saveProducer({ ...task, id: 'task-min-1', intervalSec: 1 }).intervalSec).to.equal(1)
    expect(store.saveProducer({ ...task, id: 'task-max-999', intervalSec: 1200 }).intervalSec).to.equal(999)
    store.deleteProducer('task-min-1')
    store.deleteProducer('task-max-999')

    const dumped = JSON.stringify(kv.dump())
    expect(dumped).to.not.include('password')
    expect(dumped).to.not.include('consumerSecret')
    expect(dumped).to.not.include('producerSecret')
    expect(store.getConsumerConfig().decryptKey).to.equal('consumerSecret')
    expect(store.getProducers()[0].encryptionKey).to.equal('producerSecret')

    expect(() =>
      store.saveConsumerConfig({
        decryptEnabled: true,
        decryptKey: '',
      }),
    ).to.throw(/required/i)

    expect(() =>
      store.saveConsumerConfig({
        decryptEnabled: true,
        decryptKey: 'bad key',
      }),
    ).to.throw(/spaces/i)

    expect(() =>
      store.saveProducer({
        ...task,
        id: 'task-bad-key',
        encryptionEnabled: true,
        encryptionKey: 'bad key with space',
      }),
    ).to.throw(/spaces/i)

    expect(() =>
      store.saveProducer({
        ...task,
        id: 'task-bad-prefix',
        topicPrefix: 'ops/+/monitor',
      }),
    ).to.throw(/wildcard/i)

    expect(() =>
      store.saveProducer({
        ...task,
        id: 'task-bad-star-prefix',
        topicPrefix: 'ops/*/monitor',
      }),
    ).to.throw(/wildcard/i)

    expect(() =>
      store.saveProducer({
        ...task,
        id: 'task-bad-url',
        source: 'prometheus',
        scrapeUrl: 'file:///etc/passwd',
      }),
    ).to.throw(/http/i)

    expect(store.deleteProducer('task-1')).to.equal(true)
    expect(store.deleteProducer('task-1')).to.equal(false)
    expect(store.getProducers()).to.have.lengthOf(0)
  })

  it('persists empty subscribeTopics and customTopics with validation and fallback', () => {
    const kv = createMemoryStore()
    const store = new MonitorStore(kv, fakeCodec)

    const emptySaved = store.saveConsumerConfig({ subscribeTopics: [] })
    expect(emptySaved.subscribeTopics).to.deep.equal([])
    expect(emptySaved.topicPrefix).to.equal('')

    const emptyReloaded = store.getConsumerConfig()
    expect(emptyReloaded.subscribeTopics).to.deep.equal([])
    expect(emptyReloaded.topicPrefix).to.equal('')

    const afterWindow = store.saveConsumerConfig({ windowMinutes: 5 })
    expect(afterWindow.subscribeTopics).to.deep.equal([])
    expect(afterWindow.topicPrefix).to.equal('')

    const customSaved = store.saveConsumerConfig({
      customTopics: [' ///ops/a/metrics/// ', 'ops/b/#, ops/a/metrics'],
    })
    expect(customSaved.customTopics).to.deep.equal(['/ops/a/metrics', 'ops/b/#', 'ops/a/metrics'])
    expect(store.getConsumerConfig().customTopics).to.deep.equal(['/ops/a/metrics', 'ops/b/#', 'ops/a/metrics'])
    expect(store.getConsumerConfig().subscribeTopics).to.deep.equal([])

    expect(() => store.saveConsumerConfig({ customTopics: ['telemetry/#/metrics'] })).to.throw(/wildcard/i)

    kv.set('monitor.consumer', {
      connectionId: 'conn-bad-custom',
      subscribeTopics: [],
      customTopics: ['telemetry/#/metrics'],
      windowMinutes: 15,
    })
    const corrupted = store.getConsumerConfig()
    expect(corrupted.subscribeTopics).to.deep.equal([])
    expect(corrupted.topicPrefix).to.equal('')
    expect(corrupted.customTopics).to.deep.equal([])
  })

  it('tracks portCount on upsertMetrics and restores/resets it during encrypted reprocessing', () => {
    const buffer = new MonitorRingBuffer(10)
    const now = 1_700_000_000_000
    const metricsWithPorts: MonitorMetricsPayload = {
      ...makeMetrics('srv-01', now, 35),
      ip: '10.0.0.12',
      ips: ['10.0.0.12'],
      gpus: [{ index: 0, name: 'RTX 4090', usagePercent: 60 }],
      ports: [
        { protocol: 'tcp', address: '0.0.0.0', port: 1883, state: 'LISTEN', pid: 100, processName: 'emqx' },
        { protocol: 'tcp', address: '::', port: 1883, state: 'LISTEN', pid: 100, processName: 'emqx' },
        { protocol: 'udp', address: '0.0.0.0', port: 53, state: 'UNCONN', pid: 200, processName: 'dnsmasq' },
      ],
    }

    const snap = buffer.upsertMetrics(metricsWithPorts, now)
    expect(snap.portCount).to.equal(2)

    const encBuffer = new MonitorRingBuffer(10)
    const envelope = encryptMonitorPayload(JSON.stringify({ ...metricsWithPorts, nodeId: 'srv-enc' }), 'secret-key')
    const rawPayload = JSON.stringify(envelope)
    encBuffer.recordMessage('srv-enc', {
      ts: now,
      topic: 'telemetry/nodes/srv-enc/metrics',
      kind: 'metrics',
      encrypted: true,
      decryptState: 'locked',
      rawPayload,
    })
    encBuffer.upsertEncryptedState('srv-enc', rawPayload, 'locked', undefined, now)
    expect(encBuffer.getSnapshots(now)[0].portCount).to.equal(0)

    expect(encBuffer.reprocessEncryptedMessages(true, 'secret-key', decryptMonitorPayload)).to.equal(true)
    const unlocked = encBuffer.getSnapshots(now)[0]
    expect(unlocked.portCount).to.equal(2)
    expect(unlocked.gpuCount).to.equal(1)
    expect(unlocked.maxGpuPercent).to.equal(60)
    expect(unlocked.ip).to.equal('10.0.0.12')

    expect(encBuffer.reprocessEncryptedMessages(false, '', decryptMonitorPayload)).to.equal(true)
    const relocked = encBuffer.getSnapshots(now)[0]
    expect(relocked.portCount).to.equal(0)
    expect(relocked.gpuCount).to.equal(0)
    expect(relocked.maxGpuPercent).to.equal(null)
    expect(relocked.ip).to.equal(undefined)
    expect(relocked.ips).to.equal(undefined)

    expect(encBuffer.reprocessEncryptedMessages(true, 'wrong-key', decryptMonitorPayload)).to.equal(true)
    const failed = encBuffer.getSnapshots(now)[0]
    expect(failed.portCount).to.equal(0)
    expect(failed.gpuCount).to.equal(0)
    expect(failed.maxGpuPercent).to.equal(null)
    expect(failed.ip).to.equal(undefined)
    expect(failed.ips).to.equal(undefined)
  })
})

describe('monitor retention and identity', () => {
  const raw = (value: string) => ({
    topic: 't',
    kind: 'metrics' as const,
    ts: Date.now(),
    encrypted: false,
    decryptState: 'plaintext' as const,
    rawPayload: value,
  })
  it('bounds nodes and cached bytes by arrival order, expires idle nodes and releases budget on clear', () => {
    const buffer = new MonitorRingBuffer(10, { nodes: 2, bytes: 12, idleMs: 1000 })
    buffer.recordMessage('a', raw('1'))
    buffer.recordMessage('b', raw('2'))
    buffer.recordMessage('a', raw('3'))
    buffer.recordMessage('c', raw('4'))
    expect(buffer.getNodeMessages('b')).to.be.empty
    buffer.recordMessage('c', raw('1234567'))
    // Both latest frames still fit. Older raw frames are trimmed before a whole node.
    expect(buffer.getNodeMessages('a')).to.have.length(1)
    expect(buffer.getNodeMessages('c')).to.have.length(2)
    buffer.recordMessage('c', raw('1234567890'))
    expect(buffer.getNodeMessages('a')).to.be.empty
    buffer.clear(false)
    buffer.recordMessage('a', raw('1234'), 's')
    buffer.recordMessage('b', raw('1234'), 's')
    expect(buffer.clearBySource('s')).to.equal(2)
    buffer.recordMessage('d', raw('5'))
    buffer.refreshOnlineStates(Date.now() + 2000)
    expect(buffer.getSnapshots()).to.be.empty
    buffer.recordMessage('big', raw('a'.repeat(512 * 1024 + 1)))
    expect(buffer.getSnapshots()).to.be.empty
  })
  it('does not unlock cached envelopes for a different node', () => {
    const buffer = new MonitorRingBuffer()
    buffer.recordMessage('a', { ...raw('{}'), encrypted: true, decryptState: 'locked' })
    buffer.upsertEncryptedState('a', '{}', 'locked', undefined)
    buffer.reprocessEncryptedMessages(true, 'key', () => JSON.stringify(makeMetrics('b', Date.now())))
    expect(buffer.getSnapshots()[0].decryptState).to.equal('failed')
    expect(buffer.getNodeMessages('a')[0].decryptedPayload).to.equal(undefined)
    expect(buffer.getHistory('a', 5)).to.be.empty
  })
  it('clears identity, history and decrypted copies when a live envelope fails', () => {
    const buffer = new MonitorRingBuffer()
    const now = Date.now()
    const meta = { encrypted: true, decryptState: 'decrypted' as const, rawPayload: '{}', decryptedPayload: 'private' }
    buffer.recordMessage('a', { ...raw('{}'), ...meta })
    buffer.upsertMetrics({ ...makeMetrics('a', now), hostname: 'private' }, now, meta)
    buffer.upsertEncryptedState('a', '{}', 'failed', 'invalid', now)
    expect(buffer.getSnapshots()[0]).to.include({
      hostname: 'a',
      platform: 'unknown',
      osVersion: '',
      arch: '',
      uptimeSec: 0,
    })
    expect(buffer.getHistory('a', 5)).to.be.empty
    expect(buffer.getNodeMessages('a')[0].decryptedPayload).to.equal(undefined)
  })
})
